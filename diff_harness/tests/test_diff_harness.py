"""Comprehensive unit tests for diff_harness schema, runner, comparator, and fixtures.

All tests run 100% offline using POSIX PTYs and an in-process CircuitPython shim
executing the REAL ``firmware/keybow-studio-bridge/code.py`` firmware logic.
No physical USB Keybow 2040 hardware is required for CI verification.
"""

from __future__ import annotations

import copy
import errno
import importlib.util
import json
import os
import pty
import select
import sys
import tempfile
import threading
import time
import types
import unittest
from collections import deque
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from bridge.keybow_bridge import _configure_raw_serial  # noqa: E402
from diff_harness import compare, runner, schema  # noqa: E402

FIXTURES_DIR = REPO_ROOT / "diff_harness" / "fixtures"
FW_CODE_PATH = REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py"


class _RealFirmwarePTYHarness:
    """Executes the real ``firmware/keybow-studio-bridge/code.py`` over a POSIX PTY."""

    def __init__(self) -> None:
        self.master_fd, self.slave_fd = pty.openpty()
        self.slave_path = os.ttyname(self.slave_fd)
        _configure_raw_serial(self.slave_fd, 115200)
        os.set_blocking(self.master_fd, False)

        self.display_leds: list[tuple[int, int, int]] = [(0, 0, 0)] * 16
        self._key_events: deque[types.SimpleNamespace] = deque()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._fw = self._load_real_firmware()
        self._thread = threading.Thread(target=self._loop, name="real-fw-pty", daemon=True)
        self._thread.start()

    def _load_real_firmware(self) -> Any:
        harness = self

        class _FakeSerial:
            def __init__(self) -> None:
                self.connected = True
                self._rx = bytearray()

            def _poll_fd(self) -> None:
                while True:
                    rlist, _, _ = select.select([harness.master_fd], [], [], 0.0)
                    if not rlist:
                        break
                    try:
                        chunk = os.read(harness.master_fd, 4096)
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            break
                        break
                    if not chunk:
                        break
                    self._rx.extend(chunk)

            @property
            def in_waiting(self) -> int:
                self._poll_fd()
                return len(self._rx)

            def read(self, n: int) -> bytes:
                self._poll_fd()
                data = bytes(self._rx[:n])
                del self._rx[:n]
                return data

            def write(self, data: bytes) -> int:
                view = memoryview(data)
                written = 0
                while written < len(data):
                    try:
                        n = os.write(harness.master_fd, view[written:])
                    except OSError as exc:
                        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                            time.sleep(0.001)
                            continue
                        raise
                    written += n
                return written

        class _FakeDisplay:
            def __init__(self, _i2c: Any) -> None:
                pass

            def pixelrgb(self, x: int, y: int, r: int, g: int, b: int) -> None:
                hw_idx = y * 4 + x
                harness.display_leds[hw_idx] = (int(r), int(g), int(b))

        class _FakeEvents:
            def get(self) -> Any:
                with harness._lock:
                    return harness._key_events.popleft() if harness._key_events else None

        class _FakeKeys:
            def __init__(self, *_args: Any, **_kwargs: Any) -> None:
                self.events = _FakeEvents()

        # Temporarily inject minimal CircuitPython modules to import real code.py
        board_mod = types.ModuleType("board")
        for i in range(16):
            setattr(board_mod, f"SW{i}", i)
        board_mod.SCL = 5  # type: ignore[attr-defined]
        board_mod.SDA = 4  # type: ignore[attr-defined]

        busio_mod = types.ModuleType("busio")
        busio_mod.I2C = lambda scl, sda, *, frequency: object()  # type: ignore[attr-defined]

        keypad_mod = types.ModuleType("keypad")
        keypad_mod.Keys = _FakeKeys  # type: ignore[attr-defined]

        supervisor_mod = types.ModuleType("supervisor")
        start_ns = time.monotonic_ns()
        supervisor_mod.ticks_ms = lambda: ((time.monotonic_ns() - start_ns) // 1_000_000) & ((1 << 29) - 1)  # type: ignore[attr-defined]

        usb_cdc_mod = types.ModuleType("usb_cdc")
        usb_cdc_mod.data = _FakeSerial()  # type: ignore[attr-defined]

        ada_pkg = types.ModuleType("adafruit_is31fl3731")
        ada_kb = types.ModuleType("adafruit_is31fl3731.keybow2040")
        ada_kb.Keybow2040 = _FakeDisplay  # type: ignore[attr-defined]

        injected = {
            "board": board_mod,
            "busio": busio_mod,
            "keypad": keypad_mod,
            "supervisor": supervisor_mod,
            "usb_cdc": usb_cdc_mod,
            "adafruit_is31fl3731": ada_pkg,
            "adafruit_is31fl3731.keybow2040": ada_kb,
        }
        saved = {k: sys.modules.get(k) for k in injected}
        try:
            sys.modules.update(injected)
            spec = importlib.util.spec_from_file_location("keybow_real_fw_under_test", FW_CODE_PATH)
            assert spec is not None and spec.loader is not None
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod.KeybowStudioFirmware()
        finally:
            for k, old in saved.items():
                if old is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = old

    def inject_key(self, hw_index: int, pressed: bool) -> None:
        with self._lock:
            self._key_events.append(types.SimpleNamespace(key_number=hw_index, pressed=pressed))

    def get_register_snapshot(self) -> dict[str, Any]:
        leds = list(self.display_leds)
        return {
            "ledsHw": [list(rgb) for rgb in leds],
            "decodedFrameHash": schema.fnv1a_32_hex(schema.rgb_list_to_scaled_bytes(leds, 100)),
            "is31Registers": {"i2cAddress": "0x74", "shutdown": 1, "activeLeds": 16},
        }

    def _loop(self) -> None:
        while not self._stop.is_set():
            self._fw.step()
            time.sleep(0.002)

    def close(self) -> None:
        self._stop.set()
        self._thread.join(timeout=1.5)
        for fd in (self.master_fd, self.slave_fd):
            try:
                os.close(fd)
            except OSError:
                pass


class TestDiffHarnessSchemaAndOpticalHonesty(unittest.TestCase):
    def test_sample_fixtures_validate_cleanly(self) -> None:
        base = schema.import_trace(FIXTURES_DIR / "sample_emu_baseline.trace.json")
        cand = schema.import_trace(FIXTURES_DIR / "sample_real_synthetic_fixture.trace.json")
        self.assertEqual(base["schemaVersion"], 1)
        self.assertEqual(cand["target"]["kind"], "synthetic_fixture")
        self.assertTrue(cand["target"]["isSimulated"])
        self.assertFalse(base["verificationLayers"]["observedOpticalBehavior"]["opticalVerified"])
        self.assertFalse(cand["verificationLayers"]["observedOpticalBehavior"]["opticalVerified"])

    def test_corrupt_trace_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.trace.json"
            bad.write_text("{not-json", encoding="utf-8")
            with self.assertRaises(schema.TraceValidationError):
                schema.import_trace(bad)

            wrong_ver = Path(tmp) / "wrong_ver.trace.json"
            wrong_ver.write_text(json.dumps({"schemaVersion": 99}), encoding="utf-8")
            with self.assertRaises(schema.TraceValidationError) as ctx:
                schema.import_trace(wrong_ver)
            self.assertTrue(any("schemaVersion" in e for e in ctx.exception.errors))

    def test_optical_honesty_violations_are_rejected(self) -> None:
        trace = schema.import_trace(FIXTURES_DIR / "sample_emu_baseline.trace.json")

        # Violation 1: claiming opticalVerified=true when status is unmeasured
        bad_opt = copy.deepcopy(trace)
        bad_opt["verificationLayers"]["observedOpticalBehavior"]["opticalVerified"] = True
        errors = schema.validate_trace(bad_opt)
        self.assertTrue(any("Optical honesty violation" in e for e in errors))

        # Violation 2: firmware diag reply claiming opticalVerified=true
        bad_diag = copy.deepcopy(trace)
        bad_diag["vectors"][1]["checkpoints"][0]["diag"]["opticalVerified"] = True
        errors2 = schema.validate_trace(bad_diag)
        self.assertTrue(any("Optical honesty violation" in e for e in errors2))

        # Violation 3: mcuStateReadback claiming optical verification
        bad_mcu = copy.deepcopy(trace)
        bad_mcu["verificationLayers"]["mcuStateReadback"]["claimsOpticalVerification"] = True
        errors3 = schema.validate_trace(bad_mcu)
        self.assertTrue(any("Optical honesty violation" in e for e in errors3))


class TestDiffHarnessRunnerAgainstRealFirmwarePTY(unittest.TestCase):
    def test_runner_executes_all_4_vectors_against_real_code_py(self) -> None:
        fw_pty = _RealFirmwarePTYHarness()
        try:
            backend = runner.InjectedPTYBackend(
                fw_pty.slave_path,
                target_kind="emu",
                is_simulated=True,
                label="real-code-py-pty",
                key_injector=fw_pty.inject_key,
                register_snapshot_fn=fw_pty.get_register_snapshot,
            )
            with tempfile.TemporaryDirectory() as tmp:
                out_trace = Path(tmp) / "recorded.trace.json"
                trace = runner.run_suite(backend, out_path=out_trace)
                self.assertTrue(out_trace.is_file())
                reloaded = schema.import_trace(out_trace)
                self.assertEqual(len(reloaded["vectors"]), 4)

                by_id = {v["id"]: v for v in reloaded["vectors"]}
                self.assertEqual(by_id["01_handshake_and_timing"]["status"], "pass")
                self.assertEqual(by_id["01_handshake_and_timing"]["missedPings"], 0)
                self.assertEqual(by_id["01_handshake_and_timing"]["rttStats"]["count"], 20)

                self.assertEqual(by_id["02_led_protocol_and_readback"]["status"], "pass")
                self.assertTrue(by_id["02_led_protocol_and_readback"]["diagSupported"])
                self.assertTrue(by_id["02_led_protocol_and_readback"]["emulatorDecodeVerified"])
                for cp in by_id["02_led_protocol_and_readback"]["checkpoints"]:
                    self.assertEqual(cp["status"], "pass", f"Checkpoint failed: {cp}")
                    self.assertFalse(cp["diag"]["opticalVerified"])

                self.assertEqual(by_id["03_orientation_and_keys"]["status"], "pass")
                self.assertTrue(by_id["03_orientation_and_keys"]["cornersOk"])
                self.assertTrue(by_id["03_orientation_and_keys"]["sweepOk"])
                self.assertEqual(by_id["03_orientation_and_keys"]["totalBounceAnomalies"], 0)

                self.assertEqual(by_id["04_resilience_and_reconnect"]["status"], "pass")
                self.assertTrue(by_id["04_resilience_and_reconnect"]["malformedRecovery"]["ok"])
                self.assertEqual(by_id["04_resilience_and_reconnect"]["burst"]["droppedFrames"], 0)
                self.assertTrue(by_id["04_resilience_and_reconnect"]["reconnect"]["ok"])

                layers = reloaded["verificationLayers"]
                self.assertEqual(layers["commandAck"]["status"], "verified")
                self.assertEqual(layers["mcuStateReadback"]["status"], "verified")
                self.assertEqual(layers["emulatorRegisterDecode"]["status"], "verified")
                self.assertEqual(layers["observedOpticalBehavior"]["status"], "unmeasured")
                self.assertFalse(layers["observedOpticalBehavior"]["opticalVerified"])

                # Verify recorded trace compares cleanly (PASS) against sample synthetic fixture
                synth = schema.import_trace(FIXTURES_DIR / "sample_real_synthetic_fixture.trace.json")
                report, cal = compare.compare_traces(reloaded, synth)
                self.assertEqual(report["overallStatus"], "PASS")
                self.assertGreaterEqual(cal["latency_ms"], 0.0)
                self.assertEqual(cal["debounce_s"], 0.015)
        finally:
            fw_pty.close()


class TestDiffHarnessComparatorAndCalibration(unittest.TestCase):
    def setUp(self) -> None:
        self.base = schema.import_trace(FIXTURES_DIR / "sample_emu_baseline.trace.json")
        self.cand = schema.import_trace(FIXTURES_DIR / "sample_real_synthetic_fixture.trace.json")

    def test_sample_fixtures_pass_and_generate_calibration_patch(self) -> None:
        report, cal = compare.compare_traces(self.base, self.cand)
        self.assertEqual(report["overallStatus"], "PASS")
        self.assertFalse(report["verificationLayersAudit"]["opticalParityVerified"])
        self.assertAlmostEqual(cal["latency_ms"], 2.49, places=2)
        self.assertAlmostEqual(cal["jitter_ms"], 1.07, places=2)
        self.assertEqual(cal["debounce_s"], 0.015)

        md = compare.render_markdown_report(report)
        self.assertIn("Observed Optical Behavior", md)
        self.assertIn("unmeasured", md)
        self.assertIn("synthetic CI fixture", md)

    def test_warn_status_when_latency_approaches_tolerance_or_keys_skipped(self) -> None:
        cand_warn = copy.deepcopy(self.cand)
        # Delta = 13.0ms vs 15.0ms limit (>= 75% warnRatio => WARN)
        cand_warn["vectors"][0]["rttStats"]["p50Ms"] = 14.32
        report, _ = compare.compare_traces(self.base, cand_warn)
        self.assertEqual(report["overallStatus"], "WARN")
        self.assertEqual(report["vectors"][0]["status"], "WARN")

        # Skipped non-interactive key sweep should also WARN (never silent PASS)
        cand_skip = copy.deepcopy(self.cand)
        cand_skip["vectors"][2]["status"] = "skipped_non_interactive"
        report2, _ = compare.compare_traces(self.base, cand_skip)
        self.assertEqual(report2["overallStatus"], "WARN")
        self.assertEqual(report2["vectors"][2]["status"], "WARN")

    def test_fail_statuses_for_hash_protocol_key_and_timing_regressions(self) -> None:
        # 1. Frame hash mismatch -> FAIL
        cand_hash = copy.deepcopy(self.cand)
        cand_hash["vectors"][1]["checkpoints"][2]["diag"]["frameHash"] = "deadbeef"
        rep_hash, _ = compare.compare_traces(self.base, cand_hash)
        self.assertEqual(rep_hash["overallStatus"], "FAIL")
        self.assertEqual(rep_hash["vectors"][1]["status"], "FAIL")

        # 2. RTT p50 exceeds tolerance -> FAIL
        cand_slow = copy.deepcopy(self.cand)
        cand_slow["vectors"][0]["rttStats"]["p50Ms"] = 45.0
        rep_slow, _ = compare.compare_traces(self.base, cand_slow)
        self.assertEqual(rep_slow["overallStatus"], "FAIL")
        self.assertEqual(rep_slow["vectors"][0]["status"], "FAIL")

        # 3. Key index mismatch -> FAIL
        cand_key = copy.deepcopy(self.cand)
        cand_key["vectors"][2]["sweepResults"][5]["observedHwIndex"] = 6
        rep_key, _ = compare.compare_traces(self.base, cand_key)
        self.assertEqual(rep_key["overallStatus"], "FAIL")
        self.assertEqual(rep_key["vectors"][2]["status"], "FAIL")

        # 4. Dropped burst frame -> FAIL
        cand_drop = copy.deepcopy(self.cand)
        cand_drop["vectors"][3]["burst"]["droppedFrames"] = 2
        rep_drop, _ = compare.compare_traces(self.base, cand_drop)
        self.assertEqual(rep_drop["overallStatus"], "FAIL")
        self.assertEqual(rep_drop["vectors"][3]["status"], "FAIL")

        # 5. Bounce anomalies bump suggested debounce_s to 0.020
        cand_bounce = copy.deepcopy(self.cand)
        cand_bounce["vectors"][2]["totalBounceAnomalies"] = 2
        rep_bounce, cal_bounce = compare.compare_traces(self.base, cand_bounce)
        self.assertEqual(rep_bounce["vectors"][2]["status"], "WARN")
        self.assertEqual(cal_bounce["debounce_s"], 0.020)

    def test_compare_cli_writes_json_md_and_calibration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_json = Path(tmp) / "diff_report.json"
            out_md = Path(tmp) / "diff_report.md"
            out_cal = Path(tmp) / "calibration_patch.json"
            rc = compare.main(
                [
                    str(FIXTURES_DIR / "sample_emu_baseline.trace.json"),
                    str(FIXTURES_DIR / "sample_real_synthetic_fixture.trace.json"),
                    "--out-json",
                    str(out_json),
                    "--out-md",
                    str(out_md),
                    "--out-calibration",
                    str(out_cal),
                ]
            )
            self.assertEqual(rc, 0)
            self.assertTrue(out_json.is_file())
            self.assertTrue(out_md.is_file())
            self.assertTrue(out_cal.is_file())
            rep_data = json.loads(out_json.read_text(encoding="utf-8"))
            cal_data = json.loads(out_cal.read_text(encoding="utf-8"))
            self.assertEqual(rep_data["overallStatus"], "PASS")
            self.assertIn("latency_ms", cal_data)


if __name__ == "__main__":
    unittest.main()
