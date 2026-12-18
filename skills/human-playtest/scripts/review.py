#!/usr/bin/env python3
"""Inspect and correlate playtest evidence without changing source media."""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import shutil
import stat
import re
import tempfile
import subprocess
import sys
from datetime import datetime, timezone


# Review local recordings without resolving network references inside media.
LOCAL_INPUT = ("-protocol_whitelist", "file")


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")
    temporary.replace(path)


def session_path(session, value):
    """Evidence references must remain within the selected session."""
    path = (session / value).resolve()

    if not path.is_relative_to(session.resolve()):
        raise ValueError(f"Evidence path escapes session: {value}")

    return path


def metadata(session, name):
    path = session / name
    return json.loads(path.read_text()) if path.exists() else {}


def media_path(session):
    media = metadata(session, "manifest.json").get("media", {"video": "screen.mov"})
    value = media.get("video") or media.get("audio")
    if not value and media.get("frames"):
        return None
    if not value:
        raise ValueError("No media declared")
    path = session_path(session, value)
    if not path.is_file():
        raise ValueError(f"Declared source is missing: {path}")
    return path


def separate_timing(session):
    final = metadata(session, "native-final.json")
    offset = number(final.get("microphone_video_offset_seconds"))
    if offset is None or abs(offset) > 30:
        raise ValueError("Missing or implausible microphone offset. Review audio and frames separately.")
    # Keep speech that began before the first screen sample.
    return max(0, offset), max(0, -offset)


def rolling_index(session):
    """Normalize native video times to the same origin as the continuous microphone."""
    media = metadata(session, "manifest.json").get("media", {})
    if not media.get("rolling"):
        return None
    data = json.loads(session_path(session, media["rolling"]).read_text())
    if data.get("version") != 1 or not isinstance(data.get("parts"), list):
        raise ValueError("Invalid rolling video index")
    shift = separate_timing(session)[1]
    parts, seen, gaps = [], set(), []
    previous = 0.0
    for part in data["parts"]:
        start, end = number(part.get("start")), number(part.get("end"))
        if start is None or end is None or not 0 <= start < end or start + shift < previous:
            raise ValueError("Invalid or overlapping rolling part times")
        path = session_path(session, part["file"])
        if path in seen or not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Duplicate or missing rolling file: {part['file']}")
        seen.add(path)
        start, end = start + shift, end + shift
        if start > previous:
            gaps.append([previous, start])
        previous = end
        parts.append({"start": start, "end": end, "file": part["file"]})
    observed = number(metadata(session, "native-final.json").get("media_seconds"))
    if observed is not None and observed + shift > previous:
        gaps.append([previous, observed + shift])
    windows = [[lo + shift, hi + shift] for lo, hi in data.get("windows", [])]
    speech = [[lo + shift, hi + shift] for lo, hi in data.get("speech", [])]
    unverified = [{**part, "start": part["start"] + shift, "end": part["end"] + shift}
                  for part in data.get("unverified_parts", [])]
    return {**data, "windows": windows, "speech": speech, "parts": parts, "video_gaps": gaps,
            "unverified_parts": unverified,
            "kept_seconds": sum(row["end"] - row["start"] for row in parts)}


