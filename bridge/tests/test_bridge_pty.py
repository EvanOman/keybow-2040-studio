"""Simulated PTY End-to-End Test Suite for Keybow Wonder Studio Bridge & Firmware.

NOTE (Hardware Truthfulness):
All tests in this module use an in-process simulated Keybow 2040 speaking over
POSIX pseudo-terminals (`pty.openpty()`). No physical USB Keybow 2040 hardware
is attached in CI or headless development environments.
"""

from __future__ import annotations

import ast
import base64
import errno
import json
import os
import pty
import py_compile
import select
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(REPO_ROOT / "bridge"))

import keybow_bridge  # noqa: E402


class SimulatedKeybowPTY:
    """In-process simulated Keybow 2040 speaking exact firmware NDJSON protocol over a PTY."""

    def __init__(self) -> None:
        self.master_fd, self.slave_fd = pty.openpty()
        self.slave_path = os.ttyname(self.slave_fd)
        keybow_bridge._configure_raw_serial(self.slave_fd, 115200)

        self.leds: list[tuple[int, int, int]] = [(0, 0, 0)] * 16
        self.brightness: int = 100
        self.idle_mode: str = "rainbow"
        self.pressed_mask: int = 0
        self.received_commands: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="sim-keybow-pty", daemon=True)
        self._thread.start()

    def _send_raw(self, data: bytes) -> None:
        with self._lock:
            if self.master_fd < 0:
                return
            try:
                os.write(self.master_fd, data)
            except OSError:
                pass

    def send_json(self, obj: dict[str, Any]) -> None:
        self._send_raw((json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8"))

    def inject_key(self, hw_index: int, pressed: bool, ms: int = 4242) -> None:
        if pressed:
            self.pressed_mask |= 1 << hw_index
        else:
            self.pressed_mask &= ~(1 << hw_index)
        self.send_json({"t": "key", "k": hw_index, "down": 1 if pressed else 0, "ms": ms})

    def inject_corrupt_line(self, garbage: bytes) -> None:
        self._send_raw(garbage)

    def _handle_line(self, line: str) -> None:
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            self.send_json({"t": "err", "msg": "invalid json"})
            return

        if not isinstance(msg, dict):
            self.send_json({"t": "err", "msg": "not object"})
            return

        self.received_commands.append(msg)
        t = msg.get("t")
        if t == "hello":
            self.send_json(
                {
                    "t": "hello",
                    "v": 1,
                    "board": "keybow2040",
                    "keys": 16,
                    "fw": "1.0.0-sim",
                    "caps": ["rgb", "batch", "brightness", "anim"],
                }
            )
            self.send_json({"t": "state", "mask": self.pressed_mask})
        elif t == "ping":
            self.send_json({"t": "pong", "id": msg.get("id", 0), "ms": 1234})
        elif t == "led":
            k = int(msg["k"])
            self.leds[k] = (int(msg["r"]), int(msg["g"]), int(msg["b"]))
        elif t == "all":
            rgb = (int(msg["r"]), int(msg["g"]), int(msg["b"]))
            self.leds = [rgb] * 16
        elif t == "frame":
            raw = bytes.fromhex(msg["hex"])
            self.leds = [(raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2]) for i in range(16)]
        elif t == "bright":
            self.brightness = int(msg["v"])
        elif t == "idle":
            self.idle_mode = str(msg["mode"])
        elif t == "diag":
            buf = bytearray(48)
            for idx, (r, g, b) in enumerate(self.leds):
                buf[idx * 3] = (r * self.brightness) // 100
                buf[idx * 3 + 1] = (g * self.brightness) // 100
                buf[idx * 3 + 2] = (b * self.brightness) // 100
            h = 0x811C9DC5
            for bv in buf:
                h ^= bv
                h = (h * 0x01000193) & 0xFFFFFFFF
            self.send_json(
                {
                    "t": "diag",
                    "v": 1,
                    "fw": "1.0.0-sim",
                    "bright": self.brightness,
                    "idle": self.idle_mode,
                    "mask": self.pressed_mask,
                    "frameHash": f"{h:08x}",
                    "opticalVerified": False,
                }
            )
        else:
            self.send_json({"t": "err", "msg": "unknown command"})

    def _loop(self) -> None:
        buf = bytearray()
        while not self._stop.is_set():
            fd = self.master_fd
            if fd < 0:
                break
            try:
                rlist, _, _ = select.select([fd], [], [], 0.03)
            except (OSError, ValueError):
                break
            if not rlist:
                continue
            try:
                chunk = os.read(fd, 4096)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    continue
                break
            if not chunk:
                break
            buf.extend(chunk)
            while b"\n" in buf:
                nl = buf.index(b"\n")
                raw = bytes(buf[:nl]).strip()
                del buf[: nl + 1]
                if raw:
                    try:
                        self._handle_line(raw.decode("utf-8"))
                    except UnicodeDecodeError:
                        self.send_json({"t": "err", "msg": "bad utf8"})

    def close(self) -> None:
        self._stop.set()
        with self._lock:
            mfd, sfd = self.master_fd, self.slave_fd
            self.master_fd = -1
            self.slave_fd = -1
        for fd in (mfd, sfd):
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
        self._thread.join(timeout=1.5)


class MinimalWSClient:
    """Minimal pure-stdlib RFC 6455 client for testing /ws/device."""

    def __init__(self, host: str, port: int, path: str = "/ws/device") -> None:
        self.sock = socket.create_connection((host, port), timeout=4.0)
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
        header_text = resp[:-4].decode("ascii")
        if "101 Switching Protocols" not in header_text:
            raise RuntimeError(f"Expected 101 Switching Protocols, got: {header_text}")
        expected_accept = keybow_bridge.compute_ws_accept(key)
        if expected_accept not in header_text:
            raise RuntimeError("Invalid Sec-WebSocket-Accept header")

    def send_text(self, text: str) -> None:
        payload = text.encode("utf-8")
        mask_key = os.urandom(4)
        length = len(payload)
        if length < 126:
            header = struct.pack("!BB", 0x81, 0x80 | length)
        elif length < 65536:
            header = struct.pack("!BBH", 0x81, 0x80 | 126, length)
        else:
            header = struct.pack("!BBQ", 0x81, 0x80 | 127, length)
        masked = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))
        self.sock.sendall(header + mask_key + masked)

    def send_json(self, obj: dict[str, Any]) -> None:
        self.send_text(json.dumps(obj, separators=(",", ":")))

    def recv_json(self, timeout: float = 3.0) -> dict[str, Any]:
        self.sock.settimeout(timeout)
        frame = keybow_bridge.read_ws_frame(self.sock)
        if frame is None:
            raise TimeoutError("No WebSocket frame received")
        _, _, payload = frame
        return json.loads(payload.decode("utf-8"))

    def wait_for(
        self,
        predicate,
        timeout: float = 4.0,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        seen: list[dict[str, Any]] = []
        while time.monotonic() < deadline:
            remaining = max(0.05, deadline - time.monotonic())
            try:
                msg = self.recv_json(timeout=remaining)
            except (TimeoutError, socket.timeout):
                break
            seen.append(msg)
            if predicate(msg):
                return msg
        raise AssertionError(f"Timed out waiting for WS message; received: {seen}")

    def close(self) -> None:
        try:
            self.sock.close()
        except OSError:
            pass


class TestKeybowBridgeAndFirmware(unittest.TestCase):
    def _start_server(
        self,
        dist_dir: Path,
        serial_port: Optional[str],
    ) -> tuple[keybow_bridge.KeybowBridgeServer, threading.Thread, int]:
        server = keybow_bridge.KeybowBridgeServer(
            ("127.0.0.1", 0),
            dist_dir=dist_dir,
            serial_port=serial_port,
            handshake_timeout=0.5,
            backoff_initial=0.05,
            backoff_max=0.15,
            is_simulated=True,
        )
        server.start_bridge()
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        return server, thread, port

    def _stop_server(self, server: keybow_bridge.KeybowBridgeServer, thread: threading.Thread) -> None:
        server.shutdown()
        server.stop_bridge()
        server.server_close()
        thread.join(timeout=2.0)

    def test_firmware_syntax_safety_and_non_blocking(self) -> None:
        fw_dir = REPO_ROOT / "firmware" / "keybow-studio-bridge"
        boot_py = fw_dir / "boot.py"
        code_py = fw_dir / "code.py"

        py_compile.compile(str(boot_py), doraise=True)
        py_compile.compile(str(code_py), doraise=True)

        boot_src = boot_py.read_text(encoding="utf-8")
        code_src = code_py.read_text(encoding="utf-8")

        self.assertIn("usb_cdc.enable(console=True, data=True)", boot_src)
        self.assertIn("board.SW0", boot_src)
        self.assertNotIn("disable_usb_drive", boot_src)
        self.assertIn("pixelrgb(hw_idx % 4, hw_idx // 4", code_src)
        self.assertIn('"diag"', code_src)
        self.assertIn('"opticalVerified": False', code_src)
        self.assertIn("last_rgb_buf", code_src)

        # Verify zero calls to sleep(...) anywhere in executable AST of code.py
        tree = ast.parse(code_src, filename=str(code_py))
        sleep_calls = [
            node
            for node in ast.walk(tree)
            if isinstance(node, ast.Call)
            and (
                (isinstance(node.func, ast.Attribute) and node.func.attr == "sleep")
                or (isinstance(node.func, ast.Name) and node.func.id == "sleep")
            )
        ]
        self.assertEqual(sleep_calls, [], "code.py must never call sleep()")

    def test_http_static_cache_headers_and_api_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            (dist / "assets").mkdir()
            (dist / "index.html").write_text("<html><body>Wonder Studio</body></html>", encoding="utf-8")
            (dist / "assets" / "app-hash123.js").write_text("console.log('ok');", encoding="utf-8")

            sim = SimulatedKeybowPTY()
            server, thread, http_port = self._start_server(dist, sim.slave_path)
            try:
                # Wait until bridge finishes PTY hello handshake
                deadline = time.monotonic() + 3.0
                status_data: dict[str, Any] = {}
                while time.monotonic() < deadline:
                    with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/api/status") as resp:
                        status_data = json.loads(resp.read().decode("utf-8"))
                        if status_data.get("connected"):
                            break
                    time.sleep(0.05)

                self.assertTrue(status_data.get("connected"))
                self.assertEqual(status_data["device"]["board"], "keybow2040")
                self.assertTrue(status_data["isSimulated"])

                with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/") as resp:
                    self.assertEqual(resp.headers.get("Cache-Control"), "no-cache")
                    self.assertIn("Wonder Studio", resp.read().decode("utf-8"))

                with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/assets/app-hash123.js") as resp:
                    self.assertIn("immutable", resp.headers.get("Cache-Control", ""))
                    self.assertIn("javascript", resp.headers.get("Content-Type", ""))
            finally:
                self._stop_server(server, thread)
                sim.close()

    def test_ws_protocol_roundtrip_and_corrupt_json_recovery(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            (dist / "index.html").write_text("<html></html>", encoding="utf-8")
            sim = SimulatedKeybowPTY()
            server, thread, http_port = self._start_server(dist, sim.slave_path)
            ws: Optional[MinimalWSClient] = None
            try:
                ws = MinimalWSClient("127.0.0.1", http_port)
                # Wait for hello from simulated device
                hello = ws.wait_for(lambda m: m.get("t") == "hello", timeout=4.0)
                self.assertEqual(hello["board"], "keybow2040")
                self.assertEqual(hello["keys"], 16)

                # Ping -> Pong
                ws.send_json({"t": "ping", "id": 77})
                pong = ws.wait_for(lambda m: m.get("t") == "pong" and m.get("id") == 77)
                self.assertEqual(pong["ms"], 1234)

                # Single LED command
                ws.send_json({"t": "led", "k": 3, "r": 255, "g": 120, "b": 40})
                deadline = time.monotonic() + 2.0
                while sim.leds[3] != (255, 120, 40) and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertEqual(sim.leds[3], (255, 120, 40))

                # 96-char hex frame command
                hex_frame = "".join(f"{(i * 10):02X}{(i * 5):02X}{(255 - i * 10):02X}" for i in range(16))
                ws.send_json({"t": "frame", "hex": hex_frame})
                deadline = time.monotonic() + 2.0
                while sim.leds[15] != (150, 75, 105) and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertEqual(sim.leds[0], (0, 0, 255))
                self.assertEqual(sim.leds[15], (150, 75, 105))

                # Device key events -> WS client
                sim.inject_key(5, True, ms=5555)
                key_down = ws.wait_for(lambda m: m.get("t") == "key" and m.get("k") == 5 and m.get("down") == 1)
                self.assertEqual(key_down["ms"], 5555)

                sim.inject_key(5, False, ms=5600)
                key_up = ws.wait_for(lambda m: m.get("t") == "key" and m.get("k") == 5 and m.get("down") == 0)
                self.assertEqual(key_up["ms"], 5600)

                # Inject corrupt JSON from BOTH serial device and WS client; verify clean recovery
                sim.inject_corrupt_line(b"{{{BROKEN SERIAL NOISE\xff\xfe\n")
                ws.send_text("not valid json from browser")
                err_reply = ws.wait_for(lambda m: m.get("t") == "err")
                self.assertIn("invalid json", err_reply["msg"])

                # Subsequent ping/pong and key events must still succeed cleanly
                ws.send_json({"t": "ping", "id": 88})
                pong2 = ws.wait_for(lambda m: m.get("t") == "pong" and m.get("id") == 88)
                self.assertEqual(pong2["id"], 88)
                self.assertGreaterEqual(server.serial_mgr.corrupt_line_count, 1)
            finally:
                if ws is not None:
                    ws.close()
                self._stop_server(server, thread)
                sim.close()

    def test_simulated_unplug_and_replug_reconnect(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist"
            dist.mkdir()
            (dist / "index.html").write_text("<html></html>", encoding="utf-8")
            port_link = Path(tmp) / "sim-keybow-port"

            sim1 = SimulatedKeybowPTY()
            os.symlink(sim1.slave_path, port_link)

            server, thread, http_port = self._start_server(dist, str(port_link))
            ws: Optional[MinimalWSClient] = None
            sim2: Optional[SimulatedKeybowPTY] = None
            try:
                ws = MinimalWSClient("127.0.0.1", http_port)
                ws.wait_for(lambda m: m.get("t") == "hello", timeout=4.0)

                # Simulate physical USB unplug: remove symlink and tear down PTY #1
                port_link.unlink()
                sim1.close()

                unplug_msg = ws.wait_for(
                    lambda m: m.get("t") == "bridge_status" and m.get("connected") is False,
                    timeout=4.0,
                )
                self.assertIn(unplug_msg["state"], ("reconnecting", "disconnected"))

                # Simulate physical USB replug: create fresh PTY #2 at the device path
                sim2 = SimulatedKeybowPTY()
                os.symlink(sim2.slave_path, port_link)

                replug_msg = ws.wait_for(
                    lambda m: m.get("t") == "bridge_status" and m.get("connected") is True,
                    timeout=4.0,
                )
                self.assertTrue(replug_msg["connected"])

                # Verify commands & keys flow cleanly on the reconnected device
                ws.send_json({"t": "ping", "id": 99})
                ws.wait_for(lambda m: m.get("t") == "pong" and m.get("id") == 99, timeout=3.0)
                sim2.inject_key(12, True, ms=9001)
                ev = ws.wait_for(lambda m: m.get("t") == "key" and m.get("k") == 12 and m.get("down") == 1)
                self.assertEqual(ev["ms"], 9001)
            finally:
                if ws is not None:
                    ws.close()
                self._stop_server(server, thread)
                sim1.close()
                if sim2 is not None:
                    sim2.close()

    def test_emu_subprocess_auto_attach_status_and_clean_shutdown(self) -> None:
        args = keybow_bridge.parse_args(["--emu"])
        self.assertTrue(args.emu)
        self.assertTrue(str(args.emu_script).endswith("firmware/keybow-studio-bridge/code.py"))
        self.assertTrue(str(args.emu_boot).endswith("firmware/keybow-studio-bridge/boot.py"))

        # Helper inline script simulating `python3 -m emulator.keybow_emu run ... --pty`
        fake_emu_code = r"""
import errno, json, os, pty, select, signal, sys, termios

mfd, sfd = pty.openpty()
slave = os.ttyname(sfd)
attrs = termios.tcgetattr(sfd)
attrs[0] &= ~(termios.IGNBRK|termios.BRKINT|termios.PARMRK|termios.ISTRIP|termios.INLCR|termios.IGNCR|termios.ICRNL|termios.IXON|termios.IXOFF)
attrs[1] &= ~termios.OPOST
attrs[2] &= ~(termios.CSIZE|termios.PARENB|termios.CSTOPB)
attrs[2] |= termios.CS8|termios.CREAD|termios.CLOCAL
attrs[3] &= ~(termios.ECHO|termios.ECHONL|termios.ICANON|termios.ISIG|termios.IEXTEN)
termios.tcsetattr(sfd, termios.TCSANOW, attrs)

print(f"KEYBOW_EMU_PTY={slave}", flush=True)

running = True
def _stop(_sig, _frame):
    global running
    running = False
signal.signal(signal.SIGTERM, _stop)

buf = bytearray()
while running:
    rlist, _, _ = select.select([mfd], [], [], 0.05)
    if not rlist:
        continue
    try:
        chunk = os.read(mfd, 4096)
    except OSError as exc:
        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
            continue
        break
    if not chunk:
        break
    buf.extend(chunk)
    while b"\n" in buf:
        nl = buf.index(b"\n")
        line = bytes(buf[:nl]).strip().decode("utf-8", errors="ignore")
        del buf[:nl+1]
        if not line:
            continue
        msg = json.loads(line)
        t = msg.get("t")
        if t == "hello":
            os.write(mfd, b'{"t":"hello","v":1,"board":"keybow2040","keys":16,"fw":"1.0.0","caps":["rgb","batch","diag"]}\n')
        elif t == "diag":
            os.write(mfd, b'{"t":"diag","v":1,"fw":"1.0.0","bright":100,"idle":"rainbow","mask":0,"frameHash":"811c9dc5","opticalVerified":false}\n')
os.close(mfd)
os.close(sfd)
"""
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp) / "dist"
            dist.mkdir()
            (dist / "index.html").write_text("<html><body>Emu Bridge</body></html>", encoding="utf-8")

            emu_mgr = keybow_bridge.EmulatorSubprocessManager(
                script_path=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py",
                boot_path=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "boot.py",
                ready_timeout=5.0,
                command=[sys.executable, "-u", "-c", fake_emu_code],
            )
            server = keybow_bridge.KeybowBridgeServer(
                ("127.0.0.1", 0),
                dist_dir=dist,
                handshake_timeout=0.5,
                backoff_initial=0.05,
                backoff_max=0.15,
                emulator_mgr=emu_mgr,
            )
            server.start_bridge()
            http_port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
            thread.start()
            ws: Optional[MinimalWSClient] = None
            try:
                self.assertTrue(emu_mgr.is_running())
                self.assertIsNotNone(emu_mgr.pty_path)

                deadline = time.monotonic() + 3.0
                status_data: dict[str, Any] = {}
                while time.monotonic() < deadline:
                    with urllib.request.urlopen(f"http://127.0.0.1:{http_port}/api/status") as resp:
                        status_data = json.loads(resp.read().decode("utf-8"))
                        if status_data.get("connected"):
                            break
                    time.sleep(0.05)

                self.assertTrue(status_data.get("connected"))
                self.assertTrue(status_data.get("isSimulated"))
                self.assertEqual(status_data.get("mode"), "circuitpython-emulator")

                ws = MinimalWSClient("127.0.0.1", http_port)
                ws.wait_for(lambda m: m.get("t") == "hello", timeout=3.0)
                ws.send_json({"t": "diag"})
                diag = ws.wait_for(lambda m: m.get("t") == "diag", timeout=3.0)
                self.assertFalse(diag["opticalVerified"])
                self.assertEqual(diag["frameHash"], "811c9dc5")
            finally:
                if ws is not None:
                    ws.close()
                self._stop_server(server, thread)
                self.assertFalse(emu_mgr.is_running())

    def test_emu_subprocess_failure_raises_clear_error(self) -> None:
        emu_mgr = keybow_bridge.EmulatorSubprocessManager(
            script_path=REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py",
            ready_timeout=2.0,
            command=[sys.executable, "-c", "print('boot failed', flush=True); raise SystemExit(2)"],
        )
        with self.assertRaises(RuntimeError) as ctx:
            emu_mgr.start()
        self.assertIn("KEYBOW_EMU_PTY=", str(ctx.exception))
        self.assertFalse(emu_mgr.is_running())


if __name__ == "__main__":
    unittest.main()
