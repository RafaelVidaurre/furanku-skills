"""Rolling capture tests use synthetic files and never open a screen or mic."""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "skills/human-playtest/scripts"))
import configuration as config
import playtest
import review


class RollingWorkflow(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        env = patch.dict(os.environ, HOME=str(self.root), CODEX_HOME=str(self.root / "codex"),
                         FURANKU_SKILLS_HOME=str(self.root / "machine"))
        env.start()
        self.addCleanup(env.stop)

    def test_explicit_opt_in_and_mic_requirement(self):
        config.write_layer({"lookback_minutes": 3.5})
        self.assertEqual(config.resolve(self.root)["settings"]["mode"], "video")
        with patch.object(playtest, "native_binary") as build:
            with self.assertRaisesRegex(config.Error, "microphone"):
                playtest.start(self.root, {"mode": "rolling", "target": {"type": "window", "id": 1}, "audio": "none"})
            build.assert_not_called()
        for value in (0, -1, True, 1441, float("inf")):
            with self.assertRaises(config.Error):
                config.validate_settings({"lookback_minutes": value})

    def test_picker_saves_rolling_settings_only_after_start(self):
        choice = {"inputs": False, "screenshots": False, "max_seconds": None, "target": {"type": "window", "id": 11}, "expected": {"pid": 42}, "mode": "rolling",
                  "lookback_minutes": 5, "interval": 1, "audio": "microphone", "max_bytes": 10000000}
        with patch.object(playtest, "native_binary", return_value="fixture"), \
                patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, json.dumps(choice))):
            settings = playtest.choose(config.defaults())
            self.assertEqual((settings["mode"], settings["lookback_minutes"]), ("rolling", 5))
            job = config.resolve(self.root, picker=True)
            self.assertEqual(job["settings"]["mode"], "video")
            config.remember_picker(job, settings, None)
            reopened = config.resolve(self.root, picker=True)["settings"]
            self.assertEqual((reopened["mode"], reopened["lookback_minutes"]), ("rolling", 5))
            self.assertFalse(reopened["inputs"])

    def index(self):
        config.write_json(self.root / "manifest.json", {"media": {"audio": "mic.m4a", "rolling": "rolling.json"}})
        config.write_json(self.root / "native-final.json", {
            "state": "stopped", "microphone_video_offset_seconds": -0.5, "media_seconds": 18})
        (self.root / "rolling").mkdir()
        parts = [{"file": "rolling/a.mov", "start": 0, "end": 5},
                 {"file": "rolling/b.mov", "start": 10, "end": 15}]
        for part in parts:
            (self.root / part["file"]).write_bytes(b"fixture")
        (self.root / "mic.m4a").write_bytes(b"fixture")
        index = {"version": 1, "windows": [[1, 4], [11, 14]], "speech": [[3, 4], [12, 14]], "parts": parts}
        config.write_json(self.root / "rolling.json", index)
        return index

    def test_no_false_evidence_across_gaps_and_original_times_survive(self):
        self.index()
        index = review.rolling_index(self.root)
        self.assertEqual(index["video_gaps"], [[0, 0.5], [5.5, 10.5], [15.5, 18.5]])
        self.assertEqual(index["speech"][0], [3.5, 4.5])
        with patch.object(review, "movie_frames", return_value=[{"correlation_seconds": 1.25}]) as seek:
            self.assertFalse(review.select_frames(self.root, 5.5)["frames"])
            seek.assert_not_called()
            frame = review.select_frames(self.root, 11.75, count=1)["frames"][0]
            seek.assert_called_once_with(self.root, 1.25, 1, self.root / "rolling/b.mov")
            self.assertEqual(frame["correlation_seconds"], 11.75)
            self.assertEqual(frame["delta_seconds"], 0)
        self.assertEqual(review.seal(self.root, [], False)["files"], 4)

    def test_screenshots_fill_rolling_gaps(self):
        self.index()
        (self.root / "frames").mkdir()
        (self.root / "frames/frame.png").touch()
        (self.root / "frames/index.jsonl").write_text(json.dumps({"file": "frames/frame.png", "media_seconds": 6}))
        self.assertEqual(review.select_frames(self.root, 6.5)["frames"][0]["delta_seconds"], 0)
        self.assertFalse(review.select_frames(self.root, 6.5, source="video")["frames"])

    def test_unverified_video_has_audio_aligned_times_but_is_never_used_for_frames(self):
        index = self.index()
        index["unverified_parts"] = [{"file": "rolling/c.mov", "start": 5, "end": 10, "reason": "empty"}]
        config.write_json(self.root / "rolling.json", index)
        gap = review.rolling_index(self.root)["unverified_parts"][0]
        self.assertEqual((gap["start"], gap["end"]), (5.5, 10.5))
        self.assertFalse(review.select_frames(self.root, 7)["frames"])

    def test_invalid_index_cannot_double_count_or_escape(self):
        index = self.index()
        for change in ({"file": "rolling/a.mov"}, {"file": "../escape.mov"}, {"start": 4}):
            index["parts"][1] = {"file": "rolling/b.mov", "start": 10, "end": 15, **change}
            config.write_json(self.root / "rolling.json", index)
            with self.assertRaises(ValueError):
                review.rolling_index(self.root)

    @unittest.skipUnless(sys.platform == "darwin" and int(platform.mac_ver()[0].split(".")[0]) >= 15
                         and shutil.which("xcrun") and shutil.which("ffmpeg"), "native fixture requires macOS and ffmpeg")
    def test_native_intervals_and_silent_tail_expiry(self):
        binary = self.root / "fixture"
        source = Path(__file__).with_name("rolling_fixture.swift")
        subprocess.run(["xcrun", "swiftc", "-DROLLING_TEST", "-parse-as-library", "-target",
                        platform.machine() + "-apple-macos15.0", *playtest.SOURCES, source, "-o", binary],
                       check=True, timeout=120)
        silent = self.root / "silent.wav"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=35", silent],
                       check=True, timeout=20)
        result = subprocess.run([binary, silent, self.root], check=True, stdout=subprocess.PIPE, text=True, timeout=30)
        self.assertLess(int(result.stdout.split()[-1]), 7)
        data = config.read_json(self.root / "rolling.json")
        self.assertTrue(data["analysis_complete"])
        self.assertGreaterEqual(data["expired_parts"], 6)
        self.assertEqual(data["parts"], [])
        self.assertEqual(list((self.root / "rolling").iterdir()), [])
        self.assertGreater((self.root / "mic.m4a").stat().st_size, 0)

        with self.subTest("live size checks, one missing segment, and continued recording"):
            session = self.root / "long"
            session.mkdir()
            audio = session / "silent.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=80", audio],
                           check=True, timeout=20)
            result = subprocess.run([binary, audio, session, "--gap"], check=True, stdout=subprocess.PIPE,
                                    text=True, timeout=45)
            data = config.read_json(session / "rolling.json")
            self.assertTrue(data["analysis_complete"])
            self.assertIn("dropped_frames", data)
            self.assertEqual([(p["start"], p["end"]) for p in data["unverified_parts"]], [(60, 65)])
            files = {p["file"] for p in data["parts"]}
            self.assertIn("rolling/000011.mov", files)
            self.assertNotIn("rolling/000012.mov", files)
            self.assertIn("rolling/000015.mov", files)
            self.assertEqual(data["parts"][-1]["end"], 80)
            self.assertEqual(int(result.stdout.split()[1]), sum((session / f).stat().st_size for f in files))


if __name__ == "__main__":
    unittest.main()
