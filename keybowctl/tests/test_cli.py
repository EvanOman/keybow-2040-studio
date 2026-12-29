"""End-to-end and dispatch unit tests for ``keybowctl``."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from keybowctl import cli  # noqa: E402

FIXTURES_DIR = REPO_ROOT / "diff_harness" / "fixtures"


class TestKeybowctlCLI(unittest.TestCase):
    def test_top_level_help_and_version(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli.main(["--help"])
        self.assertEqual(rc, 0)
        out = buf.getvalue()
        for sub in ("emu", "studio", "diff", "rp2040-probe", "firmware"):
            self.assertIn(sub, out)

        buf2 = io.StringIO()
        with redirect_stdout(buf2):
            rc2 = cli.main(["--version"])
        self.assertEqual(rc2, 0)
        self.assertIn("keybowctl", buf2.getvalue())

    def test_module_entrypoint_help(self) -> None:
        proc = subprocess.run(
            [sys.executable, "-m", "keybowctl", "--help"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertIn("keybowctl", proc.stdout)
        self.assertIn("diff", proc.stdout)

    def test_subcommand_dispatch_studio_and_diff_record(self) -> None:
        captured: list[list[str]] = []

        def fake_bridge(argv: list[str]) -> int:
            captured.append(argv)
            return 0

        rc = cli.dispatch_studio(["--emu", "--http-port", "4173"], bridge_main=fake_bridge)
        self.assertEqual(rc, 0)
        self.assertEqual(captured, [["--emu", "--http-port", "4173"]])

        captured.clear()
        rc2 = cli.dispatch_diff(
            ["record", "--target", "emu", "--out", "emu.trace.json"],
            record_main=fake_bridge,
        )
        self.assertEqual(rc2, 0)
        self.assertEqual(captured, [["--target", "emu", "--out", "emu.trace.json"]])

    def test_emu_and_rp2040_probe_dispatch(self) -> None:
        recorded_cmds: list[list[str]] = []

        def fake_run(cmd: list[str], **_kwargs: object) -> int:
            recorded_cmds.append(cmd)
            return 0

        with mock.patch("importlib.util.find_spec", return_value=object()):
            rc = cli.dispatch_emu(["run", "code.py", "--pty"], runner_fn=fake_run)
        self.assertEqual(rc, 0)
        self.assertEqual(recorded_cmds[0][-4:], ["emulator.keybow_emu", "run", "code.py", "--pty"])

        recorded_cmds.clear()
        with (
            mock.patch.object(Path, "is_file", return_value=True),
            mock.patch.object(Path, "exists", return_value=True),
            mock.patch("shutil.which", return_value="/usr/bin/node"),
        ):
            rc2 = cli.dispatch_rp2040_probe(["--steps", "1000"], runner_fn=fake_run)
        self.assertEqual(rc2, 0)
        self.assertEqual(recorded_cmds[0][0], "/usr/bin/node")
        self.assertTrue(recorded_cmds[0][1].endswith("emulator/rp2040-cpu/run-probe.mjs"))
        self.assertEqual(recorded_cmds[0][2:], ["--steps", "1000"])

        # Missing rp2040js dependency returns exit 2 with friendly install hint
        with (
            mock.patch.object(Path, "is_file", return_value=True),
            mock.patch.object(Path, "exists", return_value=False),
            mock.patch("shutil.which", return_value="/usr/bin/node"),
        ):
            rc_missing = cli.dispatch_rp2040_probe(["--steps", "1000"], runner_fn=fake_run)
        self.assertEqual(rc_missing, 2)

    def test_firmware_backup_dry_run(self) -> None:
        proc = subprocess.run(
            [sys.executable, "-m", "keybowctl", "firmware", "backup", "--dry-run", "--source", "/nonexistent-circuitpy"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertIn("[dry-run]", proc.stdout)

    def test_diff_compare_end_to_end_via_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_json = Path(tmp) / "report.json"
            out_md = Path(tmp) / "report.md"
            out_cal = Path(tmp) / "calibration.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "keybowctl",
                    "diff",
                    "compare",
                    str(FIXTURES_DIR / "sample_emu_baseline.trace.json"),
                    str(FIXTURES_DIR / "sample_real_synthetic_fixture.trace.json"),
                    "--out-json",
                    str(out_json),
                    "--out-md",
                    str(out_md),
                    "--out-calibration",
                    str(out_cal),
                ],
                cwd=str(REPO_ROOT),
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("PASS", proc.stdout)
            self.assertIn("Observed Optical Behavior", proc.stdout)
            report = json.loads(out_json.read_text(encoding="utf-8"))
            self.assertEqual(report["overallStatus"], "PASS")
            cal = json.loads(out_cal.read_text(encoding="utf-8"))
            self.assertIn("latency_ms", cal)
            self.assertTrue(out_md.is_file())


if __name__ == "__main__":
    unittest.main()
