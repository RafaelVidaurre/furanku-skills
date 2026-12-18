"""Interactive run lifecycle with no devices, user settings or real windows."""
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "skills/human-playtest/scripts"))
import configuration as config
import playtest
import runs


class Interactive(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        env = patch.dict(os.environ, HOME=temp.name, CODEX_HOME=temp.name, FURANKU_SKILLS_HOME=temp.name)
        env.start()
        self.addCleanup(env.stop)
        self.key = "run-" + "0" * 16
        self.base = runs.directory(self.key)
        config.ensure_directory(config.defaults()["output_root"])
        config.write_json(self.base / "request.json", {**config.resolve(self.root, picker=True), "timeout": 1})
        self.choice = {"target": {"type": "window", "id": 13}, "expected": {"pid": 42}, "audio": "none",
                       "picker_source": {"kind": "window", "id": 13, "identity": "fixture"},
                       "inputs": False, "mode": "video", "screenshots": True, "interval": 0.5, "lookback_minutes": 5,
                       "max_bytes": 100000, "max_seconds": 10}

    def test_receipt_precedes_choice_and_cancel_is_terminal(self):
        def cancel(settings, *, ready_file):
            result = runs.read(self.key)
            self.assertEqual(result["state"], "selecting")
            self.assertFalse(result["parts"])
            self.assertNotIn("picker_opened_at", result)
            config.write_json(ready_file, {"opened_at": "visible"})
            self.assertEqual(runs.read(self.key)["picker_opened_at"], "visible")
        with patch.object(playtest, "choose", side_effect=cancel), patch.object(playtest, "start") as launch:
            runs.supervise(self.key)
            launch.assert_not_called()
        result = runs.read(self.key, wait=True)
        self.assertEqual(result["state"], "cancelled")
        self.assertEqual(result["picker_opened_at"], "visible")
        self.assertNotIn("alert", result)
        self.assertFalse(config.picker_path(self.root.resolve()).exists())

    def test_pause_resume_reuses_target_and_remaining_budget(self):
        settings = []

        def start(project, options, timeout, *, expected, controller, opened, stop_file):
            self.assertEqual(expected, {"pid": 42})
            self.assertEqual(options["target"], self.choice["target"])
            self.assertNotIn("picker_source", options)
            settings.append(options)
            path = Path(options["output_root"]) / str(len(settings))
            path.mkdir()
            opened(path)
            return {"session_path": str(path), "process": {"pid": 123}, "native": {"ready_at": "ready"}}

        def poll(_delay):
            receipt = runs.read(self.key)
            if receipt["state"] == "paused":
                runs.request(self.key, "resume")
            elif receipt["state"] == "recording":
                runs.request(self.key, "pause" if len(settings) == 1 else "stop")

        def stop(path, patch):
            config.write_json(path / "native-final.json", {
                "pid": 123, "stop_reason": patch["stop_reason"], "elapsed_seconds": 3,
                "stopped_at": "done", "state": "stopped", "errors": [],
                "warnings": ["Video gap"] if len(settings) == 1 else []})

        (self.base / "controls-ready").touch()
        with patch.object(playtest, "choose", return_value=self.choice.copy()), \
                patch.object(playtest, "native_binary", return_value="fixture"), \
                patch.object(runs.subprocess, "Popen") as controller, \
                patch.object(playtest, "start", side_effect=start), \
                patch.object(playtest, "update_control", side_effect=stop), \
                patch.object(runs.time, "sleep", side_effect=poll):
            controller.return_value.poll.return_value = None
            runs.supervise(self.key)
        result = runs.read(self.key, wait=True)
        self.assertEqual(result["state"], "stopped")
        self.assertEqual([p["stop_reason"] for p in result["parts"]], ["paused", "user_requested"])
        self.assertEqual(result["parts"][0]["warnings"], ["Video gap"])
        self.assertEqual(result["alert"]["title"], "Saved with a video gap")
        self.assertNotIn("warnings", result["parts"][1])
        self.assertEqual(settings[1]["max_seconds"], 7)
        self.assertEqual(settings[1]["max_bytes"], 100000 - result["parts"][0]["bytes"])
        self.assertEqual(result["finished_seconds"], 6)
        self.assertTrue(all(Path(p["session_path"]).parent == Path(result["session_path"]) for p in result["parts"]))

        # A second launch gets the original choices, even after a pause.
        next_job = config.resolve(self.root, picker=True)
        self.assertEqual(next_job["picker_source"], self.choice["picker_source"])
        for field in config.PICKER_FIELDS:
            self.assertEqual(next_job["settings"][field], self.choice[field], field)
        self.assertEqual(next_job["settings"]["output_root"], config.defaults()["output_root"])
        self.assertIsNone(next_job["settings"]["target"])
        self.assertEqual(config.resolve(self.root)["settings"], config.defaults())
        self.assertEqual(config.resolve(self.base, picker=True)["settings"], config.defaults())
        self.assertEqual(Path(next_job["picker_path"]).stat().st_mode & 0o777, 0o600)
        config.write_json(self.base / "request.json", {**next_job, "timeout": 1})
        with patch.object(playtest, "choose", return_value=None) as choose:
            runs.supervise(self.key)
        self.assertEqual(choose.call_args.args[0], {**next_job["settings"], "picker_source": next_job["picker_source"]})
        self.assertEqual(config.resolve(self.root, picker=True), next_job)

    def test_failed_selection_does_not_hang_wait(self):
        with patch.object(playtest, "choose", side_effect=config.Error("unavailable")), \
                patch.object(runs, "fallback_alert") as alert:
            runs.supervise(self.key)
        result = runs.read(self.key, wait=True)
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["error"], "unavailable")
        alert.assert_called_once_with(result["alert"])
        self.assertEqual(result["alert"]["title"], "Recording didn't start")
        self.assertFalse(config.picker_path(self.root.resolve()).exists())

    def test_only_interrupted_or_partial_runs_need_attention(self):
        run = {"parts": [{"ready_at": "ready"}], "stop_reason": "user_requested"}
        for state in ("recording", "paused", "stopped", "cancelled"):
            self.assertIsNone(runs.interruption(dict(run, state=state)))
        for reason in ("target_lost", "controls_closed", "disk_reserve", "duration_cap", "storage_cap"):
            result = runs.interruption(dict(run, state="stopped", stop_reason=reason))
            self.assertEqual(result["title"], "Recording stopped")
        self.assertEqual(runs.interruption(dict(run, state="failed", stop_reason="rolling_error"))["detail"],
                         "Rolling video failed")
        self.assertIn("saving", runs.interruption(dict(run, state="failed"))["detail"])

    def test_alert_is_detached_and_error_text_is_only_data(self):
        detail = 'failed " & do shell script "example'
        with patch.object(runs.sys, "platform", "darwin"), patch.object(runs.subprocess, "Popen") as launch:
            runs.fallback_alert({"title": "Launch failed", "detail": detail})
        command = launch.call_args.args[0]
        self.assertEqual(command[-1], detail)
        self.assertNotIn(detail, command[2])
        self.assertTrue(launch.call_args.kwargs["start_new_session"])

    def test_interrupted_capture_warns_once_even_without_the_controller(self):
        def ended(project, settings, timeout, *, opened, **options):
            part = Path(settings["output_root"]) / "part"
            part.mkdir()
            opened(part)
            final = {"pid": 42, "state": "failed", "ready_at": "ready", "errors": ["video failed"],
                     "stop_reason": "rolling_error", "stopped_at": "done", "elapsed_seconds": 60}
            config.write_json(part / "native-final.json", final)
            return {"session_path": str(part), "process": {"pid": 42}, "final": final}

        (self.base / "controls-ready").touch()
        with patch.object(playtest, "choose", return_value=self.choice.copy()), \
                patch.object(playtest, "native_binary", return_value="fixture"), \
                patch.object(runs.subprocess, "Popen") as controller, \
                patch.object(playtest, "start", side_effect=ended), \
                patch.object(runs, "fallback_alert") as alert:
            controller.return_value.poll.side_effect = [None, 1]
            runs.supervise(self.key)
            result = runs.read(self.key, wait=True)
            self.assertEqual(result["state"], "failed")
            self.assertEqual(result["finished_seconds"], 60)
            self.assertEqual(result["alert"]["detail"], "Rolling video failed")
            self.assertEqual(runs.read(self.key), result)
            alert.assert_called_once_with(result["alert"])