def inspect_session(session):
    require_finished_session(session)
    source = media_path(session)
    final = metadata(session, "native-final.json")
    media = metadata(session, "manifest.json").get("media", {})
    if media.get("rolling"):
        offset, shift = separate_timing(session)
        duration = number(final.get("media_seconds"))
        report = inspect_media(source, audio_offset=offset, span=duration + shift if duration is not None else None)
        # A partial video index must not suppress review of surviving speech.
        try:
            index = rolling_index(session)
            report["rolling"] = {k: v for k, v in index.items() if k != "parts"}
            report["rolling"]["file_count"] = len(index["parts"])
        except (ValueError, OSError, TypeError, KeyError) as error:
            report["video_error"] = str(error)
    elif media.get("audio") and not media.get("video"):
        offset, shift = separate_timing(session)
        duration = number(final.get("media_seconds"))
        report = inspect_media(source, audio_offset=offset, span=duration + shift if duration is not None else None)
    elif source:
        report = inspect_media(source)
    else:
        report = {"video": None, "audio_streams": [], "audio_stream_presence": "absent"}
    if media.get("frames") or source is None:
        try:
            rows = frame_records(session)
            if not rows:
                raise ValueError("No screenshots in the frame index")
            shift = separate_timing(session)[1] if media.get("audio") and not media.get("video") else 0
            duration = (number(final.get("media_seconds")) or rows[-1].get("media_seconds", rows[-1]["correlation_seconds"] - shift)) + shift
            report.update(screenshots=len(rows), unique_images=len({r["file"] for r in rows}),
                          first_screen_seconds=shift, observed_seconds=duration)
        except (ValueError, KeyError, TypeError, OSError) as error:
            if source is None:
                raise
            report["screenshot_error"] = str(error)
    if media.get("inputs"):
        report["inputs"] = {"events": final.get("input_count"), "warning": final.get("input_warning"),
                            "available": (session / "inputs.jsonl").is_file()}
    report["capture"] = {key: final.get(key) for key in
                         ("state", "stop_reason", "errors", "frames_missed", "frames_repeated_source", "session_bytes")}
    return report


def require_finished_session(session):
    manifest_path = session / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    final_path = session / "native-final.json"

    if final_path.is_file():
        final = json.loads(final_path.read_text())
        expected_pid = (manifest.get("process") or {}).get("pid")

        if expected_pid is not None and final.get("pid") != expected_pid:
            raise ValueError("Native final receipt belongs to a different capture process.")

        if final.get("state") not in {"stopped", "failed"}:
            raise ValueError("Native final receipt does not confirm that recording ended.")

        return

    state = manifest.get("state")

    if state in {"starting", "recording", "running", "capturing", "stopping", "finalizing"}:
        raise ValueError(f"Session state is {state}; leave active capture running and finalize before media review.")

    if (session / "native-status.json").exists():
        raise ValueError("Native recording has no final receipt; finalize before media review.")


def run_tool(command, timeout=120):
    if shutil.which(command[0]) is None:
        raise RuntimeError(f"Required tool unavailable: {command[0]}; no substitute was run.")

    result = subprocess.run(command, capture_output=True, text=True, timeout=timeout)

    if result.returncode or result.stderr.strip():
        raise RuntimeError(f"{command[0]} failed ({result.returncode}): {result.stderr.strip()}")

    return result.stdout


def number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None

    return result if math.isfinite(result) else None


def packet_coverage(packets, *, video_start, video_end, declared_start=None, tolerance=0.05):
    """Report timestamp coverage only; quiet samples still count as audio."""
    spans = []
    unknown_duration = 0

    for packet in packets:
        start = number(packet.get("pts_time"))
        duration = number(packet.get("duration_time"))

        if start is None:
            continue

        if duration is None or duration < 0:
            unknown_duration += 1
            continue

        spans.append((start, start + duration))

    spans.sort()

    if not spans:
        return {
            "status": "no_timed_packets",
            "timed_unit_count": 0,
            "unknown_duration_unit_count": unknown_duration,
            "gaps": [],
            "signal_analysis_performed": False,
        }

    first, covered_end = spans[0]
    gaps = []

    for start, end in spans[1:]:
        if start - covered_end > tolerance:
            gaps.append({"start": covered_end - video_start, "end": start - video_start,
                         "duration": start - covered_end})

        covered_end = max(covered_end, end)

    effective_start = max(first, declared_start) if declared_start is not None else first
    leading = max(0.0, effective_start - video_start)
    tail = None if video_end is None else max(0.0, video_end - covered_end)

    return {
        "status": "packet_timestamps_present",
        "timed_unit_count": len(spans),
        "unknown_duration_unit_count": unknown_duration,
        "first_pts_seconds": first,
        "effective_start_seconds": effective_start,
        "last_end_seconds": covered_end,
        "leading_uncovered_seconds": leading if leading > tolerance else 0.0,
        "trailing_uncovered_seconds": tail if tail is None or tail > tolerance else 0.0,
        "gaps": gaps,
        "gap_tolerance_seconds": tolerance,
        "signal_analysis_performed": False,
        "interpretation": "Packet absence is distinct from silence, mic audibility, and speaker identity.",
    }


