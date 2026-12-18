"""Public capture and review contracts. Only fixture files, no screen or microphone."""
import json
import os
import platform
from pathlib import Path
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


class Workflow(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        env = patch.dict(os.environ, HOME=str(self.root), CODEX_HOME=str(self.root / "codex"),
                         FURANKU_SKILLS_HOME=str(self.root / "machine"))
        env.start()
        self.addCleanup(env.stop)

    @unittest.skipUnless(sys.platform == "darwin" and int(platform.mac_ver()[0].split(".")[0]) >= 15
                         and shutil.which("xcrun"), "native macOS 15+ build")
    def test_native_picker_and_recorder_build_together_without_capture(self):
        binary = playtest.native_binary()
        self.assertTrue(binary.is_relative_to(self.root))
        self.assertTrue(os.access(binary, os.X_OK))

    def test_video_default_and_explicit_interval(self):
        self.assertEqual(config.resolve(self.root)["settings"]["mode"], "video")
        with patch("builtins.print"), patch.object(playtest, "start", return_value={}) as start:
            playtest.main(["start", "--region", "7", "0", "12", "80", "90", "--interval", "0.5"])
            self.assertEqual(start.call_args.args[1], {
                "target": {"type": "display", "id": 7, "rect": [0, 12, 80, 90]},
                "mode": "screenshots", "interval": 0.5})
            for mode in ("video", "rolling"):
                self.assertEqual(playtest.main(["start", "--mode", mode, "--interval", "1"]), 0)
                self.assertEqual(start.call_args.args[1], {"mode": mode, "interval": 1, "screenshots": True})
            self.assertEqual(playtest.main(["start", "--mode", "screenshots", "--no-screenshots"]), 1)
            self.assertIsNone(config.defaults()["max_bytes"])
            self.assertIsNone(config.defaults()["max_seconds"])

    def test_cancel_does_not_create_a_session(self):
        result = subprocess.CompletedProcess([], 0, '{"cancelled":true}')
        with patch.object(playtest, "native_binary", return_value="fixture"), \
                patch.object(subprocess, "run", return_value=result), patch.object(playtest, "start") as launch:
            self.assertIsNone(playtest.choose(config.defaults()))
            launch.assert_not_called()
        self.assertFalse((config.home() / "session-index").exists())

    def test_choice_rechecked_before_launch(self):
        choice = {"inputs": False, "screenshots": False, "max_seconds": None, "target": {"type": "window", "id": 3}, "mode": "video", "audio": "none",
                  "max_bytes": 1000, "interval": 1, "lookback_minutes": 2, "expected": {"pid": 42}}
        with patch.object(playtest, "native_binary", return_value="fixture"), \
                patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, json.dumps(choice))), \
                patch.object(playtest, "list_targets", return_value={"windows": [{"id": 3, "pid": 44}]}), \
                patch.object(subprocess, "Popen") as launch:
            with self.assertRaisesRegex(config.Error, "source changed"):
                result = playtest.choose(config.defaults())
                playtest.start(self.root, result, expected=result.pop("expected"))
            launch.assert_not_called()

    def test_rectangles_never_fall_back_to_display(self):
        source = {"type": "display", "id": 2}
        available = {"displays": [{"id": 2, "width": 100, "height": 50}]}
        rect = [20, 10, 80, 40]
        self.assertEqual(playtest.exact_target(dict(source, rect=rect), available)["rect"], rect)
        with self.assertRaisesRegex(config.Error, "beyond"):
            playtest.exact_target(dict(source, rect=[21, 10, 80, 40]), available)
        for bad in ([0, 0, 1, 2], [-1, 2, 20, 20], [True, 0, 10, 10], [], None):
            with self.assertRaises(config.Error):
                config.validate_settings({"target": dict(source, rect=bad)})
        with self.assertRaises(config.Error):
            config.validate_settings({"target": dict(source, type="window", rect=rect)})
        with self.assertRaises(config.Error):
            config.validate_settings({"mode": "both"})

    def screenshots(self, offset=None):
        directory = self.root / "frames"
        directory.mkdir(exist_ok=True)
        (directory / "first.png").write_bytes(b"fixture")
        (directory / "index.jsonl").write_text("\n".join(json.dumps({
            "file": "frames/first.png", "media_seconds": i, "source_media_seconds": 0,
            "repeated_source": i > 0}) for i in range(3)))
        media = {"frames": "frames/index.jsonl"}
        if offset is not None:
            media["audio"] = "mic.m4a"
        config.write_json(self.root / "manifest.json", {"media": media})
        config.write_json(self.root / "native-final.json", {
            "state": "stopped", "microphone_video_offset_seconds": offset, "media_seconds": 3})

    def test_still_only_deduplicates_but_accounts_for_sampling(self):
        self.screenshots()
        report = review.inspect_session(self.root)
        self.assertEqual((report["unique_images"], report["screenshots"]), (1, 3))
        self.assertEqual(report["audio_stream_presence"], "absent")
        frames = review.select_frames(self.root, 2, radius=0.1)["frames"]
        self.assertEqual(len(frames), 1)
        self.assertFalse(frames[0]["within_requested_radius"])
        self.assertEqual(review.seal(self.root, [], False)["files"], 2)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "media tools required")
    def test_separate_microphone_preserves_both_offset_directions(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "aac",
                        str(self.root / "mic.m4a")], check=True)
        self.screenshots(0.5)
        result = review.inspect_session(self.root)
        self.assertIsNone(result["video"])
        coverage = result["audio_streams"][0]["coverage"]
        self.assertAlmostEqual(coverage["leading_uncovered_seconds"], 0.5, places=2)
        self.assertGreater(coverage["trailing_uncovered_seconds"], 1.4)
        self.screenshots(-0.75)
        self.assertEqual(review.inspect_session(self.root)["first_screen_seconds"], 0.75)
        self.assertEqual(review.select_frames(self.root, 0.75)["frames"][0]["delta_seconds"], 0)
        self.screenshots(1e6)
        with self.assertRaisesRegex(ValueError, "offset"):
            review.inspect_session(self.root)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "media tools required")
    def test_video_decodes_only_requested_frames_and_reuses_them(self):
        movie = self.root / "screen.mov"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=4:d=2",
                        "-c:v", "mpeg4", "-bf", "2", str(movie)], check=True)
        before = review.sha256(movie)
        frame = review.select_frames(self.root, 1.51, count=1)["frames"][0]
        self.assertAlmostEqual(frame["correlation_seconds"], 1.5)
        image = Path(frame["resolved_path"])
        self.assertTrue(image.read_bytes().startswith(b"\x89PNG"))
        original = image.stat().st_mtime_ns
        with patch.object(review, "run_tool", side_effect=AssertionError("unexpected full rescan")):
            review.select_frames(self.root, 1.49, count=1)
        self.assertEqual(image.stat().st_mtime_ns, original)
        self.assertEqual(len(list(image.parent.glob("*.png"))), 1)
        self.assertEqual(review.sha256(movie), before)
        with patch.object(shutil, "disk_usage", return_value=shutil._ntuple_diskusage(500, 300, 200)):
            with self.assertRaisesRegex(ValueError, "disk"):
                review.select_frames(self.root, 0, count=1)

    def test_combined_source_selection(self):
        self.screenshots()
        config.write_json(self.root / "manifest.json", {"media": {"video": "screen.mov", "frames": "frames/index.jsonl"}})
        (self.root / "screen.mov").touch()
        with patch.object(review, "inspect_media", return_value={"video": True}) as inspect:
            report = review.inspect_session(self.root)
            inspect.assert_called_once_with(self.root / "screen.mov")
            self.assertEqual(report["screenshots"], 3)
            (self.root / "frames/first.png").unlink()
            self.assertIn("screenshot_error", review.inspect_session(self.root))
        self.screenshots()
        config.write_json(self.root / "manifest.json", {"media": {"video": "screen.mov", "frames": "frames/index.jsonl"}})
        with patch.object(review, "movie_frames", return_value=[{"correlation_seconds": 1.0}]) as seek:
            self.assertEqual(review.select_frames(self.root, 1)["frames"][0]["delta_seconds"], 0)
            self.assertEqual(review.select_frames(self.root, 1, source="screenshots")["frames"][0]["file"], "frames/first.png")
            seek.assert_called_once()

    def test_audit_catches_lost_corrections_and_missing_evidence(self):
        output = "review/transcription"
        config.write_json(self.root / output / "status.json", {"state": "complete", "segments": 3})
        (self.root / output / "transcript.jsonl").write_text("\n".join(json.dumps({
            "media_start": i, "media_end": i+1, "text": text}) for i, text in
            enumerate(["It's too small", "Actually it's the contrast", "um"])))
        self.assertIn("S2 1.00–2.00  Actually", review.timeline(self.root, output))
        report = self.root / "feedback.md"
        report.write_text("F01 Visibility. Size withdrawn.")
        mapping = self.root / "coverage.txt"
        mapping.write_text("S1 F01\nS3 skip filler")
        with self.assertRaisesRegex(ValueError, "S2"):
            review.audit(self.root, output, report, mapping)
        mapping.write_text("S1-S2 F01\nS3 skip filler")
        result = review.audit(self.root, output, report, mapping)
        self.assertEqual((result["linked"], result["excluded"]), (2, 1))
        report.write_text("F01 [button](evidence/button.png)")
        with self.assertRaisesRegex(ValueError, "Missing evidence"):
            review.audit(self.root, output, report, mapping)
        report.write_text("F02")
        with self.assertRaisesRegex(ValueError, "Unknown feedback"):
            review.audit(self.root, output, report, mapping)


if __name__ == "__main__":
    unittest.main()
