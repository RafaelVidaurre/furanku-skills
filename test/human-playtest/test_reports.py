"""Portable report tests with private fixtures and no desktop side effects."""
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import unittest
from unittest.mock import patch
import zipfile

import test_library
import library
import reports


class Reports(unittest.TestCase):
    setUp = test_library.Retention.setUp
    record = test_library.Retention.record

    def cli(self, *args):
        with patch.object(sys, "argv", ["reports.py", *map(str, args)]), patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(reports.main(), 0)
            return json.loads(out.getvalue())

    def test_existing_report_and_movable_bundle(self):
        root = self.record(1)
        doc = next(root.rglob("insight.md"))
        (doc.parent / "notes.txt").write_text("private")
        doc.write_text("# F01 · Über\n\nSee [this](evidence/ref.png) again.\n\n</script> & text")
        index = root / "feedback.md"
        index.write_text("# Field test\n\nSummary.\n\n## Controls\n- " + index.read_text())
        result = self.cli("build", root, "--zip")
        self.assertEqual((result["findings"], result["images"], result["clips"]), (1, 1, 0))
        page = Path(result["viewer"]).read_text()
        self.assertNotIn("</script> & text", page)
        self.assertNotIn(str(root), page)
        self.assertNotIn("__REPORT_DATA__", page)
        with zipfile.ZipFile(result["bundle"]) as archive:
            self.assertEqual(set(archive.namelist()), {"feedback.md", "report.html",
                "insights/F01-visibility/insight.md", "insights/F01-visibility/evidence/ref.png"})
            archive.extractall(self.root / "unpacked")
        copied = self.root / "unpacked"
        self.assertEqual(self.cli("read", copied), self.cli("read", root))
        preview = self.cli("read", copied, "--summary")
        self.assertEqual(preview["summary"], "Summary.")
        self.assertNotIn("media", preview["findings"][0])
        item = self.cli("read", copied, "--finding", "F01")
        self.assertEqual((item["title"], item["topic"]), ("Über", "Controls"))
        self.assertIn("See this again.", item["body"])
        self.assertEqual((copied / item["media"][0]["path"]).read_bytes(), b"selected")
        self.assertFalse(reports.catalog(None))
        with self.assertRaises(library.Error):
            reports.clean(copied)

    def test_finish_opens_once_and_catalog_respects_project(self):
        first = self.record(1)
        with patch.object(sys, "platform", "darwin"), patch.object(subprocess, "run") as run:
            run.return_value.returncode = 0
            result = library.finish(first, launch=True)
            run.assert_called_once_with(["/usr/bin/open", (first / "report.html").as_uri()])
            self.assertTrue(result["open_requested"])
            other = self.root / "elsewhere"
            other.mkdir()
            library.finish(self.record(2, project=str(other)))
            run.assert_called_once()
        self.assertEqual(self.cli("list", "--path", self.project)[0]["root"], str(first))
        self.assertEqual([r["project"] for r in self.cli("list", "--all")], [str(other), self.project])

    def test_cleanup_moves_only_verified_report_and_rolls_back_failure(self):
        root = self.record(1)
        library.finish(root)
        self.cli("build", root, "--zip")
        notes = next(root.rglob("insight.md")).parent / "notes.txt"
        notes.write_text("keep")
        backup = root / "backup.zip"
        backup.write_bytes(b"keep")
        raw = next(root.rglob("screen.mov"))
        preview = self.cli("clean", root)
        self.assertFalse(preview["applied"])
        self.assertTrue((root / "report.zip").is_file())
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "trash")):
            with self.assertRaises(subprocess.CalledProcessError):
                reports.clean(root, True)
        self.assertEqual(self.cli("clean", root), preview)
        self.assertFalse(list(root.glob("Playtest-*")))

        def fake_trash(cmd, check):
            self.assertEqual(cmd[:2], ["/usr/bin/trash", "-s"])
            self.assertTrue(check)
            Path(cmd[-1]).rename(self.root / "trash")

        with patch.object(subprocess, "run", side_effect=fake_trash):
            result = self.cli("clean", root, "--apply")
        self.assertTrue(result["applied"])
        self.assertEqual(result["files"], preview["files"])
        self.assertEqual(reports.read(self.root / "trash")["counts"]["findings"], 1)
        self.assertTrue(all(f.exists() for f in (raw, notes, backup)))
        self.assertFalse(reports.catalog(None))
        self.assertFalse(library.prune(self.project)["protected"])

    def test_cleanup_rejects_modified_and_foreign_files(self):
        root = self.record(1)
        library.finish(root)
        viewer = root / "report.html"
        viewer.write_text("custom")
        with self.assertRaises(library.Error):
            reports.clean(root, True)
        with self.assertRaises(library.Error):
            reports.build(root, reports.read(root))
        self.assertEqual(viewer.read_text(), "custom")
        viewer.unlink()
        (root / "feedback.md").write_text("# Changed\n" + (root / "feedback.md").read_text())
        with self.assertRaisesRegex(library.Error, "differs"):
            reports.clean(root, True)

    def test_no_findings(self):
        root = self.record(1)
        shutil.rmtree(root / "insights")
        (root / "feedback.md").write_text("# Review\nNo findings.")
        self.assertEqual(library.finish(root, empty=True)["findings"], 0)
        self.assertEqual(reports.read(root)["summary"], "No findings.")
