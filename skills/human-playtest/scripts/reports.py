#!/usr/bin/env python3
"""Read, present and manage portable human-playtest reports locally."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import webbrowser
import zipfile

import configuration as config
import library
import playtest

TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "report.html"
MARKER = b"<!doctype html>\n<!-- human-playtest report -->"
LINK = re.compile(r"!?\[([^\]\n]*)\]\(([^)]+)\)")
TYPES = {".mp4": "video", ".m4a": "audio", ".mp3": "audio", ".wav": "audio",
         ".png": "image", ".jpg": "image", ".jpeg": "image", ".webp": "image"}


def title_body(path, default):
    text = path.read_text(encoding="utf-8").strip()
    first, _, rest = text.partition("\n")
    return (first[2:].strip(), rest.strip()) if first.startswith("# ") else (default, text)


def prose(line):
    if not LINK.search(line):
        return line
    if not LINK.sub("", line).strip(" \t-·*|"):
        return ""
    # Keep meaningful inline references while omitting generated playback links.
    return LINK.sub(lambda m: "" if m[2].endswith((".mp4", ".m4a")) else m[1], line).rstrip(" ·")


def finding(root, path, topic):
    doc = root / path
    key = doc.parent.name.split("-", 1)[0]
    title, body = title_body(doc, key)
    title = re.sub(rf"^{key}\b[\s·:–—.-]*", "", title) or key
    manifest = doc.parent / "clips.json"
    clips = {c["file"]: c for c in config.read_json(manifest)["clips"]} if manifest.exists() else {}
    media, lines, seen = [], [], set()
    for line in body.splitlines():
        for label, link in LINK.findall(line):
            if link.startswith("#") or link in seen:
                continue
            seen.add(link)
            item = {"type": TYPES.get(Path(link).suffix.lower(), "file"), "label": label or Path(link).name,
                    "path": (doc.parent / link).relative_to(root).as_posix()}
            if link in clips:
                item.update({k: clips[link][k] for k in ("part", "start", "end", "tracks", "masks")})
            media.append(item)
        if line.strip() != "## Playback":
            lines.append(prose(line))
    media.sort(key=lambda m: m["type"] not in ("video", "audio"))
    if seen != {s for s in library.LINK.findall(body) if not s.startswith("#")}:
        raise config.Error(f"Use inline Markdown evidence links in {path}")
    return {"id": key, "title": title, "topic": topic, "path": path,
            "body": "\n".join(lines).strip(), "media": media}


def read(root, *, checked=None):
    if checked is None:
        checked = library.check(root, empty=True)
    title, index = title_body(root / "feedback.md", "Playtest")
    summary, items, seen = [], [], set()
    topic = ""
    for line in index.splitlines():
        if line.startswith(("## ", "### ")):
            topic = line.lstrip("# ").strip()
        for _, path in LINK.findall(line):
            if path.endswith("/insight.md") and path not in seen:
                seen.add(path)
                items.append(finding(root, path, topic))
        summary.append(prose(line))
    if len(items) != checked["insights"]:
        raise config.Error("Use inline [title](insights/F01-slug/insight.md) links for every finding")
    # Omit headings whose only content was the navigation list.
    kept = []
    for line in reversed(summary):
        if line.startswith("#") and (not kept or kept[-1].startswith("#")):
            continue
        if line.strip():
            kept.append(line)
    summary = "\n\n".join(reversed(kept))
    counts = {"findings": len(items), "clips": checked["clips"],
              "images": sum(m["type"] == "image" for f in items for m in f["media"])}
    return {"title": title, "summary": summary, "counts": counts, "findings": items}


def files(root, data):
    yield root / "feedback.md"
    for item in data["findings"]:
        doc = root / item["path"]
        yield doc
        manifest = doc.parent / "clips.json"
        if manifest.exists():
            yield manifest
        for m in item["media"]:
            yield root / m["path"]


def owned(viewer):
    if viewer.is_symlink() or viewer.exists() and not viewer.is_file():
        raise config.Error(f"Invalid viewer destination: {viewer}")
    if viewer.exists():
        with viewer.open("rb") as stream:
            if stream.read(len(MARKER)) != MARKER:
                raise config.Error(f"Existing file is not a generated report: {viewer}")


def build(root, data, *, bundle=False, launch=False):
    viewer = root / "report.html"
    owned(viewer)
    # No fetches, external Markdown engine or evaluation of report text.
    payload = json.dumps(data, ensure_ascii=True, allow_nan=False, separators=(",", ":")).replace("<", "\\u003c")
    page = TEMPLATE.read_text(encoding="utf-8").replace("__REPORT_DATA__", payload)
    with tempfile.TemporaryDirectory(dir=root, prefix=".viewer-") as directory:
        temp = Path(directory) / viewer.name
        temp.write_text(page, encoding="utf-8")
        temp.chmod(0o600)
        os.replace(temp, viewer)
        result = {"title": data["title"], **data["counts"], "viewer": str(viewer), "report": str(root / "feedback.md")}
        if bundle:
            target = root / "report.zip"
            temp = Path(directory) / target.name
            with zipfile.ZipFile(temp, "x") as archive:
                archive.comment = MARKER
                for file in [viewer, *files(root, data)]:
                    library.regular(file)
                    archive.write(file, file.relative_to(root))
            temp.chmod(0o600)
            if target.is_symlink():
                raise config.Error("Linked report.zip")
            if target.exists():
                with zipfile.ZipFile(target) as old:
                    if old.comment != MARKER:
                        raise config.Error("Existing report.zip is not a generated bundle")
            os.replace(temp, target)
            result["bundle"] = str(target)
    if launch:
        opened = (subprocess.run(["/usr/bin/open", viewer.as_uri()]).returncode == 0
                  if sys.platform == "darwin" else webbrowser.open(viewer.as_uri(), new=2))
        if not opened:
            raise config.Error(f"Browser unavailable. Open {viewer}")
        result["open_requested"] = True
    return result


def catalog(project):
    base = config.home() / "reviews"
    entries = base.glob("*/*.json") if project is None else library.catalog(project).glob("*.json")
    reports = []
    for path in entries:
        entry = config.read_json(path)
        root = Path(entry["folder"])
        if (path.stem != root.name or path.parent != library.catalog(entry["project"])
                or project is not None and entry["project"] != project):
            raise config.Error("Review registry mismatch")
        index = root / "feedback.md"
        if not index.exists():
            continue
        library.regular(index)
        title, _ = title_body(index, "Playtest")
        reports.append({"title": title, "root": str(root), "project": entry["project"],
                        "created": datetime.fromtimestamp(entry["created"]).astimezone().isoformat(),
                        "findings": len(list((root / "insights").glob("F*/insight.md"))),
                        "raw_retired": bool(entry.get("retired"))})
    return sorted(reports, key=lambda item: item["created"], reverse=True)


def clean(root, apply=False):
    """Move only a registered, unchanged handoff. Leave capture files and unrelated files alone."""
    project, _, _ = library.identify(root)
    directory = library.catalog(project)
    with playtest.locked(directory / "cleanup.lock"):
        path = directory / (root.name + ".json")
        receipt = config.read_json(path)
        checked = library.check(root, receipt["empty"])
        if (receipt["folder"] != str(root) or receipt["project"] != project
                or receipt["digest"] != checked["digest"]):
            raise config.Error("Report differs from its review receipt")
        data = read(root, checked=checked)
        targets = list(files(root, data))
        viewer = root / "report.html"
        owned(viewer)
        if viewer.exists():
            targets.append(viewer)
        bundle = root / "report.zip"
        if bundle.is_file() and not bundle.is_symlink() and zipfile.is_zipfile(bundle):
            with zipfile.ZipFile(bundle) as archive:
                if archive.comment == MARKER:
                    targets.append(bundle)
        for file in targets:
            library.regular(file)
        result = {"root": str(root), "bytes": sum(f.stat().st_size for f in targets),
                  "files": [str(f.relative_to(root)) for f in targets], "applied": apply}
        if apply:
            dest = Path(tempfile.mkdtemp(prefix=f"Playtest-{root.name}-", dir=root))
            moved = []
            try:
                # The receipt counts toward retention again if the report is restored.
                config.write_json(path, {**receipt, "report_trashed": playtest.now()})
                for file in targets:
                    new = dest / file.relative_to(root)
                    new.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                    file.rename(new)
                    moved.append((new, file))
                subprocess.run(["/usr/bin/trash", "-s", str(dest)], check=True)
            except BaseException:
                if dest.exists():
                    for new, old in reversed(moved):
                        new.rename(old)
                    for directory in sorted(dest.rglob("*"), reverse=True):
                        directory.rmdir()
                    dest.rmdir()
                    config.write_json(path, receipt)
                raise
            for parent in sorted({p for f in targets for p in f.parents if root in p.parents}, reverse=True):
                try:
                    parent.rmdir()
                except OSError:
                    pass
            result["trash"] = dest.name
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    scope = commands.add_parser("list").add_mutually_exclusive_group(required=True)
    scope.add_argument("--path", type=Path)
    scope.add_argument("--all", action="store_true")
    for action in ("read", "build", "open", "clean"):
        cmd = commands.add_parser(action)
        cmd.add_argument("root", type=Path)
        if action == "read":
            opts = cmd.add_mutually_exclusive_group()
            opts.add_argument("--finding")
            opts.add_argument("--summary", action="store_true")
        elif action == "clean":
            cmd.add_argument("--apply", action="store_true")
        else:
            cmd.add_argument("--zip", action="store_true")
    args = parser.parse_args()
    try:
        if args.action == "list":
            result = catalog(None if args.all else str(args.path.expanduser().resolve()))
        else:
            root = args.root.expanduser().absolute()
            if args.action == "clean":
                result = clean(root, args.apply)
            else:
                result = read(root)
                if args.action == "read":
                    if args.finding:
                        result = next((f for f in result["findings"] if f["id"] == args.finding), None)
                        if result is None:
                            raise config.Error(f"Unknown finding {args.finding}")
                    elif args.summary:
                        for item in result["findings"]:
                            del item["body"], item["media"]
                else:
                    result = build(root, result, bundle=args.zip, launch=args.action == "open")
        print(json.dumps(result, indent=2, ensure_ascii=False))
    except (OSError, ValueError, KeyError, TypeError, config.Error, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        print(f"reports: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
