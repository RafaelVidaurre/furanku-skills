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


def directory(key):
    if not re.fullmatch("run-[0-9a-f]{16}", key):
        raise config.Error("Invalid run ID")
    return config.home() / "runs" / key


def launch(project, overrides, timeout):
    resolved = config.resolve(project, overrides)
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

    def publish(state, **fields):
        receipt.update(state=state, updated_at=recorder.now(), **fields)
        config.write_json(base / "run.json", receipt)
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
        choice = recorder.choose(job["settings"])
        if choice is None:
            return publish("cancelled")
        expected = choice.pop("expected")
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
                    controls.poll()
                    if not recorder.owned_process(current) and not final_path.exists():
                        raise config.Error("Capture exited without finalizing")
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
