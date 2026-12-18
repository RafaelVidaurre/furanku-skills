"""Private synthetic recordings only. No local user sessions or permissions."""
from pathlib import Path
import os
import json
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "skills/human-playtest/scripts"))
import configuration as config
import library
import review
import runs


class Retention(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        env = patch.dict(os.environ, HOME=temp.name, CODEX_HOME=temp.name, FURANKU_SKILLS_HOME=temp.name)
        env.start()
        self.addCleanup(env.stop)
        self.project = str(self.root)
        self.media = self.root / "media"

    def record(self, n, parts=1, project=None, direct=False):
        folder = self.media / f"run-{n:016x}"
        paths = []
        for i in range(parts):
            key = f"20261217T12{n:02}00-{i:012x}"
            part = (self.media if direct else folder) / key
            if direct:
                folder = part
            paths.append({"session_path": str(part), "session_id": key})
            config.write_json(config.home() / "session-index" / (key + ".json"),
                              {"session_id": key, "path": str(part)})
            config.write_json(part / "manifest.json", {**paths[-1], "project_path": project or self.project,
                              "created_at": f"2026-12-17T12:{n:02}:00+00:00", "process": {"pid": 42},
                              "settings": {"output_root": str(part.parent)}, "media": {"inputs": "inputs.jsonl"}})
            config.write_json(part / "native-final.json", {"state": "stopped", "ever_ready": True, "pid": 42})
            for file in ("screen.mov", "inputs.jsonl", "mic.m4a", "frames/000000.png", "rolling/000000.mov",
                         "review/transcription/transcript.jsonl", "review/stills/1-2-3/0.000000.png"):
                (part / file).parent.mkdir(exist_ok=True, parents=True)
                (part / file).write_bytes(b"fixture")
        if not direct:
            config.write_json(runs.directory(folder.name) / "run.json",
                              {"state": "stopped", "session_path": str(folder), "parts": paths})
        insight = folder / "insights/F01-visibility"
        (insight / "evidence").mkdir(parents=True)
        (insight / "evidence/ref.png").write_bytes(b"selected")
        (insight / "insight.md").write_text("# Visibility\n[View](evidence/ref.png)")
        (folder / "feedback.md").write_text("[F01 Visibility](insights/F01-visibility/insight.md)")
        return folder

    def test_retention_cli_preserves_unrelated_preferences(self):
        config.write_layer({"inputs": True, "audio": "none"}, self.project)
        with patch("builtins.print"):
            self.assertEqual(library.playtest.main(["retention", "--scope", self.project, "--keep", "all"]), 0)
            self.assertEqual(library.playtest.main(["retention", "--keep", "2"]), 0)
        settings = config.resolve(self.project)["settings"]
        self.assertIsNone(settings["keep_sessions"])
        self.assertTrue(settings["inputs"])
        self.assertEqual(settings["audio"], "none")
        self.assertEqual(config.load()["settings"]["keep_sessions"], 2)

    def test_only_old_reviewed_parts_expire(self):
        pending = self.record(1)
        first = self.record(2, 2)
        (first / "notes.txt").write_text("unrelated")
        library.finish(first)
        for n in (3, 4):
            self.assertEqual(library.finish(self.record(n))["cleanup"]["bytes"], 0)
        result = library.finish(self.record(5, direct=True))
        self.assertEqual(result["cleanup"]["sessions"], [first.name])
        self.assertEqual(result["cleanup"]["bytes"], 2 * 7 * len(b"fixture"))
        self.assertFalse(list(first.rglob("screen.mov")))
        self.assertTrue(list(pending.rglob("screen.mov")))
        self.assertEqual(library.check(first)["insights"], 1)
        self.assertTrue((first / "notes.txt").exists())
        self.assertEqual(len(list(first.rglob("native-final.json"))), 2)
        self.assertFalse(library.prune(self.project, True)["sessions"])

    def test_scope_retention_disable_preview_and_changed_file(self):
        for bad in (False, 0, -1, 2.5):
            with self.assertRaises(config.Error):
                config.validate_settings({"keep_sessions": bad})
        config.write_layer({"keep_sessions": None})
        other = self.root / "other"
        other.mkdir()
        foreign = self.record(1, project=str(other))
        library.finish(foreign)
        first, second, third = [self.record(i) for i in range(2, 5)]
        for folder in (third, first, second):
            self.assertFalse(library.finish(folder)["cleanup"]["sessions"])
        config.write_layer({"keep_sessions": 1}, self.root)
        preview = library.prune(self.project)
        self.assertEqual(set(preview["sessions"]), {first.name, second.name})
        target = next(second.rglob("screen.mov"))
        target.write_bytes(b"edited")
        done = library.prune(self.project, True)
        self.assertEqual(done["sessions"], [first.name])
        self.assertEqual(done["protected"][0]["session"], second.name)
        self.assertTrue(target.exists())
        self.assertTrue(list(foreign.rglob("screen.mov")))

    def test_failed_or_redirected_session_is_protected(self):
        first = self.record(1)
        final = next(first.rglob("native-final.json"))
        config.write_json(final, {"state": "failed", "pid": 42})
        with self.assertRaises(config.Error):
            library.finish(first)
        reviewed = self.record(2)
        library.finish(reviewed)
        moved = next(reviewed.rglob("frames"))
        outside = self.root / "outside"
        moved.rename(outside)
        moved.symlink_to(outside, target_is_directory=True)
        config.write_layer({"keep_sessions": 1})
        result = library.finish(self.record(3))
        self.assertEqual(result["cleanup"]["protected"][0]["session"], reviewed.name)
        self.assertTrue((outside / "000000.png").exists())
        self.assertTrue(list(first.rglob("screen.mov")))
        # No recursive removal of unknown directories.
        self.assertTrue(moved.is_symlink())

    def test_movable_insight_and_broken_link_rejected(self):
        folder = self.record(1)
        source = folder / "insights/F01-visibility"
        copied = self.root / "portable"
        shutil.copytree(source, copied)
        self.assertEqual((copied / "evidence/ref.png").read_bytes(), b"selected")
        for text in ("[bad](../screen.mov)", "[bad](evidence/gone.png)", "/Users/test/screen.mov",
                     "![preview](https://example.invalid/preview.png)", '<img src="https://example.invalid/preview.png">',
                     "![preview][image]\n[image]: https://example.invalid/preview.png"):
            (source / "insight.md").write_text(text)
            with self.assertRaises(config.Error):
                library.finish(folder)
        self.assertFalse(library.catalog(self.project).exists())

    def test_input_correlation_without_loading_movie(self):
        folder = self.record(1, direct=True)
        config.write_json(folder / "manifest.json", {"media": {"audio": "mic.m4a", "inputs": "inputs.jsonl"}})
        config.write_json(folder / "native-final.json", {"state":"stopped", "microphone_video_offset_seconds": -0.75})
        events = [{"type": "move", "media_seconds": 1.0}, {"type": "down", "media_seconds": 1.25},
                  {"type": "up", "media_seconds": 2.0}]
        (folder / "inputs.jsonl").write_text("".join(json.dumps(e) + "\n" for e in events))
        result = review.inputs(folder, 1.5, 2.0)
        self.assertEqual(result["moves_omitted"], 1)
        self.assertEqual(result["events"], [{**events[1], "correlation_seconds": 2.0}])
        self.assertEqual(len(review.inputs(folder, 1.5, 2.0, True)["events"]), 2)
