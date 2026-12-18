#!/usr/bin/env python3
"""Check portable findings and retire only reviewed, unchanged recording files."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sys

import configuration as config
import playtest
import runs
from review import sha256

Error = config.Error
INSIGHT = re.compile(r"(F[0-9]{2,})-[a-z0-9]+(?:-[a-z0-9]+)*")
LINK = re.compile(r"\]\(([^)]+)\)")
# Reports use inline, relative Markdown links. Reject copied resource tags
# and reference definitions that would bypass the evidence link inventory.
EMBED = re.compile(r"<(?:img|iframe|script|audio|video|source|object|embed|link|style|svg)\b"
                   r"|^ {0,3}\[[^\]\n]+\]:\s*<?(?:[a-z][a-z0-9+.-]*:|//)", re.I | re.M)
RAW = re.compile(
    r"screen\.mov|mic\.m4a|inputs\.jsonl|rolling\.json|rolling/\d{6,}\.mov|frames/(?:index\.jsonl|\d{6,}\.png)"
    r"|review/(?:coverage\.txt|media-report\.json|stills/[0-9-]+/(?:times\.json|-?[0-9]+\.[0-9]+\.png)"
    r"|(?:transcription|second-pass)/(?:status\.json|provenance\.json|raw-asr\.jsonl|transcript\.jsonl))"
)


def regular(path):
    if path.resolve() != path or not path.is_file() or path.stat().st_size == 0:
        raise Error(f"Missing, linked or empty file: {path}")


def check(folder, empty=False, *, require_clips=False):
    """The index and each movable finding must resolve without the raw capture."""
    if folder.resolve() != folder:
        raise Error("Use the original session folder")
    index = folder / "feedback.md"
    root = folder / "insights"
    regular(index)
    if root.is_symlink():
        raise Error("Linked insights directory")
    items, ids = {}, set()
    for path in sorted(root.iterdir()) if root.is_dir() else []:
        if path.name.startswith("."):
            continue
        match = INSIGHT.fullmatch(path.name)
        if not match or match[1] in ids or not path.is_dir() or path.is_symlink():
            raise Error(f"Expected a unique F01-slug folder: {path.name}")
        ids.add(match[1])
        doc = path / "insight.md"
        regular(doc)
        items[doc.relative_to(folder).as_posix()] = doc
    if not items and not empty:
        raise Error("No insights. Use --no-findings only after a complete review.")
    digest = hashlib.sha256()
    indexed, expected, count = set(), set(), 0
    for doc in [index, *items.values()]:
        text = doc.read_text(encoding="utf-8")
        if not text.strip() or re.search(r"/(?:Users|Volumes|home|private/var|var/folders|tmp)/|file://|[A-Za-z]:\\", text):
            raise Error(f"Empty or machine-local text in {doc.name}")
        if EMBED.search(text):
            raise Error(f"Escape copied markup and use inline relative Markdown links in {doc.name}")
        links = {s for s in LINK.findall(text) if not s.startswith("#")}
        digest.update(doc.relative_to(folder).as_posix().encode())
        digest.update(text.encode())
        if doc == index:
            indexed = links
            continue
        hashes = {}
        for link in sorted(links):
            if not re.fullmatch(r"evidence/[A-Za-z0-9_][A-Za-z0-9_.-]*", link):
                raise Error(f"Keep evidence in this insight's evidence directory: {link}")
            file = doc.parent / link
            regular(file)
            hashes[link] = sha256(file)
            digest.update(hashes[link].encode())
        manifest = doc.parent / "clips.json"
        playable = {link for link in links if link.endswith((".mp4", ".m4a"))}
        if manifest.exists() or playable or require_clips:
            if not playable:
                raise Error(f"Missing playable evidence for {doc.parent.name}. Export clips before finish.")
            regular(manifest)
            rows = config.read_json(manifest)["clips"]
            if not isinstance(rows, list) or {r["file"] for r in rows} != playable or len(rows) != len(playable):
                raise Error(f"Clip links changed for {doc.parent.name}")
            for row in rows:
                link = row["file"]
                if hashes[link] != row["sha256"]:
                    raise Error(f"Clip changed: {link}")
                expected.add((doc.parent / link).relative_to(folder).as_posix())
                count += 1
            digest.update(sha256(manifest).encode())
    if indexed != set(items) | expected:
        raise Error("feedback.md must link every insight and its exported clips")
    return {"insights": len(items), "clips": count, "report": str(index), "digest": digest.hexdigest()}


def has_playback(parts):
    return any(set(config.read_json(part / "manifest.json").get("media", {})) & {"video", "rolling", "audio"}
               for part in parts)


def identify(folder, *, allow_partial=False):
    """Resolve through both the local registry and the original finalized receipts."""
    if folder.resolve() != folder or not folder.is_dir():
        raise Error("Invalid recording directory")
    terminal = {"stopped", "failed"} if allow_partial else {"stopped"}
    if folder.name.startswith("run-"):
        run = runs.read(folder.name)
        if run.get("session_path") != str(folder) or run["state"] not in terminal or not run["parts"]:
            raise Error("Only a stopped run in its original folder can enter retention")
        parts = [folder / p["session_id"] for p in run["parts"]]
        if any(str(part) != data["session_path"] for part, data in zip(parts, run["parts"])):
            raise Error("Run part location changed")
    else:
        parts = [folder]
        if folder.parent.name.startswith("run-"):
            raise Error("Finish the whole run, including all its parts")
    started, projects = [], set()
    for part in parts:
        if not re.fullmatch(r"\d{8}T\d{6}-[a-f0-9]{12}", part.name) or part.resolve() != part:
            raise Error("Invalid part location")
        entry = config.read_json(config.home() / "session-index" / (part.name + ".json"))
        manifest = config.read_json(part / "manifest.json")
        final = config.read_json(part / "native-final.json")
        if (entry["path"] != str(part) or manifest["session_path"] != str(part)
                or manifest["session_id"] != part.name or entry["session_id"] != part.name
                or manifest["settings"]["output_root"] != str(part.parent)
                or final["state"] not in terminal or not final.get("ever_ready")
                or (final.get("errors") and not allow_partial) or final.get("pid") != manifest["process"]["pid"]):
            raise Error(f"Unverified recording: {part.name}")
        started.append(datetime.fromisoformat(manifest["created_at"]).timestamp())
        projects.add(manifest["project_path"])
    if len(projects) != 1:
        raise Error("Parts belong to different projects")
    return projects.pop(), min(started), parts


def signature(file):
    if file.resolve() != file or not file.is_file():
        raise Error("Recording file moved or replaced")
    info = file.stat()
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns]


def inventory(folder, parts):
    files = {}
    for part in parts:
        for file in part.rglob("*"):
            if RAW.fullmatch(file.relative_to(part).as_posix()):
                files[file.relative_to(folder).as_posix()] = signature(file)
    return files


def catalog(project):
    return config.home() / "reviews" / hashlib.sha256(project.encode()).hexdigest()


def prune(project, apply=False):
    keep = config.resolve(project)["settings"]["keep_sessions"]
    result = {"keep_sessions": keep, "applied": apply, "sessions": [], "protected": [], "bytes": 0}
    if keep is None:
        return result
    directory = catalog(project)
    entries = []
    for path in directory.glob("*.json"):
        entry = config.read_json(path)
        if entry["project"] != project or path.stem != Path(entry["folder"]).name:
            raise Error("Review registry mismatch")
        if entry.get("report_trashed") and not (Path(entry["folder"]) / "feedback.md").exists():
            continue
        entries.append((entry["created"], path, entry))
    for _, path, entry in sorted(entries, reverse=True)[keep:]:
        if entry.get("retired"):
            continue
        folder = Path(entry["folder"])
        try:
            owner, created, parts = identify(folder)
            report = check(folder, entry["empty"], require_clips=has_playback(parts))
            if owner != project or created != entry["created"] or report["digest"] != entry["digest"]:
                raise Error("Review or recording changed")
            files = inventory(folder, parts)
            if files != entry["files"]:
                raise Error("Missing, new or changed media")
            for name, sig in files.items():
                if apply:
                    file = folder / name
                    if signature(file) != sig:
                        raise Error("File changed during cleanup")
                    file.unlink()
                result["bytes"] += sig[2]
            if apply:
                entry.update(retired=playtest.now(), files={})
                config.write_json(path, entry)
            result["sessions"].append(folder.name)
        except (Error, OSError, ValueError, KeyError, TypeError) as error:
            result["protected"].append({"session": folder.name, "reason": str(error)})
    return result


def finish(folder, empty=False, *, launch=False):
    import reports
    project, created, parts = identify(folder)
    report = check(folder, empty, require_clips=has_playback(parts))
    directory = catalog(project)
    with playtest.locked(directory / "cleanup.lock"):
        viewer = reports.build(folder, reports.read(folder, checked=report), launch=launch)
        path = directory / (folder.name + ".json")
        if not path.exists():
            config.write_json(path, {"project": project, "folder": str(folder), "created": created,
                                     "digest": report["digest"], "empty": empty, "files": inventory(folder, parts)})
        return {**report, **viewer, "cleanup": prune(project, apply=True)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("check", "finish"):
        cmd = commands.add_parser(name)
        cmd.add_argument("folder", type=Path)
        cmd.add_argument("--no-findings", action="store_true")
        if name == "finish":
            cmd.add_argument("--open", action="store_true")
    clean = commands.add_parser("cleanup")
    clean.add_argument("--path", default=".")
    clean.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        if args.command == "cleanup":
            project = config.resolve(args.path)["project_path"]
            with playtest.locked(catalog(project) / "cleanup.lock"):
                result = prune(project, args.apply)
        elif args.command == "finish":
            result = finish(args.folder.absolute(), args.no_findings, launch=args.open)
        else:
            result = check(args.folder.absolute(), args.no_findings)
        print(json.dumps(result, indent=2))
    except (Error, OSError, ValueError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
