#!/usr/bin/env python3
"""Cut portable evidence from reviewed part-local time ranges. Never mutate the sources."""
import argparse
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import configuration as config
import library
import playtest
import review


def tracks(path, *, source=False):
    raw = review.run_tool(["ffprobe", *review.LOCAL_INPUT, "-v", "error", "-show_entries",
                           "stream=codec_type,start_time,duration,sample_rate", "-of", "json", str(path)])
    result = {}
    for stream in json.loads(raw)["streams"]:
        kind = stream["codec_type"]
        if kind not in ("video", "audio"):
            continue
        start, length = review.number(stream.get("start_time")), review.number(stream.get("duration"))
        if kind in result or start is None or length is None or length <= 0:
            raise ValueError(f"Ambiguous or untimed {kind} in {path.name}")
        end = start + length
        if source and kind == "audio":
            # An M4A edit list can extend beyond the final decoded sample.
            raw = review.run_tool(["ffprobe", *review.LOCAL_INPUT, "-v", "error", "-select_streams", "a:0",
                                   "-read_intervals", f"{max(0, end-3)}%", "-show_entries",
                                   "frame=pts_time,nb_samples", "-of", "json", str(path)])
            frames = json.loads(raw)["frames"]
            if not frames:
                raise ValueError(f"No decodable audio tail in {path.name}")
            last = frames[-1]
            end = float(last["pts_time"]) + last["nb_samples"] / int(stream["sample_rate"])
        result[kind] = (start, end)
    return result


class Source:
    def __init__(self, path):
        review.require_finished_session(path)
        self.path = path
        self.masks = []
        self.media = review.media_path(path)
        if not self.media:
            raise ValueError("Screenshots without audio have no playable track")
        streams = tracks(self.media, source=True)
        self.audio = streams.get("audio")
        self.video = streams.get("video")
        manifest = review.metadata(path, "manifest.json")
        if manifest.get("settings", {}).get("audio") == "microphone" and not self.audio:
            raise ValueError("Missing requested microphone track. Keep the source for recovery.")
        self.pieces = []
        if self.video:
            self.origin = self.video[0]
            self.pieces = [{"start": 0, "end": self.video[1] - self.origin}]
        elif self.audio:
            self.origin = self.audio[0] - review.separate_timing(path)[0]
            index = review.rolling_index(path)
            if index:
                self.pieces = index["parts"]
        else:
            raise ValueError("No audio or video track")
        self.start = min(0, self.audio[0] - self.origin) if self.audio else 0
        self.end = max(self.audio[1] - self.origin if self.audio else 0,
                       self.pieces[-1]["end"] if self.pieces else 0)

    def slices(self, start, end):
        # A gap is its own audio excerpt. Never concatenate across missing time.
        cursor = start
        group = []
        for p in self.pieces:
            if p["end"] <= start or p["start"] >= end:
                continue
            if p["start"] > cursor:
                if group:
                    yield max(start, group[0]["start"]), cursor, group
                    group = []
                yield cursor, p["start"], []
            group.append(p)
            cursor = min(p["end"], end)
        if group:
            # Keep a sub-frame audio overhang in the movie rather than creating
            # a separate, sometimes undecodable, single-packet audio attachment.
            if end - cursor < 0.05:
                cursor = end
            yield max(start, group[0]["start"]), cursor, group
        if cursor < end:
            yield cursor, end, []

    def render(self, out, start, end, pieces):
        length = end - start
        audio = self.audio and self.audio[0] < end + self.origin and self.audio[1] > start + self.origin
        if not pieces and not audio:
            raise ValueError(f"No recorded samples at {start:g}–{end:g}")
        free = shutil.disk_usage(out.parent).free - (1 << 30)
        if free < length * (128000 if pieces else 20000):
            raise ValueError("Not enough free space for evidence above the 1 GiB reserve")
        command = ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-copyts"]
        seek = ["-ss", str(max(0, start - 2)), "-noaccurate_seek"] if start > 2 else []
        with tempfile.TemporaryDirectory(dir=out.parent) as temp:
            if pieces and not self.video:
                # The native pieces have independent zero-based clocks. Override container
                # durations with capture boundaries so rounding cannot accumulate drift.
                concat = Path(temp) / "parts.ffconcat"
                with concat.open("w") as stream:
                    for n, p in enumerate(pieces):
                        name = f"piece{n}.mov"
                        (concat.parent / name).symlink_to(review.session_path(self.path, p["file"]))
                        print(f"file {name}\nduration {p['end'] - p['start']:.9f}", file=stream)
                command += [*review.LOCAL_INPUT, "-f", "concat", "-safe", "1", "-i", str(concat)]
            if self.video or audio:
                command += [*review.LOCAL_INPUT, *seek, "-i", str(self.media)]
            if pieces:
                offset = start + self.origin if self.video else start - pieces[0]["start"]
                filters = [f"setpts=PTS-({offset})/TB", "fps=30:start_time=0:round=up", "pad=ceil(iw/2)*2:ceil(ih/2)*2"]
                for a, b, x, y, w, h in self.masks:
                    if a < end and b > start:
                        filters.append(f"drawbox={x}:{y}:{w}:{h}:black:fill:enable='between(t,{a-start},{b-start})'")
                command += ["-map", "0:v:0", "-vf", ",".join(filters),
                            "-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-crf", "19", "-pix_fmt", "yuv420p"]
            if audio:
                stream = 1 if pieces and not self.video else 0
                offset = start + self.origin
                command += ["-map", f"{stream}:a:0", "-af",
                            f"atrim=start={offset}:end={end+self.origin},asetpts=PTS-({offset})/TB,aresample=48000:async=1:first_pts=0",
                            "-c:a", "aac", "-b:a", "128k"]
            command += ["-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart",
                        "-t", str(length), "-fs", str(free), str(out)]
            timeout = max(90, length * 10)
            review.run_tool(command, timeout=timeout)
        actual = tracks(out)
        expected = {}
        if pieces:
            expected["video"] = length
        if audio:
            expected["audio"] = min(length, self.audio[1] - self.origin - start)
        if actual.keys() != expected.keys() or any(
                abs(actual[k][0]) > 0.06 or abs(actual[k][1] - duration) > 0.10 for k, duration in expected.items()):
            raise ValueError(f"Incomplete clip {out.name}, expected {expected}, found {actual}")
        review.run_tool(["ffmpeg", "-nostdin", "-v", "error", "-xerror", *review.LOCAL_INPUT,
                         "-i", str(out), "-map", "0", "-f", "null", "-"], timeout=timeout)
        return sorted(actual)


