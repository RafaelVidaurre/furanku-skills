"""A detached run owns selection, controls and each uninterrupted capture part."""
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

import configuration as config

TERMINAL = {"stopped", "failed", "cancelled"}


def interruption(run):
    """Keep local warnings short. Technical details stay in the receipt."""
    reason = run.get("stop_reason")
    if run["state"] not in {"failed", "stopped"}:
        return None
    if run["state"] == "stopped" and reason == "user_requested":
        if any("Video gap" in part.get("warnings", []) for part in run["parts"]):
            return {"title": "Saved with a video gap", "detail": "Check the affected clips"}
        if run.get("picker_warning"):
            return {"title": "Recording saved", "detail": "Could not save picker settings"}
        return None
    started = any(part.get("ready_at") for part in run["parts"])
    details = {
        "target_lost": "Source closed", "target_geometry_changed": "Display changed",
        "disk_reserve": "Low disk space", "duration_cap": "Time limit reached",
        "storage_cap": "Size limit reached", "controls_closed": "Controls closed",
        "control_error": "Controls unavailable", "rolling_error": "Rolling video failed",
        "audio_error": "Microphone recording failed", "frame_error": "Screenshot failed",
        "disk_error": "Disk check failed", "stream_error": "Capture stream ended",
        "recording_error": "Video recording failed", "recording_ended": "Video stream ended",
        "startup_error": "Check source and permissions", "readiness_timeout": "Capture timed out",
        "capture_exited": "Recorder exited unexpectedly", "user_requested": "Could not finish saving",
    }
    return {"title": "Recording stopped" if started else "Recording didn't start",
            "detail": details.get(reason, "Check the recording details" if started else "Check setup and try again")}


def fallback_alert(notice):
    """Independent of the Swift build, controller, chat connection and notification permissions."""
    if sys.platform != "darwin":
        return
    script = '''on run argv
        activate
        beep
        display alert (item 1 of argv) message (item 2 of argv) as critical buttons {"Dismiss"}
    end run'''
    try:
        subprocess.Popen(["/usr/bin/osascript", "-e", script, "Human Playtest — " + notice["title"], notice["detail"]],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)
    except OSError as error:
        print(f"Could not open the local alert: {error}", file=sys.stderr)


def directory(key):
    if not re.fullmatch("run-[0-9a-f]{16}", key):
        raise config.Error("Invalid run ID")
    return config.home() / "runs" / key


def launch(project, overrides, timeout):
    resolved = config.resolve(project, overrides, picker=True)
    key = "run-" + uuid.uuid4().hex[:16]
    base = directory(key)
    config.ensure_directory(base)
    config.write_json(base / "request.json", {**resolved, "timeout": timeout})
    with (base / "run.log").open("xb") as log:
        proc = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), key],
                                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                start_new_session=True)
    for _ in range(100):
        if (base / "run.json").exists():
            return read(key)
        if proc.poll() is not None:
            break
        time.sleep(0.05)
    raise config.Error(f"Run {key} has no receipt yet. Inspect {base / 'run.log'} before retrying.")


def read(key, wait=False):
    path = directory(key) / "run.json"
    while True:
        data = config.read_json(path)
        if data["state"] in TERMINAL:
            return data
        try:
            os.kill(data["pid"], 0)
        except ProcessLookupError:
            latest = config.read_json(path)
            if latest["state"] in TERMINAL:
                return latest
            raise config.Error(f"Run supervisor exited. Inspect {path} and its capture parts.")
        if not wait:
            ready = path.parent / "picker-ready.json"
            if data["state"] == "selecting" and ready.exists():
                data["picker_opened_at"] = config.read_json(ready)["opened_at"]
            return data
        time.sleep(1)


def request(key, action):
    run = read(key)
    if action == "stop" and run["state"] in TERMINAL:
        return run
    if run["state"] not in {"pause": {"recording"}, "resume": {"paused"},
                            "stop": {"recording", "paused", "starting", "pausing"}}[action]:
        raise config.Error(f"Cannot {action} while {run['state']}")
    config.write_json(directory(key) / (action + ".json"), {"part": len(run["parts"])})
    return {**run, "requested": action}