def inspect_media(path, *, audio_offset=None, span=None):
    metadata = json.loads(run_tool([
        "ffprobe", *LOCAL_INPUT, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path),
    ]))
    streams = metadata.get("streams", [])
    videos = [stream for stream in streams if stream.get("codec_type") == "video"]

    if audio_offset is not None:
        tracks = [stream for stream in streams if stream.get("codec_type") == "audio"]
        if videos or len(tracks) != 1 or number(tracks[0].get("start_time")) is None:
            raise ValueError("Expected one timed microphone track for screenshots")
        video = None
        origin = number(tracks[0]["start_time"]) - audio_offset
        duration = span
    else:
        if not videos:
            raise ValueError("No video stream found")
        video = videos[0]
        origin = number(video.get("start_time"))
        if origin is None:
            raise ValueError("Missing video time origin")
        duration = number(video.get("duration"))
    end = origin + duration if duration is not None else None
    packets = json.loads(run_tool([
        "ffprobe", *LOCAL_INPUT, "-v", "error", "-select_streams", "a", "-show_packets",
        "-show_entries", "packet=stream_index,pts_time,duration_time", "-of", "json", str(path),
    ])).get("packets", [])
    decoded = json.loads(run_tool([
        "ffprobe", *LOCAL_INPUT, "-v", "error", "-select_streams", "a", "-show_frames",
        "-show_entries", "frame=stream_index,pts_time,nb_samples", "-of", "json", str(path),
    ])).get("frames", [])
    audio = []

    for stream in streams:
        if stream.get("codec_type") != "audio":
            continue

        selected = [packet for packet in packets if packet.get("stream_index") == stream["index"]]
        sample_rate = number(stream.get("sample_rate"))
        frame_spans = []

        for frame in decoded:
            if frame.get("stream_index") != stream["index"]:
                continue

            samples = number(frame.get("nb_samples"))
            frame_spans.append({"pts_time": frame.get("pts_time"),
                                "duration_time": samples / sample_rate if samples is not None and sample_rate else None})

        coverage = packet_coverage(frame_spans, video_start=origin, video_end=end,
                                   declared_start=number(stream.get("start_time")))
        coverage["basis"] = "decoded_audio_frame_pts_and_sample_count"
        coverage["interpretation"] = "Decoded sample absence is distinct from silence. Packet durations alone may stretch across missing samples in MOV; decoded nb_samples/sample_rate detects that case."
        audio.append({
            "stream": stream,
            "coverage": coverage,
            "packet_coverage": packet_coverage(selected, video_start=origin, video_end=end,
                                               declared_start=number(stream.get("start_time"))),
        })

    return {
        "version": 1,
        "inspected_at": utc_now(),
        "source": str(path),
        "source_bytes": path.stat().st_size,
        "video": video,
        "timeline_origin_pts_seconds": origin,
        "video_origin_pts_seconds": origin if video else None,
        "video_duration_seconds": duration if video else None,
        "audio_streams": audio,
        "microphone_track_verified": False,
        "audio_stream_presence": "present" if audio else "absent",
        "format": metadata.get("format", {}),
        "limits": [
            "Stream and packet inspection does not verify audible speech, microphone provenance, or window-only content.",
            "Coverage times use the session timeline; native AV timestamps remain in stream metadata.",
            "Audio frames are decoded for sample coverage; video is not fully decoded and no acoustic latency calibration or speaker attribution is claimed.",
            "MOV packet duration can span a missing-audio gap; coverage uses decoded frame sample counts while packet_coverage retains the container timestamps for comparison.",
        ],
    }


