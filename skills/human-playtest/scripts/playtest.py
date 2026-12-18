#!/usr/bin/env python3
"""Explicit capture launch, durable session ownership, and live controls."""

import argparse
from contextlib import contextmanager
from datetime import datetime
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import subprocess
import sys
import time
import uuid

import configuration as config
import runs

try:
    import fcntl
except ImportError:
    fcntl = None


Error = config.Error
SOURCES = [Path(__file__).with_name(name) for name in ("capture.swift", "picker.swift", "rolling.swift", "storage.swift", "controls.swift", "inputs.swift")]


def now():
    return datetime.now().astimezone().isoformat()


@contextmanager
def locked(path):
    if fcntl is None:
        raise Error("Session controls and configuration writes require a Unix host; native capture requires macOS 15+. Configuration read/resolve remain available.")
    config.ensure_directory(Path(path).parent)
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(descriptor, "a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


@lru_cache(maxsize=1)
def swift_version():
    # One compiler lookup per supervisor, including all pause/resume cycles.
    version = subprocess.run(["xcrun", "swiftc", "--version"], capture_output=True, text=True, timeout=15)
    if version.returncode:
        raise Error(f"Swift compiler unavailable: {version.stderr.strip()}")
    return version.stdout


def native_binary():
    if sys.platform != "darwin":
        raise Error("Native capture requires macOS 15 or later; no alternate recorder is substituted")
    if int(platform.mac_ver()[0].split(".")[0]) < 15:
        raise Error("Native capture requires macOS 15 or later")
    architecture = platform.machine()
    info = plistlib.dumps({
        "CFBundleIdentifier": "io.furanku.skills.human-playtest.capture",
        "CFBundleName": "Human Playtest Capture",
        "NSMicrophoneUsageDescription": "Record your spoken playtest feedback alongside the explicitly selected capture target.",
    })
    source_bytes = b"\n".join(source.read_bytes() for source in SOURCES)
    digest = hashlib.sha256(source_bytes + architecture.encode() + swift_version().encode() + info).hexdigest()[:20]
    directory = config.home() / "cache" / "native" / digest
    binary = directory / "capture"
    with locked(directory / "build.lock"):
        if not binary.is_file():
            (directory / "Info.plist").write_bytes(info)
            snapshot = directory / "capture.swift"
            snapshot.write_bytes(source_bytes)
            temporary = directory / f"capture-{uuid.uuid4().hex}.tmp"
            command = ["xcrun", "swiftc", "-O", "-parse-as-library", "-target", f"{architecture}-apple-macos15.0", str(snapshot), "-o", str(temporary),
                       "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", str(directory / "Info.plist")]
            result = subprocess.run(command, capture_output=True, text=True, timeout=120)
            if result.returncode:
                temporary.unlink(missing_ok=True)
                raise Error(f"Native capture build failed; no fallback used:\n{result.stderr.strip()}")
            temporary.chmod(0o700)
            temporary.replace(binary)
    return binary


def list_targets(binary=None):
    binary = binary or native_binary()
    result = subprocess.run([str(binary), "targets"], capture_output=True, text=True, timeout=30)
    if result.returncode:
        raise Error(f"Target discovery failed; no fallback used: {result.stderr.strip() or result.stdout.strip()}")
    try:
        targets = json.loads(result.stdout)
    except ValueError as error:
        raise Error("Native target discovery returned invalid JSON") from error
    if not isinstance(targets, dict) or not all(isinstance(targets.get(kind), list) for kind in ("windows", "displays")):
        raise Error("Native target discovery omitted windows or displays")
    return targets


def authorize_permission(kind):
    result = subprocess.run([str(native_binary()), f"authorize-{kind}"], capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise Error(f"{kind} permission request did not succeed: {result.stderr.strip() or result.stdout.strip()}")
    try:
        return json.loads(result.stdout)
    except ValueError as error:
        raise Error("Native permission request returned invalid JSON") from error


def exact_target(target, available):
    if target is None:
        raise Error("Choose an exact target with --window ID or --display ID after running targets")
    key = "windows" if target["type"] == "window" else "displays"
    matches = [row for row in available[key] if row.get("id") == target["id"]]
    if len(matches) != 1:
        raise Error(f"Requested {target['type']} {target['id']} is unavailable; capture was not started")
    selected = {"type": target["type"], **matches[0]}
    if "rect" in target:
        x, y, w, h = target["rect"]
        if x + w > selected["width"] or y + h > selected["height"]:
            raise Error("Region extends beyond the selected display")
        selected["rect"] = target["rect"]
    return selected


def process_identity(pid):
    if type(pid) is not int or pid <= 0:
        return None
    env = {**os.environ, "LC_ALL": "C"}
    start = subprocess.run(["ps", "-p", str(pid), "-o", "lstart="], capture_output=True, text=True, env=env, timeout=5)
    command = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True, env=env, timeout=5)
    if start.returncode or command.returncode or not start.stdout.strip() or not command.stdout.strip():
        return None
    return {"pid": pid, "start_token": start.stdout.strip(), "command": command.stdout.strip()}


def owned_process(manifest):
    expected = manifest.get("process") or {}
    actual = process_identity(expected.get("pid"))
    return actual is not None and all(actual.get(field) == expected.get(field) for field in ("pid", "start_token", "command"))


def session_path(identifier):
    candidate = Path(identifier).expanduser()
    if candidate.is_dir():
        path = candidate.resolve()
    else:
        if not re.fullmatch(r"[0-9]{8}T[0-9]{6}-[a-f0-9]{12}", str(identifier)):
            raise Error("Session must be an existing directory or a session ID returned by start")
        entry = config.read_json(config.home() / "session-index" / f"{identifier}.json")
        path = Path(entry["path"]).resolve()
    manifest = config.read_json(path / "manifest.json")
    if manifest.get("version") != 1 or manifest.get("session_path") != str(path):
        raise Error("Session manifest identity does not match its directory")
    if candidate.is_dir() is False and manifest.get("session_id") != str(identifier):
        raise Error("Session registry and manifest IDs differ")
    return path, manifest


def optional_json(path):
    return config.read_json(path) if path.exists() else None


def disk_bytes(path):
    # Native files are written directly beneath the session, including screen.mov.
    # Symlinks are excluded so unrelated evidence is not counted through aliases.
    total = 0
    for child in path.rglob("*"):
        try:
            if child.is_file() and not child.is_symlink():
                total += child.stat().st_size
        except FileNotFoundError:
            # Atomic native metadata replacements may remove a temporary file
            # between listing and stat. Media files are retained in place.
            continue
    return total


def status(identifier):
    path, manifest = session_path(identifier)
    native = optional_json(path / "native-status.json")
    final = optional_json(path / "native-final.json")
    live = owned_process(manifest)
    expected_pid = (manifest.get("process") or {}).get("pid")
    for report in (native, final):
        if report is not None and report.get("pid") != expected_pid:
            raise Error("Native report PID does not match session ownership")
    if final is not None:
        state = final.get("state", "unknown")
    elif live:
        state = (native or {}).get("state", "starting")
    else:
        state = "stale_or_exited_without_finalization"
    return {"session_id": manifest["session_id"], "session_path": str(path), "state": state,
            "process_owned_and_live": live, "process": manifest.get("process"),
            "actual_bytes": disk_bytes(path), "checked_at": now(),
            "control": optional_json(path / "control.json"), "native": native, "final": final}


def choose(settings, *, ready_file=None):
    config.ensure_directory(settings["output_root"])
    command = [str(native_binary()), "pick", json.dumps(settings)]
    if ready_file:
        command.append(str(ready_file))
    picker = subprocess.run(command, capture_output=True, text=True)
    if picker.returncode:
        raise Error(f"Picker failed: {picker.stderr.strip()}")
    choice = json.loads(picker.stdout)
    if choice.get("cancelled"):
        return None
    if set(choice) - {"picker_source"} != config.PICKER_FIELDS | {"target", "expected"}:
        raise Error("Picker returned incomplete choices")
    return choice


def start(project, overrides, wait_seconds=30, *, expected=None, controller=None, opened=None, stop_file=None):
    resolved = config.resolve(project, overrides)
    settings = resolved["settings"]
    if settings["target"] is None:
        raise Error("Choose an exact target with --window ID or --display ID after running targets")
    rolling = settings["mode"] == "rolling"
    if rolling and settings["audio"] != "microphone":
        raise Error("Rolling video requires the microphone for speech detection")
    binary = native_binary()
    target = exact_target(settings["target"], list_targets(binary))
    if expected is not None and any(target.get(key) != value for key, value in expected.items()):
        raise Error("The selected source changed. Reopen the picker.")
    if stop_file and stop_file.exists():
        return None
    media = {}
    if settings["mode"] == "video":
        media["video"] = "screen.mov"
    elif settings["audio"] == "microphone":
        media["audio"] = "mic.m4a"
    if rolling:
        media["rolling"] = "rolling.json"
    if settings["inputs"]:
        media["inputs"] = "inputs.jsonl"
    if settings["screenshots"]:
        media["frames"] = "frames/index.jsonl"
    session_id = datetime.now().astimezone().strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:12]
    path = Path(settings["output_root"]) / session_id
    config.ensure_directory(path.parent)
    path.mkdir(mode=0o700)
    created = datetime.now().astimezone()
    manifest = {"version": 1, "session_id": session_id, "session_path": str(path),
                "created_at": created.isoformat(), "timezone": os.environ.get("TZ") or created.tzname(),
                "project_path": resolved["project_path"], "settings": settings,
                "provenance": resolved["provenance"], "target": target,
                "media": media, "state": "starting", "process": None}
    config.write_json(path / "manifest.json", manifest)
    config.write_json(path / "control.json", {"stop_reason": None, "max_seconds": settings["max_seconds"], "max_bytes": settings["max_bytes"]})
    config.write_json(config.home() / "session-index" / f"{session_id}.json", {"session_id": session_id, "path": str(path)})
    if opened:
        opened(path)
    command = [str(binary), "run", "--session", str(path), "--target-type", settings["target"]["type"],
               "--target-id", str(settings["target"]["id"]), "--interval", str(settings["interval"]), "--audio", settings["audio"]]
    command += ["--mode", settings["mode"], "--screenshots", "yes" if settings["screenshots"] else "no"]
    if settings["inputs"]:
        command += ["--inputs", "yes"]
    if controller:
        command += ["--controller", str(controller)]
    if rolling:
        command += ["--lookback", str(settings["lookback_minutes"] * 60.0)]
    if "rect" in target:
        command += ["--rect", ",".join(map(str, target["rect"]))]
    if "pid" in target:
        command += ["--owner", str(target["pid"])]
    if target["type"] == "display":
        command += ["--size", f'{target["width"]},{target["height"]}']
    try:
        descriptor = os.open(path / "native.log", os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
        with os.fdopen(descriptor, "a") as log:
            child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    except OSError as error:
        manifest.update(state="failed", launch_error=str(error))
        config.write_json(path / "manifest.json", manifest)
        raise Error(f"Native launch failed for session {path}: {error}") from error
    try:
        identity = process_identity(child.pid)
    except (OSError, subprocess.TimeoutExpired):
        identity = None
    manifest["process"] = {**(identity or {"pid": child.pid, "start_token": None, "command": None}), "binary": str(binary)}
    config.write_json(path / "manifest.json", manifest)
    deadline = time.monotonic() + wait_seconds
    stopping = False
    while time.monotonic() < deadline:
        native = optional_json(path / "native-status.json")
        final = optional_json(path / "native-final.json")
        if controller and final is not None:
            return status(str(path))
        if child.poll() is not None or final is not None or (native or {}).get("state") == "failed":
            raise Error(f"Capture failed or stopped before readiness; inspect {path / 'native.log'} and native-final.json. Session: {path}")
        if stop_file and stop_file.exists() and not stopping:
            with locked(path / "control.lock"):
                control = config.read_json(path / "control.json")
                control["stop_reason"] = control.get("stop_reason") or "user_requested"
                config.write_json(path / "control.json", control)
            stopping = True
        if not stopping and native and native.get("pid") == child.pid and native.get("ready") is True and native.get("state") == "recording" and identity is not None:
            manifest["state"] = "recording"
            manifest["ready_at"] = now()
            config.write_json(path / "manifest.json", manifest)
            return status(str(path))
        time.sleep(0.1)
    # Control-file stop preserves native finalization. Never kill a process to
    # satisfy a readiness deadline or a cap update.
    with locked(path / "control.lock"):
        control = config.read_json(path / "control.json")
        control["stop_reason"] = control.get("stop_reason") or "startup_readiness_timeout"
        config.write_json(path / "control.json", control)
    raise Error(f"Capture did not become ready within {wait_seconds}s; graceful stop requested. No process killed. Inspect status for session {path}")


def update_control(identifier, patch):
    path, manifest = session_path(identifier)
    unknown = set(patch) - {"max_seconds", "max_bytes", "stop_reason"}
    if unknown:
        raise Error("Only max_seconds, max_bytes and stop_reason can change live")
    config.validate_settings({key: value for key, value in patch.items() if key != "stop_reason"})
    if "stop_reason" in patch and (not isinstance(patch["stop_reason"], str) or not patch["stop_reason"].strip()):
        raise Error("A stop request needs a nonempty reason; it cannot be reset")
    with locked(path / "control.lock"):
        if (path / "native-final.json").exists():
            raise Error("Session is already finalized; its controls were not modified")
        if not owned_process(manifest):
            raise Error("Session process is absent or its ownership token changed; control was not modified and no process was signaled")
        control = config.read_json(path / "control.json")
        if control.get("stop_reason") and "stop_reason" in patch:
            patch = {key: value for key, value in patch.items() if key != "stop_reason"}
        control.update(patch)
        config.write_json(path / "control.json", control)
    return status(str(path))


def stop(identifier, wait_seconds=30):
    current = status(identifier)
    if current["final"] is not None:
        return {**current, "stop_complete": True}
    update_control(identifier, {"stop_reason": "user_requested"})
    deadline = time.monotonic() + wait_seconds
    while time.monotonic() < deadline:
        current = status(identifier)
        if current["final"] is not None:
            return {**current, "stop_complete": True}
        if not current["process_owned_and_live"]:
            break
        time.sleep(0.2)
    final_check = status(identifier)
    if final_check["final"] is not None:
        return {**final_check, "stop_complete": True}
    return {**final_check, "stop_complete": False,
            "message": "Graceful stop requested; finalization is not confirmed. Evidence retained; no forced termination."}


def cap_value(value, integer=False):
    if value.lower() in ("none", "null"):
        return None
    try:
        result = int(value) if integer else float(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("Use a positive number or none") from error
    return result


def setting_arguments(parser):
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--window", type=int)
    target.add_argument("--display", type=int)
    target.add_argument("--region", type=int, nargs=5, metavar=("DISPLAY", "X", "Y", "WIDTH", "HEIGHT"))
    parser.add_argument("--mode", choices=("video", "screenshots", "rolling"))
    parser.add_argument("--lookback-minutes", type=float, help="Video lead-in for rolling mode")
    parser.add_argument("--screenshots", action=argparse.BooleanOptionalAction, default=None,
                        help="Also save periodic PNGs while recording video")
    parser.add_argument("--interval", type=float, help="PNG interval in seconds. Alone selects screenshots only")
    parser.add_argument("--inputs", action=argparse.BooleanOptionalAction, default=None, help="Record interactions (on by default)")
    parser.add_argument("--audio", choices=("microphone", "none"))
    parser.add_argument("--max-seconds", type=cap_value, default=argparse.SUPPRESS)
    parser.add_argument("--max-bytes", type=lambda value: cap_value(value, True), default=argparse.SUPPRESS)
    parser.add_argument("--output-root")


def overrides_from(args):
    values = vars(args)
    result = {key: values[key] for key in ("max_seconds", "max_bytes") if key in values}
    result.update({key: values[key] for key in ("mode", "lookback_minutes", "interval", "screenshots", "inputs", "audio", "output_root") if values.get(key) is not None})
    if values.get("region"):
        display, *rect = values["region"]
        result["target"] = {"type": "display", "id": display, "rect": rect}
    if "lookback_minutes" in result:
        if result.get("mode", "rolling") != "rolling":
            raise Error("--lookback-minutes is only for rolling mode")
        result["mode"] = "rolling"
    if result.get("screenshots") is False and ("interval" in result or result.get("mode") == "screenshots"):
        raise Error("--no-screenshots conflicts with the requested screenshot capture")
    if "interval" in result:
        if "mode" not in result and "screenshots" not in result:
            result["mode"] = "screenshots"  # Legacy interval-only invocation.
        else:
            result["screenshots"] = True
    for kind in ("window", "display"):
        if values.get(kind) is not None:
            result["target"] = {"type": kind, "id": values[kind]}
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("targets")
    permission = commands.add_parser("permissions", help="Explicitly request OS permission; does not start recording")
    permission.add_argument("kind", choices=("screen", "microphone"))
    for name in ("pick", "run", "start"):
        launch = commands.add_parser(name, help="Interactive setup" if name != "start" else "Direct capture")
        launch.add_argument("--path", default=".")
        launch.add_argument("--wait-seconds", type=float, default=30)
        if name != "start":
            launch.add_argument("--wait", action="store_true", help="Wait for the completed run, including any pauses")
        setting_arguments(launch)
    for name in ("status", "wait", "stop", "pause", "resume", "limits"):
        command = commands.add_parser(name)
        command.add_argument("session")
        if name == "stop":
            command.add_argument("--wait-seconds", type=float, default=30)
        if name == "limits":
            command.add_argument("--max-seconds", type=cap_value, default=argparse.SUPPRESS)
            command.add_argument("--max-bytes", type=lambda value: cap_value(value, True), default=argparse.SUPPRESS)
    policy = commands.add_parser("retention", help="Update only the number of reviewed sessions to keep")
    policy.add_argument("--scope", help="Project directory. Omit for machine-wide settings.")
    policy.add_argument("--keep", required=True, help="Positive number of reviewed sessions, or all")
    config_parser = commands.add_parser("config")
    config_commands = config_parser.add_subparsers(dest="config_command", required=True)
    for name in ("read", "write"):
        command = config_commands.add_parser(name)
        command.add_argument("--scope")
        if name == "write":
            command.add_argument("--file", default="-")
    resolved = config_commands.add_parser("resolve")
    resolved.add_argument("--path", default=".")
    resolved.add_argument("--picker", action="store_true", help="Include this project's remembered interactive choices")
    setting_arguments(resolved)
    args = parser.parse_args(argv)
    try:
        if hasattr(args, "wait_seconds"):
            config.positive_number(args.wait_seconds, "wait_seconds")
            if args.wait_seconds > 60:
                raise Error("wait_seconds must be at most 60")
        if args.command == "targets":
            result = list_targets()
        elif args.command == "permissions":
            result = authorize_permission(args.kind)
        elif args.command in ("pick", "run"):
            try:
                result = runs.launch(args.path, overrides_from(args), args.wait_seconds)
            except (Error, OSError, ValueError) as error:
                runs.fallback_alert({"title": "Launch failed", "detail": str(error)[:200]})
                raise
            if args.wait:
                print(json.dumps(result), flush=True)
                result = runs.read(result["run_id"], wait=True)
        elif args.command == "start":
            result = start(args.path, overrides_from(args), args.wait_seconds)
        elif getattr(args, "session", "").startswith("run-"):
            if args.command in ("wait", "status"):
                result = runs.read(args.session, wait=args.command == "wait")
            elif args.command == "limits":
                raise Error("Change limits in setup. Live limit edits apply only to direct sessions.")
            else:
                result = runs.request(args.session, args.command)
                if args.command == "stop":
                    deadline = time.monotonic() + args.wait_seconds
                    while result["state"] not in runs.TERMINAL and time.monotonic() < deadline:
                        time.sleep(0.2)
                        result = runs.read(args.session)
                    result["stop_complete"] = result["state"] in runs.TERMINAL
        elif args.command in ("pause", "resume"):
            raise Error("Pause and resume require the run ID from the interactive recorder")
        elif args.command == "wait":
            path, manifest = session_path(args.session)
            while not (path / "native-final.json").exists() and owned_process(manifest):
                time.sleep(2)
            result = status(args.session)
            if result["final"] is None:
                raise Error(f"Capture exited without finalization. Inspect {path}")
        elif args.command == "status":
            result = status(args.session)
        elif args.command == "stop":
            result = stop(args.session, args.wait_seconds)
        elif args.command == "limits":
            patch = overrides_from(args)
            if not patch:
                raise Error("limits needs --max-seconds and/or --max-bytes; none disables that cap")
            result = update_control(args.session, patch)
        elif args.command == "retention":
            keep = None if args.keep.lower() == "all" else int(args.keep)
            scope = str(Path(args.scope).expanduser().resolve()) if args.scope else None
            with locked(config.home() / "config.lock"):
                doc = config.load()
                layer = doc["settings"] if not scope else next(
                    (item["settings"] for item in doc["scopes"] if str(config.scope_path(item["path"])) == scope), {})
                config.write_layer({**layer, "keep_sessions": keep}, scope)
            result = {"scope": scope, "keep_sessions": keep}
        elif args.config_command == "resolve":
            result = config.resolve(args.path, overrides_from(args), picker=args.picker)
        elif args.config_command == "read":
            result = config.load()
            if args.scope:
                scope = str(Path(args.scope).expanduser().resolve())
                result = next((entry for entry in result["scopes"] if str(config.scope_path(entry["path"])) == scope), {"path": scope, "settings": {}})
        else:
            settings = json.load(sys.stdin) if args.file == "-" else config.read_json(args.file)
            with locked(config.home() / "config.lock"):
                result = config.write_layer(settings, args.scope)
        print(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False))
        return 2 if result.get("stop_complete") is False or result.get("state") == "failed" else 0
    except (Error, OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