def supervise(key):
    import playtest as recorder
    base = directory(key)
    receipt = {"run_id": key, "pid": os.getpid(), "parts": [], "created_at": recorder.now(),
               "finished_bytes": 0, "finished_seconds": 0}
    controls = None

    def publish(state, **fields):
        receipt.update(state=state, updated_at=recorder.now(), **fields)
        alert = interruption(receipt)
        if alert:
            receipt["alert"] = alert
        config.write_json(base / "run.json", receipt)
        if alert and (controls is None or controls.poll() is not None or not (base / "controls-ready").exists()):
            fallback_alert(alert)
        return receipt

    def requested(action):
        path = base / (action + ".json")
        if not path.exists():
            return False
        return action == "stop" or config.read_json(path)["part"] == len(receipt["parts"])

    def opened(path):
        receipt["parts"].append({"session_path": str(path), "session_id": path.name})
        publish("starting")

    publish("selecting")
    try:
        job = config.read_json(base / "request.json")
        ready = base / "picker-ready.json"
        picker_settings = dict(job["settings"])
        if "picker_source" in job:
            picker_settings["picker_source"] = job["picker_source"]
        if "picker_warning" in job:
            picker_settings["picker_warning"] = True
        choice = recorder.choose(picker_settings, ready_file=ready)
        if ready.exists():
            receipt["picker_opened_at"] = config.read_json(ready)["opened_at"]
        if choice is None:
            return publish("cancelled")
        expected = choice.pop("expected")
        source = choice.pop("picker_source", None)
        settings = {**job["settings"], **choice}
        # A pause creates a new media part inside this same review folder.
        folder = Path(settings["output_root"]) / key
        folder.mkdir(mode=0o700)
        settings["output_root"] = str(folder)
        publish("starting", selected_at=recorder.now(), session_path=str(folder), inputs=settings["inputs"])
        controls = subprocess.Popen([str(recorder.native_binary()), "controls", str(base)])
        deadline = time.monotonic() + 10
        while not (base / "controls-ready").exists():
            if controls.poll() is not None or time.monotonic() > deadline:
                raise config.Error("Recording controls did not open")
            time.sleep(0.05)
        while True:
            if controls.poll() is not None:
                raise config.Error("Recording controls closed")
            if requested("stop"):
                return publish("stopped", stop_reason="user_requested")
            part_settings = dict(settings)
            for field, consumed, reason in (("max_seconds", "finished_seconds", "duration_cap"),
                                            ("max_bytes", "finished_bytes", "storage_cap")):
                if settings[field] is not None:
                    part_settings[field] -= receipt[consumed]
                    if part_settings[field] <= 0:
                        return publish("stopped", stop_reason=reason)
            current = recorder.start(job["project_path"], part_settings, job["timeout"], expected=expected,
                                     controller=controls.pid, opened=opened, stop_file=base / "stop.json")
            if current is None:
                return publish("stopped", stop_reason="user_requested")
            path = Path(current["session_path"])
            part = receipt["parts"][-1]
            part["ready_at"] = (current.get("final") or current["native"]).get("ready_at")
            if len(receipt["parts"]) == 1 and part["ready_at"]:
                try:
                    config.remember_picker(job, settings, source)
                except (OSError, ValueError, config.Error) as error:
                    receipt["picker_warning"] = str(error)
            if not current.get("final"):
                publish("recording")
            final_path = path / "native-final.json"
            last_check = time.monotonic()
            while not final_path.exists():
                if receipt["state"] == "recording" and (requested("stop") or requested("pause")):
                    pause = not requested("stop")
                    try:
                        recorder.update_control(path, {"stop_reason": "paused" if pause else "user_requested"})
                    except config.Error:
                        if not final_path.exists():
                            raise
                    publish("pausing" if pause else "saving")
                if time.monotonic() - last_check > 2:
                    # Reap a closed controller so the native liveness check can see it.
                    controls.poll()
                    if not recorder.owned_process(current) and not final_path.exists():
                        return publish("failed", stop_reason="capture_exited", error="Capture exited without finalizing")
                    last_check = time.monotonic()
                time.sleep(0.15)
            final = config.read_json(final_path)
            if final["pid"] != current["process"]["pid"]:
                raise config.Error("Capture process changed")
            part.update({k: final[k] for k in ("stopped_at", "stop_reason", "state", "elapsed_seconds")})
            if final.get("warnings"):
                part["warnings"] = final["warnings"]
            part["bytes"] = recorder.disk_bytes(path)
            receipt["finished_bytes"] += part["bytes"]
            receipt["finished_seconds"] += part["elapsed_seconds"]
            if final["state"] != "stopped" or final["stop_reason"] != "paused":
                return publish(final["state"], stop_reason=final["stop_reason"], errors=final["errors"])
            publish("paused")
            while not requested("resume") and not requested("stop"):
                if controls.poll() is not None:
                    raise config.Error("Recording controls closed during pause")
                time.sleep(0.15)
            if not requested("stop"):
                publish("starting")
    except Exception as error:
        return publish("failed", error=str(error))


if __name__ == "__main__":
    supervise(sys.argv[1])