def frame_records(session):
    index = session / "frames" / "index.jsonl"

    if not index.is_file():
        raise ValueError(f"Frame index unavailable: {index}")

    media = metadata(session, "manifest.json").get("media", {})
    shift = separate_timing(session)[1] if media.get("audio") and not media.get("video") else 0
    rows = []

    for line_number, line in enumerate(index.read_text().splitlines(), 1):
        if not line.strip():
            continue

        row = json.loads(line)
        time_key = "source_media_seconds" if row.get("source_media_seconds") is not None else "media_seconds"
        timestamp = number(row.get(time_key))

        if timestamp is None:
            raise ValueError(f"Frame index line {line_number} lacks a finite media timestamp.")

        path = session_path(session, row["file"])

        if not path.is_file():
            raise ValueError(f"Indexed frame is missing: {path}")

        rows.append({**row, "resolved_path": str(path), "correlation_seconds": timestamp + shift,
                     "correlation_time_field": time_key})

    return rows


def movie_frames(session, requested, count, movie=None):
    """Select by actual presentation times, including sparse, variable-rate recordings."""
    require_finished_session(session)
    movie = movie or media_path(session)
    if movie is None:
        raise ValueError("No movie or screenshot index")
    # Avoid rescanning an entire recording for each reference in a long review.
    stat_info = movie.stat()
    key = f"{stat_info.st_ino}-{stat_info.st_size}-{stat_info.st_mtime_ns}"
    output = session_path(session, f"review/stills/{key}")
    output.mkdir(parents=True, exist_ok=True)
    index = session_path(session, output / "times.json")
    if index.exists():
        probe = json.loads(index.read_text())
        origin, times = probe["origin"], probe["times"]
    else:
        raw = run_tool(["ffprobe", *LOCAL_INPUT, "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=start_time:packet=pts_time,flags", "-of", "json", str(movie)])
        probe = json.loads(raw)
        origin = number(probe["streams"][0].get("start_time")) if probe.get("streams") else None
        if origin is None:
            raise ValueError("Video origin unavailable")
        times = {number(row.get("pts_time")) for row in probe.get("packets", []) if "D" not in row.get("flags", "")}
        times.discard(None)
        if not times:
            raise ValueError("No timed video samples available")
        if shutil.disk_usage(output).free < 1 << 30:
            raise ValueError("Insufficient disk space for stills")
        write_json(index, {"origin": origin, "times": sorted(times)})
    rows = []
    for pts in sorted(times, key=lambda t: (abs(t - origin - requested), t))[:count]:
        seconds = pts - origin
        path = session_path(session, output / f"{seconds:.6f}.png")
        if not path.is_file():
            if shutil.disk_usage(output).free < 1 << 30:
                raise ValueError("Insufficient disk space for stills")
            # Seek just before the chosen packet. Keep stream PTS to verify the decoded frame.
            with tempfile.TemporaryDirectory(dir=output) as temp:
                image = Path(temp) / "frame.png"
                command = ["ffmpeg", "-nostdin", *LOCAL_INPUT, "-v", "info", "-copyts", "-seek_timestamp", "1", "-ss", str(max(0, pts - 0.00001)),
                           "-i", str(movie), "-map", "0:v:0", "-vf", "showinfo", "-fps_mode", "passthrough",
                           "-frames:v", "1", str(image)]
                result = subprocess.run(command, capture_output=True, text=True, timeout=60)
                match = re.search(r"n:\s*0\s+pts:\s*(-?\d+)\s+pts_time:", result.stderr)
                basis = re.search(r"config in time_base:\s*(\d+)/(\d+)", result.stderr)
                if result.returncode or not match or not basis or not image.is_file():
                    raise RuntimeError(f"Could not decode frame at {seconds}s: {result.stderr[-300:]}")
                actual = int(match[1]) * int(basis[1]) / int(basis[2])
                if abs(actual - pts) > 0.00001:
                    raise RuntimeError(f"Frame seek mismatch: expected {pts}, decoded {actual}")
                image.replace(path)
        rows.append({"file": str(path.relative_to(session)), "resolved_path": str(path),
                     "correlation_seconds": seconds, "correlation_time_field": "video_packet_pts"})
    return rows