def ranges(rows, sources, before, after):
    if not isinstance(rows, list) or not rows:
        raise ValueError("Each finding needs one or more [part, start, end] ranges")
    intervals = []
    for row in rows:
        if not isinstance(row, list) or len(row) != 3:
            raise ValueError("Expected [part, start, end]")
        part, start, end = row
        if (type(part) is not int or part not in sources
                or any(type(t) not in (int, float) or not math.isfinite(t) for t in (start, end))
                or not sources[part].start <= start < end or start >= sources[part].end or end > sources[part].end + 0.1):
            raise ValueError(f"Invalid part or time range {row}")
        intervals.append([part, max(sources[part].start, start-before), min(end+after, sources[part].end)])
    merged = []
    for part, start, end in sorted(intervals):
        if merged and part == merged[-1][0] and start <= merged[-1][2]:
            merged[-1][2] = max(merged[-1][2], end)
        else:
            merged.append([part, start, end])
    return merged


def render_all(stage, plan, sources, before, after):
    result = {}
    for key, rows in plan.items():
        dest = stage / key
        dest.mkdir(mode=0o700)
        result[key] = []
        for part, lo, hi in ranges(rows, sources, before, after):
            for start, end, pieces in sources[part].slices(lo, hi):
                suffix = "mp4" if pieces else "m4a"
                name = f"clip-p{part:02}-{round(start*1000):09}-{round(end*1000):09}.{suffix}"
                file = dest / name
                streams = sources[part].render(file, start, end, pieces)
                file.chmod(0o600)
                masks = [m for m in sources[part].masks if m[0] < end and m[1] > start] if pieces else []
                result[key].append({"part": part, "start": start, "end": end, "file": "evidence/" + name, "masks": masks,
                                    "tracks": streams, "sha256": review.sha256(file)})
    return result


def clock(seconds):
    if seconds < 0:
        return "-" + clock(-seconds)
    m, s = divmod(round(seconds * 10), 600)
    return f"{m:02}:{s / 10:04.1f}".removesuffix(".0")


def link(row, prefix=""):
    kind = {"mp4": "Watch", "m4a": "Listen"}[row["file"].split(".")[-1]]
    if row["tracks"] == ["video"]:
        kind = "Watch silent video"
    if row["masks"]:
        kind += " (masked)"
    span = f"{clock(row['start'])}–{clock(row['end'])}"
    return f"[{kind} · Part {row['part']} · {span}]({prefix}{row['file']})"


