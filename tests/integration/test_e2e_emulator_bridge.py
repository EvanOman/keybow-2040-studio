"""End-to-end integration tests across the real Python emulator, unchanged firmware,
local HTTP/WebSocket bridge, unified CLI (`keybowctl`), differential harness, and
synthetic optical HIL bench.

All tests in this module are 100% hardware-free and camera-free so they run reliably
in CI on both Linux and macOS. Physical USB-C hardware and live webcam optical runs
are tested separately on a local workbench (see docs/DIFFERENTIAL_TESTING.md and
docs/OPTICAL_HIL.md).
"""

from __future__ import annotations

import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from bridge import keybow_bridge  # noqa: E402


class _MinimalWSClient:
    """RFC 6455 stdlib client that reads HTTP upgrade headers byte-by-byte."""

    def __init__(self, host: str, port: int, path: str = "/ws/device") -> None:
        self.sock = socket.create_connection((host, port), timeout=5.0)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        ).encode("ascii")
        self.sock.sendall(req)

        resp = b""
        while not resp.endswith(b"\r\n\r\n"):
            chunk = self.sock.recv(1)
            if not chunk:
                raise RuntimeError("WebSocket handshake closed prematurely")
            resp += chunk
        header = resp[:-4].decode("ascii")
        if "101 Switching Protocols" not in header:
            raise RuntimeError(f"Expected 101 Switching Protocols, got: {header}")
        if keybow_bridge.compute_ws_accept(key) not in header:
            raise RuntimeError("Invalid Sec-WebSocket-Accept header")

    def send_json(self, obj: dict[str, Any]) -> None:
        payload = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        mask = os.urandom(4)
        length = len(payload)
        if length < 126:
            hdr = struct.pack("!BB", 0x81, 0x80 | length)
        elif length < 65536:
            hdr = struct.pack("!BBH", 0x81, 0x80 | 126, length)
        else:
            hdr = struct.pack("!BBQ", 0x81, 0x80 | 127, length)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.sock.sendall(hdr + mask + masked)

    def send_raw_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        mask = os.urandom(4)
        hdr = struct.pack("!BB", 0x81, 0x80 | len(payload))
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        self.sock.sendall(hdr + mask + masked)

    def wait_for(self, predicate, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        seen: list[dict[str, Any]] = []
        while time.monotonic() < deadline:
            self.sock.settimeout(max(0.05, deadline - time.monotonic()))
            try:
                frame = keybow_bridge.read_ws_frame(self.sock)
            except (TimeoutError, socket.timeout):
                break
            if frame is None:
                break
            _, _, payload = frame
            msg = json.loads(payload.decode("utf-8"))
            seen.append(msg)
            if predicate(msg):
                return msg
        raise AssertionError(f"Timed out waiting for WS message; received: {seen}")

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


def _run_cli(args: list[str], timeout: float = 60.0) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(REPO_ROOT)
    return subprocess.run(
        [sys.executable, "-m", "keybowctl", *args],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )


class TestFullStackEmulatorIntegration(unittest.TestCase):
    def test_real_unchanged_firmware_over_live_bridge_and_websocket(self) -> None:
        """Boot real boot.py + code.py inside keybow_emu on a POSIX PTY, attach
        KeybowBridgeServer, and verify HTTP + WebSocket NDJSON protocol end-to-end."""
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist"
            (dist / "assets").mkdir(parents=True)
            (dist / "index.html").write_text("<!doctype html><title>E2E</title>", encoding="utf-8")
            (dist / "assets" / "app-test.js").write_text("console.log('ok');", encoding="utf-8")

            emu_mgr = keybow_bridge.EmulatorSubprocessManager(
                script_path=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py",
                boot_path=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "boot.py",
                ready_timeout=10.0,
            )
            server = keybow_bridge.KeybowBridgeServer(
                ("127.0.0.1", 0),
                dist_dir=dist,
                handshake_timeout=1.5,
                backoff_initial=0.1,
                backoff_max=0.3,
                emulator_mgr=emu_mgr,
            )
            server.start_bridge()
            http_port = server.server_address[1]
            thread = threading.Thread(
                target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
            )
            thread.start()
            ws: _MinimalWSClient | None = None
            try:
                # Wait for real firmware handshake over PTY
                deadline = time.monotonic() + 8.0
                status: dict[str, Any] = {}
                while time.monotonic() < deadline:
                    with urllib.request.urlopen(
                        f"http://127.0.0.1:{http_port}/api/status", timeout=2.0
                    ) as resp:
                        status = json.loads(resp.read().decode("utf-8"))
                        if status.get("connected"):
                            break
                    time.sleep(0.1)

                self.assertTrue(status.get("connected"), f"Bridge never connected: {status}")
                self.assertTrue(status.get("isSimulated"))
                self.assertEqual(status.get("mode"), "circuitpython-emulator")
                self.assertIn("diag", status["device"]["caps"])

                # Verify HTTP static caching + favicon 204
                with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/", timeout=2.0) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("no-cache", resp.headers.get("Cache-Control", ""))
                with urllib.request.urlopen(
                    f"http://127.0.0.1:{http_port}/assets/app-test.js", timeout=2.0
                ) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("immutable", resp.headers.get("Cache-Control", ""))
                with urllib.request.urlopen(
                    f"http://127.0.0.1:{http_port}/favicon.ico", timeout=2.0
                ) as resp:
                    self.assertEqual(resp.status, 204)

                # Real WebSocket round-trip through live keybow_bridge -> PTY -> code.py -> IS31FL3731
                ws = _MinimalWSClient("127.0.0.1", http_port)
                hello = ws.wait_for(lambda m: m.get("t") == "hello", timeout=5.0)
                self.assertEqual(hello["board"], "keybow2040")
                self.assertEqual(hello["keys"], 16)

                ws.send_json({"t": "ping", "id": 99})
                pong = ws.wait_for(lambda m: m.get("t") == "pong" and m.get("id") == 99, timeout=5.0)
                self.assertGreaterEqual(pong["ms"], 0)

                # Drive a deterministic 16-key frame + brightness change and verify diag readback
                hex_frame = "102030" * 16
                ws.send_json({"t": "frame", "hex": hex_frame})
                ws.send_json({"t": "bright", "v": 50})
                ws.send_json({"t": "diag"})
                diag = ws.wait_for(lambda m: m.get("t") == "diag", timeout=5.0)
                self.assertEqual(diag["bright"], 50)
                self.assertFalse(diag["opticalVerified"])
                self.assertEqual(len(diag["frameHash"]), 8)

                # Corrupt JSON resilience: firmware emits err and remains responsive
                ws.send_raw_text("{not valid json")
                err_msg = ws.wait_for(lambda m: m.get("t") == "err", timeout=5.0)
                self.assertIn("msg", err_msg)

                ws.send_json({"t": "ping", "id": 100})
                ws.wait_for(lambda m: m.get("t") == "pong" and m.get("id") == 100, timeout=5.0)
            finally:
                if ws is not None:
                    ws.close()
                server.shutdown()
                server.stop_bridge()
                server.server_close()
                thread.join(timeout=3.0)
                self.assertFalse(emu_mgr.is_running())

    def test_all_four_standalone_examples_execute_and_render_via_cli(self) -> None:
        examples = [
            "examples/rainbow_wave.py",
            "examples/pomodoro_timer.py",
            "examples/macro_deck.py",
            "examples/reaction_standalone.py",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            for rel in examples:
                stem = Path(rel).stem
                svg_out = tmp_path / f"{stem}.svg"
                trace_out = tmp_path / f"{stem}.trace.json"
                proc = _run_cli(
                    [
                        "emu",
                        "run",
                        rel,
                        "--duration-ms",
                        "350",
                        "--svg",
                        str(svg_out),
                        "--trace",
                        str(trace_out),
                    ]
                )
                self.assertEqual(
                    proc.returncode, 0, f"{rel} failed:\nSTDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
                )
                self.assertTrue(svg_out.is_file() and svg_out.stat().st_size > 500)
                trace = json.loads(trace_out.read_text(encoding="utf-8"))
                snap = trace["final_snapshot"]
                self.assertGreater(snap["i2c_tx_count"], 50)
                lit_count = sum(1 for rgb in snap["leds_hw"] if sum(rgb) > 0)
                self.assertGreater(lit_count, 0, f"{rel} produced zero lit LEDs")

    def test_diff_harness_emu_record_and_self_compare_via_cli(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            trace_path = tmp_path / "emu.trace.json"
            report_json = tmp_path / "diff_report.json"
            report_md = tmp_path / "diff_report.md"

            rec = _run_cli(["diff", "record", "--target", "emu", "--out", str(trace_path)])
            self.assertEqual(rec.returncode, 0, f"diff record failed:\n{rec.stdout}\n{rec.stderr}")
            trace_data = json.loads(trace_path.read_text(encoding="utf-8"))
            self.assertEqual(trace_data["traceFormat"], "keybow-diff-trace/v1")
            self.assertFalse(trace_data["verificationLayers"]["observedOpticalBehavior"]["opticalVerified"])

            cmp = _run_cli(
                [
                    "diff",
                    "compare",
                    str(trace_path),
                    str(trace_path),
                    "--out-json",
                    str(report_json),
                    "--out-md",
                    str(report_md),
                ]
            )
            self.assertEqual(cmp.returncode, 0, f"diff compare failed:\n{cmp.stdout}\n{cmp.stderr}")
            report = json.loads(report_json.read_text(encoding="utf-8"))
            self.assertEqual(report["overallStatus"], "PASS")
            self.assertTrue(report_md.is_file() and report_md.stat().st_size > 200)

    def test_optical_hil_synthetic_closed_loop_and_dead_led_fault_detection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cal_path = tmp_path / "cal.json"
            ok_dir = tmp_path / "ok_run"
            fault_dir = tmp_path / "fault_run"

            cal = _run_cli(["optical", "calibrate", "--synthetic", "--out", str(cal_path)])
            self.assertEqual(cal.returncode, 0, f"optical calibrate failed:\n{cal.stdout}\n{cal.stderr}")
            self.assertTrue(cal_path.is_file())

            ok_run = _run_cli(
                [
                    "optical",
                    "run",
                    "--synthetic",
                    "--calibration",
                    str(cal_path),
                    "--suite",
                    "holdout",
                    "--out-dir",
                    str(ok_dir),
                ]
            )
            self.assertEqual(ok_run.returncode, 0, f"optical holdout failed:\n{ok_run.stdout}\n{ok_run.stderr}")
            ok_report = json.loads((ok_dir / "optical_report.json").read_text(encoding="utf-8"))
            self.assertEqual(ok_report["overallVerdict"], "PASS")
            self.assertEqual(ok_report["sourceKind"], "synthetic_fixture")
            self.assertTrue(
                (ok_dir / "contact_sheet.png").is_file() or (ok_dir / "contact_sheet.svg").is_file()
            )

            # Inject dead LED SW5: USB ACK succeeds, optical MUST fail!
            fault_run = _run_cli(
                [
                    "optical",
                    "run",
                    "--synthetic",
                    "--calibration",
                    str(cal_path),
                    "--suite",
                    "holdout",
                    "--fault-dead-led",
                    "5",
                    "--out-dir",
                    str(fault_dir),
                ]
            )
            self.assertNotEqual(fault_run.returncode, 0)
            fault_report = json.loads((fault_dir / "optical_report.json").read_text(encoding="utf-8"))
            self.assertEqual(fault_report["overallVerdict"], "FAIL")
            joined_notes = json.dumps(fault_report)
            self.assertIn("SW5", joined_notes)

    def test_rp2040_arm_cpu_probe_when_node_deps_installed(self) -> None:
        rp2040_pkg = REPO_ROOT / "emulator" / "rp2040-cpu" / "node_modules" / "rp2040js"
        if not shutil.which("node") or not rp2040_pkg.exists():
            self.skipTest("node or emulator/rp2040-cpu/node_modules/rp2040js not installed")

        with tempfile.TemporaryDirectory() as tmp:
            report_path = Path(tmp) / "rp2040.json"
            proc = _run_cli(["rp2040-probe", "--report-json", str(report_path)])
            self.assertEqual(proc.returncode, 0, f"rp2040-probe failed:\n{proc.stdout}\n{proc.stderr}")
            data = json.loads(report_path.read_text(encoding="utf-8"))
            selftest = data["armSelfTest"]
            self.assertTrue(selftest["passed"])
            self.assertGreater(selftest["instructionsExecuted"], 1000)
            self.assertGreaterEqual(selftest["i2cTransactions"], 50)
            self.assertTrue(selftest["allLedsMatch"])


if __name__ == "__main__":
    unittest.main()