def inputs(session, start, end, motion=False):
    """Filter a part's event stream without loading an entire playthrough."""
    require_finished_session(session)
    if not math.isfinite(start) or not math.isfinite(end) or start > end:
        raise ValueError("Provide a finite increasing time range")
    media = metadata(session, "manifest.json").get("media", {})
    if not media.get("inputs"):
        raise ValueError("Inputs were off for this recording")
    shift = separate_timing(session)[1] if media.get("audio") and not media.get("video") else 0
    events, skipped = [], 0
    with session_path(session, media["inputs"]).open() as stream:
        for line in stream:
            event = json.loads(line)
            t = number(event.get("media_seconds"))
            if t is None:
                raise ValueError("Missing input time")
            if start <= t + shift <= end:
                if not motion and event.get("type") == "move":
                    skipped += 1
                    continue
                events.append({**event, "correlation_seconds": t + shift})
    return {"events": events, "moves_omitted": skipped,
            "warning": metadata(session, "native-final.json").get("input_warning")}


def select_frames(session, requested, *, count=3, radius=2.0, source="auto"):
    if not 1 <= count <= 12 or radius < 0 or not math.isfinite(radius) or not math.isfinite(requested) or requested < 0:
        raise ValueError("Use 1–12 images, nonnegative finite radius and time.")
    require_finished_session(session)
    media = metadata(session, "manifest.json").get("media", {})
    index = rolling_index(session) if source != "screenshots" else None
    part = next((p for p in index["parts"] if p["start"] <= requested < p["end"]), None) if index else None
    has_stills = (session / "frames/index.jsonl").is_file()
    if source == "screenshots" or (source == "auto" and has_stills and not part and not media.get("video")):
        nearest = sorted(frame_records(session), key=lambda row: abs(row["correlation_seconds"] - requested))
        rows = []
        seen = set()
        for row in nearest:
            if row["file"] not in seen:
                rows.append(row)
                seen.add(row["file"])
    elif part:
        rows = movie_frames(session, requested - part["start"], count, session_path(session, part["file"]))
        for row in rows:
            row["video_file"] = part["file"]
            row["local_seconds"] = row["correlation_seconds"]
            row["correlation_seconds"] += part["start"]
    elif index is not None or (media and not media.get("video")):
        return {"requested_media_seconds": requested, "frames": [], "radius_seconds": radius,
                "uncertainty": "No video retained at this time."}
    else:
        rows = movie_frames(session, requested, count)
    chosen = []

    for row in rows[:count]:
        delta = row["correlation_seconds"] - requested
        chosen.append({**row, "delta_seconds": delta, "within_requested_radius": abs(delta) <= radius})

    return {
        "requested_media_seconds": requested,
        "radius_seconds": radius,
        "frames": chosen,
        "uncertainty": "Check source age and distance. Nearby frames may show a different action than the one the speaker meant.",
    }


def sha256(path):
    digest = hashlib.sha256()

    with path.open("rb") as source:
        for block in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(block)

    return digest.hexdigest()


def seal(session, extra_paths, lock):
    session = session.resolve()
    require_finished_session(session)
    source = media_path(session)
    paths = {source} if source else set()
    if (session / "inputs.jsonl").is_file():
        paths.add(session_path(session, "inputs.jsonl"))
    index = rolling_index(session)
    if index is not None:
        paths.add(session_path(session, metadata(session, "manifest.json")["media"]["rolling"]))
        paths.update(session_path(session, part["file"]) for part in index["parts"])

    if (session / "frames" / "index.jsonl").is_file():
        paths.add(session / "frames" / "index.jsonl")
        paths.update(Path(row["resolved_path"]) for row in frame_records(session))

    for value in extra_paths:
        path = session_path(session, value)

        if not path.is_file():
            raise ValueError(f"Evidence file unavailable: {path}")

        paths.add(path)

    records = []

    for path in sorted(paths):
        record = {"file": str(path.relative_to(session)), "bytes": path.stat().st_size,
                  "sha256": sha256(path)}

        if lock:
            path.chmod(stat.S_IMODE(path.stat().st_mode) & ~0o222)

        records.append(record)

    manifest = {"version": 1, "sealed_at": utc_now(), "write_bits_removed": lock, "files": records}
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
    destination = session / "review" / f"evidence-manifest-{stamp}.json"
    write_json(destination, manifest)
    return {"manifest": str(destination), "files": len(records), "write_bits_removed": lock}