def write_text(path, text):
    fd, temp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(text)
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def publish(root, docs, stage, records, requests, receipt=None):
    """Add files before linking them. Roll back this batch on any validation error."""
    index = root / "feedback.md"
    original = {p: p.read_text(encoding="utf-8") for p in [index, *docs.values()]}
    summary = original[index]
    updates, created = {}, []
    try:
        for key, doc in docs.items():
            dest = doc.parent / "evidence"
            if dest.is_symlink():
                raise ValueError(f"Linked evidence folder for {key}")
            dest.mkdir(mode=0o700, exist_ok=True)
            rows = records[key]
            for row in rows:
                file = doc.parent / row["file"]
                # Private staging lives on this volume. Link exclusively, then
                # remove the staging name without needing space for a second copy.
                os.link(stage / key / file.name, file)
                created.append(file)
            manifest = doc.parent / "clips.json"
            with manifest.open("x", encoding="utf-8") as stream:
                created.append(manifest)
                manifest.chmod(0o600)
                json.dump({"ranges": requests[key], "clips": rows}, stream, indent=2, allow_nan=False)
                stream.write("\n")
            links = "\n".join("- " + link(r) for r in rows)
            updates[doc] = original[doc].rstrip() + "\n\n## Playback\n\n" + links + "\n"
            relative = doc.relative_to(root).as_posix()
            anchor = f"]({relative})"
            prefix = doc.parent.relative_to(root).as_posix() + "/"
            summary = summary.replace(anchor, anchor + " · " + " · ".join(link(r, prefix) for r in rows), 1)
        updates[index] = summary
        for path, text in updates.items():
            if path.read_text(encoding="utf-8") != original[path]:
                raise ValueError(f"Report changed during export: {path.name}")
            write_text(path, text)
        result = library.check(root, require_clips=True)
        if receipt:
            path, data = receipt
            config.write_json(path, {**data, "digest": result["digest"]})
        return result
    except BaseException:
        for path, text in updates.items():
            if path.read_text(encoding="utf-8") == text:
                write_text(path, original[path])
        for file in reversed(created):
            file.unlink(missing_ok=True)
        raise


def export(root, plan, before=3, after=1.5, masks=()):
    if any(not math.isfinite(x) or x < 0 for x in (before, after)):
        raise ValueError("Clip margins must be finite and nonnegative")
    project, created, parts = library.identify(root, allow_partial=True)
    directory = library.catalog(project)
    with playtest.locked(directory / "cleanup.lock"):
        previous = library.check(root)
        docs = {p.parent.name.split("-", 1)[0]: p for p in (root / "insights").glob("F*/insight.md")}
        if not isinstance(plan, dict) or set(plan) != set(docs):
            raise ValueError("Map each finding ID to its reviewed [part, start, end] ranges")
        selected = {row[0] for rows in plan.values() if isinstance(rows, list) for row in rows
                    if isinstance(row, list) and row and type(row[0]) is int}
        sources = {i: Source(p) for i, p in enumerate(parts, 1) if i in selected}
        for part, a, b, x, y, width, height in masks:
            if part not in sources or not 0 <= a < b or min(x, y) < 0 or min(width, height) <= 0:
                raise ValueError("Invalid mask. Use part, start, end, x, y, width and height in seconds and pixels.")
            sources[part].masks.append([a, b, x, y, width, height])
        requests = {k: ranges(v, sources, before, after) for k, v in plan.items()}
        if previous["clips"]:
            for key, path in docs.items():
                saved = config.read_json(path.parent / "clips.json")
                changed = any(r["masks"] != [m for m in sources[r["part"]].masks
                              if m[0] < r["end"] and m[1] > r["start"]] for r in saved["clips"] if "video" in r["tracks"])
                if saved["ranges"] != requests[key] or changed:
                    raise ValueError(f"Different clips already exist for {key}. Existing evidence left intact.")
            return previous
        receipt_path = directory / (root.name + ".json")
        receipt = None
        if receipt_path.exists():
            data = config.read_json(receipt_path)
            if (data.get("retired") or data["folder"] != str(root) or data["project"] != project
                    or data["created"] != created or data["digest"] != previous["digest"]
                    or data["files"] != library.inventory(root, parts)):
                raise ValueError("Reviewed session changed. Original review receipt preserved.")
            receipt = (receipt_path, data)
        with tempfile.TemporaryDirectory(dir=root, prefix=".clip-export-") as work:
            stage = Path(work)
            records = render_all(stage, plan, sources, before, after)
            if library.check(root) != previous:
                raise ValueError("Report changed during export")
            return publish(root, docs, stage, records, requests, receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--before", type=float, default=3)
    parser.add_argument("--after", type=float, default=1.5)
    parser.add_argument("--mask", type=int, nargs=7, action="append", default=[],
                        metavar=("PART", "START", "END", "X", "Y", "WIDTH", "HEIGHT"))
    args = parser.parse_args()
    try:
        print(json.dumps(export(args.root.absolute(), config.read_json(args.plan), args.before, args.after, args.mask), indent=2))
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, config.Error, subprocess.TimeoutExpired) as error:
        print(f"clips: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
