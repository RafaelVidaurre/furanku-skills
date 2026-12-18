"""Synthetic playtest evidence only. No device access or user recordings."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "skills/human-playtest/scripts"))
import clips
import configuration as config
import library
import review
import runs
import test_library


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "media tools required")
class Clips(unittest.TestCase):
    setUp = test_library.Retention.setUp
    record = test_library.Retention.record

    def make_media(self, part, video=True, audio=True, offset=0):
        manifest = config.read_json(part / "manifest.json")
        name = "screen.mov" if video else "mic.m4a"
        cmd = ["ffmpeg", "-nostdin", "-v", "error", "-y"]
        if video:
            cmd += ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=15:d=4"]
        if audio:
            cmd += ["-f", "lavfi", "-i", "sine=frequency=550:duration=4", "-c:a", "aac"]
        if video:
            cmd += ["-c:v", "libx264", "-bf", "0"]
        subprocess.run(cmd + [part / name], check=True, timeout=15)
        manifest["media"] = {"video" if video else "audio": name}
        config.write_json(part / "manifest.json", manifest)
        final = config.read_json(part / "native-final.json")
        config.write_json(part / "native-final.json", dict(final, microphone_video_offset_seconds=offset))

    def test_portable_clips_survive_retention_and_pauses(self):
        folder = self.record(1, parts=2)
        first, second = sorted(folder.glob("20*"))
        self.make_media(first)
        self.make_media(second, audio=False)
        plan = {"F01": [[1, 0.1, 1], [1, 0.9, 2.4], [2, 2.5, 3.2]]}
        with self.assertRaisesRegex(config.Error, "Missing playable"):
            library.finish(folder)
        mask = [[1, 0, 4, 0, 0, 30, 20]]
        result = clips.export(folder, plan, 0.2, 0.3, mask)
        self.assertEqual(result["clips"], 2)
        self.assertEqual(clips.export(folder, plan, 0.2, 0.3, mask), result)
        with self.assertRaisesRegex(ValueError, "Different clips"):
            clips.export(folder, plan, 0.2, 0.3)
        doc = next(folder.glob("insights/*/insight.md"))
        rows = config.read_json(doc.parent / "clips.json")["clips"]
        self.assertEqual(rows[0]["tracks"], ["audio", "video"])
        self.assertEqual(rows[0]["start"], 0)
        self.assertEqual(rows[1]["part"], 2)
        self.assertEqual(rows[1]["tracks"], ["video"])
        self.assertIn(rows[1]["file"], doc.read_text())
        self.assertIn(rows[0]["file"], (folder / "feedback.md").read_text())
        library.finish(folder)
        config.write_layer({"keep_sessions": 1})
        self.assertEqual(library.finish(self.record(2))["cleanup"]["sessions"], [folder.name])
        self.assertFalse((first / "screen.mov").exists())
        self.assertEqual(library.check(folder), result)
        moved = self.root / "portable"
        shutil.copytree(doc.parent, moved)
        self.assertAlmostEqual(clips.tracks(moved / rows[0]["file"])["audio"][1], 2.7, delta=0.05)
        (moved / rows[0]["file"]).write_bytes(b"edited")
        self.assertEqual(library.check(folder), result)

    def test_rolling_gap_keeps_microphone_and_separate_clock(self):
        part = self.record(1, direct=True)
        self.make_media(part, audio=False)
        self.make_media(part, video=False, offset=-0.5)
        for i in [0, 1]:
            shutil.copyfile(part / "screen.mov", part / f"rolling/{i:06}.mov")
        manifest = config.read_json(part / "manifest.json")
        manifest["media"]["rolling"] = "rolling.json"
        config.write_json(part / "manifest.json", manifest)
        config.write_json(part / "rolling.json", {"version": 1, "parts": [
            {"start": 0, "end": 1, "file": "rolling/000000.mov"},
            {"start": 2, "end": 3.5, "file": "rolling/000001.mov"}]})
        result = clips.export(part, {"F01": [[1, 0, 3.7]]}, 0, 0)
        self.assertEqual(result["clips"], 4)
        doc = next(part.glob("insights/*/insight.md"))
        rows = config.read_json(doc.parent / "clips.json")["clips"]
        self.assertEqual([r["start"] for r in rows], [0, 0.5, 1.5, 2.5])
        self.assertEqual([r["tracks"] for r in rows], [["audio"], ["audio", "video"]] * 2)
        self.assertIn("Listen", doc.read_text())
        self.assertAlmostEqual(clips.tracks(doc.parent / rows[2]["file"])["audio"][1], 1, delta=0.05)

    def test_audio_only_late_microphone_does_not_shift_speech_forward(self):
        folder = self.record(1, direct=True)
        self.make_media(folder, video=False, offset=0.5)
        clips.export(folder, {"F01": [[1, 0, 2]]}, 0, 0)
        clip = next(folder.glob("insights/*/evidence/*.m4a"))
        pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", clip, "-ar", "8000", "-ac", "1",
                                       "-f", "s16le", "-"])
        self.assertFalse(any(pcm[:6000]))
        self.assertTrue(any(pcm[9000:15000]))
        library.finish(folder)
        clip.write_bytes(b"changed")
        config.write_layer({"keep_sessions": 1})
        self.assertEqual(library.finish(self.record(2))["cleanup"]["protected"][0]["session"], folder.name)
        self.assertTrue((folder / "mic.m4a").exists())

    def test_invalid_export_never_publishes_or_retires_media(self):
        folder = self.record(1, direct=True)
        self.make_media(folder)
        before = library.check(folder)
        for rows in ([], [[0, 0, 2]], [[1, -2, 1]], [[1, 3, 5]], [[1, 0, float("nan")]]):
            with self.assertRaises(ValueError):
                clips.export(folder, {"F01": rows})
        with patch.object(clips.Source, "render", side_effect=RuntimeError("encoder stopped")):
            with self.assertRaises(RuntimeError):
                clips.export(folder, {"F01": [[1, 0, 2]]})
        self.assertEqual(library.check(folder), before)
        self.assertFalse(list(folder.glob(".clip-export-*")))
        self.assertFalse(library.catalog(self.project).joinpath(folder.name + ".json").exists())

    def test_partial_recording_allows_recovery_but_never_cleanup(self):
        part = self.record(1, direct=True)
        self.make_media(part)
        final = config.read_json(part / "native-final.json")
        config.write_json(part / "native-final.json", dict(final, state="failed", errors=["interrupted"]))
        self.assertEqual(clips.export(part, {"F01": [[1, 0, 2]]})["clips"], 1)
        with self.assertRaises(config.Error):
            library.finish(part)

    def test_legacy_photo_only_review_protected_until_upgrade(self):
        folder = self.record(1, direct=True)
        self.make_media(folder)
        project, created, parts = library.identify(folder)
        registry = library.catalog(project) / (folder.name + ".json")
        config.write_json(registry, {"project": project, "folder": str(folder), "created": created,
                                     "digest": library.check(folder)["digest"], "empty": False,
                                     "files": library.inventory(folder, parts)})
        config.write_layer({"keep_sessions": 1})
        cleanup = library.finish(self.record(2))["cleanup"]
        self.assertEqual(cleanup["protected"][0]["session"], folder.name)
        clips.export(folder, {"F01": [[1, 0.1, 2]]})
        self.assertTrue((folder / "screen.mov").exists())
        self.assertEqual(library.prune(project, True)["sessions"], [folder.name])
        self.assertEqual(library.check(folder)["clips"], 1)