def transcribe(session, model_path, output, language, threads, *, vad=True):
    session = session.resolve()
    require_finished_session(session)
    model_path = model_path.expanduser().resolve()

    if not model_path.is_dir():
        raise ValueError("--model-path must be an existing local faster-whisper model directory; no download is permitted.")

    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise RuntimeError("Installed faster_whisper is required; no package installation or substitute was attempted.") from error

    media = media_path(session)
    report = inspect_session(session)

    if len(report["audio_streams"]) != 1:
        raise ValueError("Automatic transcription requires exactly one audio stream; inspect and select the intended source explicitly outside this helper.")

    destination = session_path(session, output)
    destination.mkdir(parents=True, exist_ok=False)
    status_path = destination / "status.json"
    write_json(status_path, {"state": "running", "started_at": utc_now()})

    temp = None
    try:
        origin = report["timeline_origin_pts_seconds"]
        # Keep audio that starts before movie time zero. Map recognized words back
        # to their signed positions on the original timeline after transcription.
        start = number(report["audio_streams"][0]["stream"].get("start_time"))
        pre_roll = max(0, origin - start) if start is not None else 0
        duration = number(report["format"].get("duration")) or 0
        if shutil.disk_usage(destination).free < (1 << 30) + duration * 32000:
            raise ValueError("Insufficient space for temporary transcription audio")
        temp = tempfile.TemporaryDirectory(dir=destination)
        wav = Path(temp.name) / "audio-media-timeline.wav"
        run_tool([
            "ffmpeg", "-nostdin", *LOCAL_INPUT, "-v", "error", "-copyts", "-i", str(media),
            "-map", "0:a:0", "-vn", "-af",
            f"asetpts=PTS-({origin - pre_roll})/TB,aresample=16000:async=1:first_pts=0",
            "-ac", "1", "-c:a", "pcm_s16le", str(wav),
        ], timeout=300)
        os.environ["HF_HUB_OFFLINE"] = "1"
        os.environ["TRANSFORMERS_OFFLINE"] = "1"
        model = WhisperModel(str(model_path), device="cpu", compute_type="int8",
                             cpu_threads=threads, local_files_only=True)
        # Decode separated utterances on their original timeline. Concatenating
        # speech across silence can cause repeated observations to disappear.
        clip_times = "0"
        speech = []
        if vad:
            from faster_whisper.audio import decode_audio
            from faster_whisper.vad import get_speech_timestamps
            audio = decode_audio(str(wav), sampling_rate=16000)
            speech = [[chunk["start"] / 16000, chunk["end"] / 16000]
                      for chunk in get_speech_timestamps(audio)]
            if speech:
                clip_times = [t for span in speech for t in span]
        else:
            audio = str(wav)
        segments, info = model.transcribe(audio, language=language, word_timestamps=True,
                                          clip_timestamps=clip_times, condition_on_previous_text=False)
        if vad and not speech:
            segments = ()
        provenance = {
            "tool": "faster_whisper", "version": importlib.metadata.version("faster-whisper"),
            "model_path": str(model_path), "local_files_only": True, "uploads": False,
            "source_media": str(media.relative_to(session)), "source_sha256": sha256(media),
            "timeline_origin_pts_seconds": origin, "audio_pre_roll_seconds": pre_roll, "audio_coverage": report["audio_streams"][0]["coverage"],
            "timestamp_basis": "Session seconds; source PTS preserved, timeline origin subtracted, leading/internal missing audio padded in derivative. No absent tail invented.",
            "transcription_kind": "machine_asr_unverified", "speaker": "unknown",
            "settings": {"language": language, "threads": threads, "compute_type": "int8",
                         "word_timestamps": True, "vad_filter": vad, "condition_on_previous_text": False},
            "language_detected": info.language, "language_probability": info.language_probability,
            "uncertainty": "Model words and timings may be wrong. Speaker identity, completeness of every utterance, and verbatim accuracy require review.",
        }
        write_json(destination / "provenance.json", provenance)
        count = 0
        recognized = []

        with (destination / "raw-asr.jsonl").open("x", buffering=1) as raw, \
                (destination / "transcript.jsonl").open("x", buffering=1) as normalized:
            for segment in segments:
                raw_record = dataclasses.asdict(segment)
                raw.write(json.dumps(raw_record, ensure_ascii=False) + "\n")
                words = [{**word, "start": word["start"] - pre_roll, "end": word["end"] - pre_roll}
                         for word in raw_record.get("words") or []]
                record = {
                    "id": segment.id, "media_start": segment.start - pre_roll, "media_end": segment.end - pre_roll,
                    "text": segment.text, "speaker": "unknown", "attribution": "unverified",
                    "transcription_kind": "machine_asr_unverified", "words": words,
                    "raw_source": "raw-asr.jsonl", "uncertainty": ["ASR words and speaker attribution are unverified."],
                }
                normalized.write(json.dumps(record, ensure_ascii=False) + "\n")
                count += 1
                recognized.append([record["media_start"], record["media_end"]])

        checked = [[a - pre_roll, b - pre_roll] for a, b in speech]
        checked += report.get("rolling", {}).get("speech", [])
        missed = [span for span in checked if not any(a < span[1] and span[0] < b for a, b in recognized)]
        write_json(status_path, {"state": "complete", "completed_at": utc_now(), "segments": count,
                                 "speech_without_transcript": missed,
                                 "raw_sha256": sha256(destination / "raw-asr.jsonl")})
    except Exception as error:
        write_json(status_path, {"state": "failed", "failed_at": utc_now(), "error": str(error),
                                 "partial_outputs_preserved": True})
        raise

    finally:
        if temp is not None:
            temp.cleanup()
    return {"output": str(destination), "segments": count, "kind": "machine_asr_unverified",
            "speech_without_transcript": missed}


