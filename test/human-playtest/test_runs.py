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
        config.write_json(self.base / "request.json", {**config.resolve(self.root), "timeout": 1})
        self.choice = {"target": {"type": "window", "id": 13}, "expected": {"pid": 42}, "audio": "none",
                       "max_bytes": 100000, "max_seconds": 10}

    def test_receipt_precedes_choice_and_cancel_is_terminal(self):
        def cancel(settings):
            result = runs.read(self.key)
            self.assertEqual(result["state"], "selecting")
            self.assertFalse(result["parts"])
        with patch.object(playtest, "choose", side_effect=cancel), patch.object(playtest, "start") as launch:
            runs.supervise(self.key)
            launch.assert_not_called()
        self.assertEqual(runs.read(self.key, wait=True)["state"], "cancelled")

    def test_pause_resume_reuses_target_and_remaining_budget(self):
        settings = []

        def start(project, options, timeout, *, expected, controller, opened, stop_file):
            self.assertEqual(expected, {"pid": 42})
            self.assertEqual(options["target"], self.choice["target"])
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
        self.assertNotIn("warnings", result["parts"][1])
        self.assertEqual(settings[1]["max_seconds"], 7)
        self.assertEqual(settings[1]["max_bytes"], 100000 - result["parts"][0]["bytes"])
        self.assertEqual(result["finished_seconds"], 6)
        self.assertTrue(all(Path(p["session_path"]).parent == Path(result["session_path"]) for p in result["parts"]))

    def test_failed_selection_does_not_hang_wait(self):
        with patch.object(playtest, "choose", side_effect=config.Error("unavailable")):
            runs.supervise(self.key)
        result = runs.read(self.key, wait=True)
        self.assertEqual(result["state"], "failed")
        self.assertEqual(result["error"], "unavailable")