def segments(session, output):
    directory = session_path(session, output)
    status = metadata(directory, "status.json")
    rows = [json.loads(line) for line in (directory / "transcript.jsonl").read_text().splitlines()]
    if status.get("state") != "complete" or status.get("segments") != len(rows):
        raise ValueError("Transcript incomplete. Preserve it and report partial coverage.")
    if not rows:
        raise ValueError("No speech recognized. Check the audio before concluding there was no feedback.")
    return rows


def timeline(session, output):
    """Readable source order, independent of the recognizer's segment numbering."""
    lines = []
    for i, row in enumerate(segments(session, output), 1):
        words = row.get("words", [])
        weak = [w["word"].strip() for w in words if w.get("probability", 1) < 0.55]
        flag = "  [check: " + ", ".join(weak) + "]" if weak else ""
        lines.append(f"S{i} {row['media_start']:.2f}–{row['media_end']:.2f}  {row['text'].strip()}{flag}")
    return "\n".join(lines)


def audit(session, output, report, mapping):
    """Account for each recognized passage without putting working notes in the handoff."""
    rows = segments(session, output)
    text = report.read_text()
    if re.search(r"/(?:Users|Volumes|home|private/var|var/folders|tmp)/|file://|[A-Za-z]:\\", text):
        raise ValueError("Report contains a machine-local path")
    evidence = set()
    for link in re.findall(r"\]\(([^)]+)\)", text):
        if link.startswith("#"):
            continue
        if re.fullmatch(r"insights/F[0-9]{2,}-[a-z0-9-]+/insight[.]md", link):
            if not session_path(report.parent, link).is_file():
                raise ValueError(f"Missing insight: {link}")
            continue
        clip = re.fullmatch(r"insights/F[0-9]{2,}-[a-z0-9-]+/evidence/clip-[0-9p-]+[.](?:mp4|m4a)", link)
        if not (clip or link.startswith("evidence/")) or ".." in Path(link).parts:
            raise ValueError(f"Expected a relative evidence link: {link}")
        path = session_path(report.parent, link)
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing evidence: {link}")
        evidence.add(link)
    covered, omitted = set(), set()
    for line_no, line in enumerate(mapping.read_text().splitlines(), 1):
        if not line.strip():
            continue
        match = re.fullmatch(r"S(\d+)(?:-S(\d+))?\s+(.+)", line.strip())
        if not match:
            raise ValueError(f"Expected S1-S3 F01 or S4 skip greeting at line {line_no}")
        start, end = int(match[1]), int(match[2] or match[1])
        if not 1 <= start <= end <= len(rows):
            raise ValueError(f"Invalid source range at line {line_no}")
        indices = set(range(start, end + 1))
        if match[3].startswith("skip ") and match[3][5:].strip():
            omitted.update(indices)
        else:
            for item in match[3].split():
                if not re.fullmatch(r"F\d+", item) or not re.search(rf"\b{item}\b", text):
                    raise ValueError(f"Unknown feedback item {item} at line {line_no}")
            covered.update(indices)
    if omitted & covered:
        raise ValueError("A passage cannot be both included and skipped")
    missing = sorted(set(range(1, len(rows) + 1)) - covered - omitted)
    if missing:
        raise ValueError("Unreviewed passages: " + ", ".join(f"S{i}" for i in missing))
    return {"recognized_segments": len(rows), "linked": len(covered), "excluded": len(omitted),
            "evidence_files": len(evidence), "scope": "References only. Check meaning, corrections and ASR omissions separately."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    for name in ("inspect", "inputs", "frames", "seal", "transcribe", "timeline", "audit"):
        command = commands.add_parser(name)
        command.add_argument("session", type=Path)

        if name in ("transcribe", "timeline", "audit"):
            command.add_argument("--output", default="review/transcription")
        if name == "audit":
            command.add_argument("--report", type=Path, required=True)
            command.add_argument("--map", type=Path, required=True)
        elif name == "inputs":
            command.add_argument("--start", type=float, required=True)
            command.add_argument("--end", type=float, required=True)
            command.add_argument("--motion", action="store_true", help="Include pointer movement samples")
        elif name == "frames":
            command.add_argument("--source", choices=("auto", "video", "screenshots"), default="auto")
            command.add_argument("--time", type=float, required=True)
            command.add_argument("--count", type=int, default=3)
            command.add_argument("--radius", type=float, default=2.0)
        elif name == "seal":
            command.add_argument("--lock", action="store_true")
            command.add_argument("--path", action="append", default=[])
        elif name == "transcribe":
            command.add_argument("--model-path", type=Path, required=True)
            command.add_argument("--language", default=None)
            command.add_argument("--no-vad", action="store_true", help="Second pass including quiet audio")
            command.add_argument("--threads", type=int, default=4)

    args = parser.parse_args()
    session = args.session.resolve()

    try:
        if not session.is_dir():
            raise ValueError(f"Session directory unavailable: {session}")

        if args.command == "timeline":
            print(timeline(session, args.output))
            return 0
        if args.command == "audit":
            result = audit(session, args.output, args.report, args.map)
        elif args.command == "inspect":
            result = inspect_session(session)
            write_json(session / "review" / "media-report.json", result)
        elif args.command == "inputs":
            result = inputs(session, args.start, args.end, args.motion)
        elif args.command == "frames":
            result = select_frames(session, args.time, count=args.count, radius=args.radius, source=args.source)
        elif args.command == "seal":
            result = seal(session, args.path, args.lock)
        else:
            if args.threads < 1:
                raise ValueError("--threads must be positive.")
            result = transcribe(session, args.model_path, args.output, args.language, args.threads, vad=not args.no_vad)

        print(json.dumps(result, indent=2, ensure_ascii=False))
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"review: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
