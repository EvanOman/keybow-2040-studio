#!/usr/bin/env python3
"""Keybow Wonder Studio — Zero-Dependency Local HTTP + WebSocket Serial Bridge.

Pure Python 3 standard library only (zero pip installs required).
Works out of the box on macOS Apple Silicon (Safari, Chrome, Arc, Edge) and Linux.

Features:
- Serves built static web app (`dist/`) on http://127.0.0.1:4173
  - `Cache-Control: no-cache` for index.html / HTML routes
  - `Cache-Control: public, max-age=31536000, immutable` for `/assets/*`
- Exposes `/api/status` JSON health & device snapshot
- Exposes RFC 6455 WebSocket `/ws/device` bridging Keybow NDJSON frames bidirectionally
- Auto-detects Pimoroni Keybow 2040 (VID 0x16D0, PID 0x08C6) on macOS (`/dev/cu.usbmodem*`)
  and Linux (`/dev/ttyACM*`), preferring the secondary `usb_cdc.data` port via `ioreg`/sysfs
  and verifying with a `{"t":"hello","v":1}` handshake
- Supports explicit `--port <device>` override for testing or pinned setups
- Resilient hotplug / unplug / replug reconnection with exponential backoff
"""

from __future__ import annotations

import argparse
import base64
import errno
import glob
import hashlib
import http.server
import json
import mimetypes
import os
import posixpath
import re
import select
import socket
import struct
import subprocess
import sys
import termios
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.parse import unquote, urlparse

BRIDGE_VERSION = "1.0.0"
KEYBOW_VID = 0x16D0
KEYBOW_PID = 0x08C6
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
EMU_PTY_PREFIX = "KEYBOW_EMU_PTY="

DEFAULT_HOST = "127.0.0.1"
DEFAULT_HTTP_PORT = 4173

# Ensure consistent MIME types across macOS and minimal Linux installs.
EXTRA_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
}


def compute_ws_accept(sec_websocket_key: str) -> str:
    """Compute RFC 6455 Sec-WebSocket-Accept header value."""
    digest = hashlib.sha1((sec_websocket_key.strip() + WS_GUID).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def encode_ws_frame(payload: bytes, opcode: int = 0x1) -> bytes:
    """Encode an unmasked server->client RFC 6455 WebSocket frame."""
    fin_opcode = 0x80 | (opcode & 0x0F)
    length = len(payload)
    if length < 126:
        header = struct.pack("!BB", fin_opcode, length)
    elif length < 65536:
        header = struct.pack("!BBH", fin_opcode, 126, length)
    else:
        header = struct.pack("!BBQ", fin_opcode, 127, length)
    return header + payload


def _recv_exact(sock: socket.socket, n: int) -> Optional[bytes]:
    """Read exactly n bytes from socket, returning None on EOF/error."""
    chunks = bytearray()
    while len(chunks) < n:
        try:
            data = sock.recv(n - len(chunks))
        except (OSError, TimeoutError):
            return None
        if not data:
            return None
        chunks.extend(data)
    return bytes(chunks)


def read_ws_frame(sock: socket.socket, max_payload: int = 65536) -> Optional[tuple[bool, int, bytes]]:
    """Read one RFC 6455 frame; returns (fin, opcode, payload) or None on EOF/protocol error."""
    head = _recv_exact(sock, 2)
    if head is None:
        return None
    b1, b2 = head[0], head[1]
    fin = bool(b1 & 0x80)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F

    if length == 126:
        ext = _recv_exact(sock, 2)
        if ext is None:
            return None
        length = struct.unpack("!H", ext)[0]
    elif length == 127:
        ext = _recv_exact(sock, 8)
        if ext is None:
            return None
        length = struct.unpack("!Q", ext)[0]

    if length > max_payload:
        return None

    mask_key = b""
    if masked:
        mask_key = _recv_exact(sock, 4) or b""
        if len(mask_key) != 4:
            return None

    payload = _recv_exact(sock, length) if length > 0 else b""
    if payload is None:
        return None

    if masked and length > 0:
        payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))

    return fin, opcode, payload


def _configure_raw_serial(fd: int, baud: int = 115200) -> None:
    """Configure a serial tty or PTY fd in raw 8N1 mode using stdlib termios."""
    attrs = termios.tcgetattr(fd)
    # Input flags: disable break, CR-to-NL, parity, strip, software flow control
    attrs[0] &= ~(
        termios.IGNBRK
        | termios.BRKINT
        | termios.PARMRK
        | termios.ISTRIP
        | termios.INLCR
        | termios.IGNCR
        | termios.ICRNL
        | termios.IXON
        | termios.IXOFF
    )
    # Output flags: disable post-processing
    attrs[1] &= ~termios.OPOST
    # Control flags: 8-bit chars, enable receiver, ignore modem control lines
    attrs[2] &= ~(termios.CSIZE | termios.PARENB | termios.CSTOPB)
    attrs[2] |= termios.CS8 | termios.CREAD | termios.CLOCAL
    # Local flags: raw mode (no echo, canonical mode, signals, extended input)
    attrs[3] &= ~(termios.ECHO | termios.ECHONL | termios.ICANON | termios.ISIG | termios.IEXTEN)

    baud_const = getattr(termios, f"B{baud}", termios.B115200)
    attrs[4] = baud_const
    attrs[5] = baud_const
    attrs[6][termios.VMIN] = 0
    attrs[6][termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, attrs)


def _discover_macos_keybow_ports() -> list[str]:
    """Return candidate macOS serial callout ports, preferring VID 0x16D0 / PID 0x08C6 data port."""
    all_cu = sorted(glob.glob("/dev/cu.usbmodem*"), reverse=True)
    preferred: list[str] = []

    try:
        proc = subprocess.run(
            ["ioreg", "-p", "IOUSB", "-l", "-w", "0"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            # Parse device blocks roughly by top-level USB device lines
            blocks = re.split(r"\n(?=\s*[|+ ]*\+-o )", proc.stdout)
            for block in blocks:
                vid_match = re.search(r'"idVendor"\s*=\s*(\d+)', block)
                pid_match = re.search(r'"idProduct"\s*=\s*(\d+)', block)
                if not vid_match or not pid_match:
                    continue
                if int(vid_match.group(1)) == KEYBOW_VID and int(pid_match.group(1)) == KEYBOW_PID:
                    for callout in re.findall(r'"IOCalloutDevice"\s*=\s*"([^"]+)"', block):
                        if os.path.exists(callout) and callout not in preferred:
                            preferred.append(callout)
    except (OSError, subprocess.SubprocessError):
        pass

    # Higher suffix on macOS dual-CDC (e.g. usbmodem14203 vs usbmodem14201) is usb_cdc.data
    preferred.sort(reverse=True)
    for port in all_cu:
        if port not in preferred:
            preferred.append(port)
    return preferred


def _discover_linux_keybow_ports() -> list[str]:
    """Return candidate Linux ttyACM ports, preferring VID 0x16D0 / PID 0x08C6 data interface."""
    all_acm = sorted(glob.glob("/dev/ttyACM*"), reverse=True)
    preferred: list[str] = []

    for dev_path in all_acm:
        tty_name = os.path.basename(dev_path)
        sys_dev = Path(f"/sys/class/tty/{tty_name}/device")
        # Walk up up to 3 parents to find USB device idVendor / idProduct
        matched = False
        cur = sys_dev
        for _ in range(3):
            vid_file = cur / "idVendor"
            pid_file = cur / "idProduct"
            if vid_file.exists() and pid_file.exists():
                try:
                    vid = int(vid_file.read_text(encoding="ascii").strip(), 16)
                    pid = int(pid_file.read_text(encoding="ascii").strip(), 16)
                    if vid == KEYBOW_VID and pid == KEYBOW_PID:
                        matched = True
                except (OSError, ValueError):
                    pass
                break
            cur = cur.parent
        if matched:
            preferred.append(dev_path)

    for dev_path in all_acm:
        if dev_path not in preferred:
            preferred.append(dev_path)
    return preferred


def discover_candidate_ports(explicit_port: Optional[str] = None) -> list[str]:
    """Return ordered list of serial device paths to probe."""
    if explicit_port:
        return [explicit_port] if os.path.exists(explicit_port) else []
    if sys.platform == "darwin":
        return _discover_macos_keybow_ports()
    return _discover_linux_keybow_ports()


class WebSocketClient:
    """Thread-safe RFC 6455 WebSocket connection wrapper."""

    def __init__(self, sock: socket.socket):
        self.sock = sock
        self._send_lock = threading.Lock()
        self.closed = False

    def send_text(self, text: str) -> bool:
        return self._send_frame(text.encode("utf-8"), opcode=0x1)

    def send_pong(self, payload: bytes) -> bool:
        return self._send_frame(payload, opcode=0xA)

    def send_close(self) -> None:
        self._send_frame(b"", opcode=0x8)
        self.closed = True

    def _send_frame(self, payload: bytes, opcode: int) -> bool:
        if self.closed:
            return False
        frame = encode_ws_frame(payload, opcode=opcode)
        with self._send_lock:
            if self.closed:
                return False
            try:
                self.sock.sendall(frame)
                return True
            except OSError:
                self.closed = True
                return False


class EmulatorSubprocessManager:
    """Spawns `python3 -m emulator.keybow_emu run ... --pty` and tracks its PTY path."""

    def __init__(
        self,
        script_path: Path,
        boot_path: Optional[Path] = None,
        calibration_path: Optional[Path] = None,
        repo_root: Optional[Path] = None,
        ready_timeout: float = 10.0,
        command: Optional[list[str]] = None,
    ):
        self.script_path = Path(script_path)
        self.boot_path = Path(boot_path) if boot_path is not None else None
        self.calibration_path = Path(calibration_path) if calibration_path is not None else None
        self.repo_root = (repo_root or Path(__file__).resolve().parent.parent).resolve()
        self.ready_timeout = ready_timeout
        self._custom_command = command

        self._proc: Optional[subprocess.Popen[str]] = None
        self._drain_thread: Optional[threading.Thread] = None
        self.pty_path: Optional[str] = None
        self.recent_output: list[str] = []

    def build_command(self) -> list[str]:
        if self._custom_command is not None:
            return list(self._custom_command)
        cmd = [
            sys.executable,
            "-u",
            "-m",
            "emulator.keybow_emu",
            "run",
            str(self.script_path),
        ]
        if self.boot_path is not None:
            cmd.extend(["--boot", str(self.boot_path)])
        if self.calibration_path is not None:
            cmd.extend(["--calibration", str(self.calibration_path)])
        cmd.append("--pty")
        return cmd

    def start(self) -> str:
        """Start the emulator subprocess and return the emitted PTY device path."""
        if self._proc is not None and self._proc.poll() is None and self.pty_path:
            return self.pty_path

        cmd = self.build_command()
        env = os.environ.copy()
        existing_py = env.get("PYTHONPATH", "")
        root_str = str(self.repo_root)
        env["PYTHONPATH"] = f"{root_str}{os.pathsep}{existing_py}" if existing_py else root_str
        env["PYTHONUNBUFFERED"] = "1"

        self._proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            cwd=str(self.repo_root),
            env=env,
        )
        assert self._proc.stdout is not None
        stdout_fd = self._proc.stdout.fileno()

        deadline = time.monotonic() + self.ready_timeout
        buf = ""
        found_pty: Optional[str] = None

        while time.monotonic() < deadline:
            remaining = max(0.02, min(0.2, deadline - time.monotonic()))
            rlist, _, _ = select.select([stdout_fd], [], [], remaining)
            if rlist:
                try:
                    chunk = os.read(stdout_fd, 4096).decode("utf-8", errors="replace")
                except OSError:
                    chunk = ""
                if not chunk:
                    break
                buf += chunk
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    stripped = line.strip()
                    if stripped:
                        self.recent_output.append(stripped)
                        if len(self.recent_output) > 50:
                            self.recent_output.pop(0)
                    if stripped.startswith(EMU_PTY_PREFIX):
                        candidate = stripped[len(EMU_PTY_PREFIX) :].strip()
                        if candidate:
                            found_pty = candidate
                            break
                if found_pty:
                    break
            elif self._proc.poll() is not None:
                break

        if not found_pty:
            rc = self._proc.poll()
            tail = "\n".join(self.recent_output[-10:])
            self.stop()
            raise RuntimeError(
                f"Emulator did not emit '{EMU_PTY_PREFIX}<path>' within {self.ready_timeout:.1f}s "
                f"(exit={rc}). Output:\n{tail}"
            )

        self.pty_path = found_pty
        # Keep draining stdout in the background so the emulator never blocks on a full pipe.
        self._drain_thread = threading.Thread(
            target=self._drain_output, name="keybow-emu-stdout", daemon=True
        )
        self._drain_thread.start()
        return found_pty

    def _drain_output(self) -> None:
        proc = self._proc
        if proc is None or proc.stdout is None:
            return
        try:
            for line in proc.stdout:
                stripped = line.strip()
                if stripped:
                    self.recent_output.append(stripped)
                    if len(self.recent_output) > 100:
                        self.recent_output.pop(0)
        except OSError:
            pass

    def is_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def stop(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                    proc.wait(timeout=2.0)
                except OSError:
                    pass
            except OSError:
                pass
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except OSError:
                pass
        if self._drain_thread is not None:
            self._drain_thread.join(timeout=1.0)
            self._drain_thread = None


class SerialDeviceManager:
    """Manages serial connection, NDJSON framing, hello handshake, and resilient reconnect."""

    def __init__(
        self,
        explicit_port: Optional[str] = None,
        on_device_message: Optional[Callable[[dict[str, Any]], None]] = None,
        on_status_change: Optional[Callable[[dict[str, Any]], None]] = None,
        handshake_timeout: float = 1.2,
        backoff_initial: float = 0.15,
        backoff_max: float = 2.0,
        is_simulated: bool = False,
        mode: Optional[str] = None,
    ):
        self.explicit_port = explicit_port
        self.on_device_message = on_device_message
        self.on_status_change = on_status_change
        self.handshake_timeout = handshake_timeout
        self.backoff_initial = backoff_initial
        self.backoff_max = backoff_max
        self.is_simulated = is_simulated
        self.mode = mode or ("simulated-pty" if is_simulated else "serial")

        self._lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._fd: Optional[int] = None
        self._port: Optional[str] = None
        self._state: str = "disconnected"
        self._device_info: Optional[dict[str, Any]] = None
        self._last_error: Optional[str] = None
        self._ever_connected = False
        self.corrupt_line_count = 0

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._run_loop, name="keybow-serial-mgr", daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._close_fd()
        if self._thread is not None:
            self._thread.join(timeout=2.5)
            self._thread = None

    def get_status(self, ws_clients: int = 0) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "bridgeVersion": BRIDGE_VERSION,
                "connected": self._state == "connected",
                "state": self._state,
                "port": self._port,
                "device": dict(self._device_info) if self._device_info else None,
                "lastError": self._last_error,
                "wsClients": ws_clients,
                "isSimulated": self.is_simulated,
                "mode": self.mode,
            }

    def get_cached_hello(self) -> Optional[dict[str, Any]]:
        with self._lock:
            if self._state != "connected" or not self._device_info:
                return None
            return {
                "t": "hello",
                "v": self._device_info.get("v", 1),
                "board": self._device_info.get("board", "keybow2040"),
                "keys": self._device_info.get("keys", 16),
                "fw": self._device_info.get("fw", "1.0.0"),
                "caps": self._device_info.get("caps", ["rgb", "batch"]),
            }

    def send_command(self, msg: dict[str, Any]) -> bool:
        """Write a host NDJSON message to the connected serial device."""
        payload = (json.dumps(msg, separators=(",", ":")) + "\n").encode("utf-8")
        with self._write_lock:
            fd = self._fd
            if fd is None:
                return False
            deadline = time.monotonic() + 0.25
            try:
                view = memoryview(payload)
                while view:
                    try:
                        written = os.write(fd, view)
                    except BlockingIOError:
                        remaining = max(0.0, deadline - time.monotonic())
                        if not remaining or not select.select([], [fd], [], remaining)[1]:
                            raise TimeoutError("timed out waiting for USB serial to accept data")
                        continue
                    if written <= 0:
                        raise OSError("USB serial write made no progress")
                    view = view[written:]
                return True
            except OSError as exc:
                self._set_error(f"Serial write failed: {exc}")
                self._close_fd_locked()
                return False

    def _set_state(
        self,
        state: str,
        port: Optional[str] = None,
        device: Optional[dict[str, Any]] = None,
        last_error: Optional[str] = None,
    ) -> None:
        changed = False
        with self._lock:
            if (
                self._state != state
                or self._port != port
                or self._device_info != device
                or self._last_error != last_error
            ):
                self._state = state
                self._port = port
                self._device_info = device
                self._last_error = last_error
                if state == "connected":
                    self._ever_connected = True
                changed = True
        if changed and self.on_status_change is not None:
            self.on_status_change(self.get_status())

    def _set_error(self, err: str) -> None:
        with self._lock:
            self._last_error = err

    def _close_fd(self) -> None:
        with self._write_lock:
            self._close_fd_locked()

    def _close_fd_locked(self) -> None:
        fd = self._fd
        self._fd = None
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass

    def _probe_port(self, port_path: str) -> Optional[tuple[int, dict[str, Any], bytes]]:
        """Open candidate port, send hello, and verify Keybow Wonder Studio reply."""
        fd: Optional[int] = None
        try:
            fd = os.open(port_path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
            _configure_raw_serial(fd, 115200)
            # Drain any stale bytes already sitting in the OS buffer.
            while True:
                rlist, _, _ = select.select([fd], [], [], 0.01)
                if not rlist:
                    break
                try:
                    stale = os.read(fd, 4096)
                    if not stale:
                        break
                except OSError:
                    break

            os.write(fd, b'{"t":"hello","v":1}\n')
            deadline = time.monotonic() + self.handshake_timeout
            buf = bytearray()
            while time.monotonic() < deadline and not self._stop_event.is_set():
                remaining = max(0.02, min(0.1, deadline - time.monotonic()))
                rlist, _, _ = select.select([fd], [], [], remaining)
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
                    raw_line = bytes(buf[:nl]).strip()
                    del buf[: nl + 1]
                    if not raw_line:
                        continue
                    try:
                        parsed = json.loads(raw_line.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        self.corrupt_line_count += 1
                        continue
                    if isinstance(parsed, dict) and parsed.get("t") == "hello":
                        device_info = {
                            "v": parsed.get("v", 1),
                            "board": str(parsed.get("board", "keybow2040")),
                            "keys": int(parsed.get("keys", 16)),
                            "fw": str(parsed.get("fw", "1.0.0")),
                            "caps": parsed.get("caps", ["rgb", "batch"]),
                            "portLabel": port_path,
                        }
                        return fd, device_info, bytes(buf)
        except OSError:
            pass

        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        return None

    def _run_loop(self) -> None:
        backoff = self.backoff_initial
        while not self._stop_event.is_set():
            candidates = discover_candidate_ports(self.explicit_port)
            connected_tuple = None

            if candidates:
                self._set_state(
                    "reconnecting" if self._ever_connected else "connecting",
                    port=candidates[0],
                    device=None,
                    last_error=None,
                )
                for port_path in candidates:
                    if self._stop_event.is_set():
                        break
                    result = self._probe_port(port_path)
                    if result is not None:
                        connected_tuple = (port_path, *result)
                        break

            if connected_tuple is None:
                next_state = "reconnecting" if self._ever_connected else "disconnected"
                err_msg = (
                    f"Waiting for Keybow 2040 on {self.explicit_port}"
                    if self.explicit_port
                    else "No Keybow 2040 detected over USB serial"
                )
                self._set_state(next_state, port=None, device=None, last_error=err_msg)
                self._stop_event.wait(backoff)
                backoff = min(self.backoff_max, backoff * 1.8)
                continue

            port_path, fd, device_info, leftover = connected_tuple
            backoff = self.backoff_initial
            with self._write_lock:
                self._fd = fd

            self._set_state("connected", port=port_path, device=device_info, last_error=None)
            # Deliver hello immediately to listeners
            hello_msg = self.get_cached_hello()
            if hello_msg and self.on_device_message is not None:
                self.on_device_message(hello_msg)

            self._read_connected_loop(fd, port_path, bytearray(leftover))
            self._close_fd()
            if not self._stop_event.is_set():
                self._set_state(
                    "reconnecting",
                    port=None,
                    device=None,
                    last_error=f"Disconnected from {port_path}; retrying...",
                )
                self._stop_event.wait(backoff)
                backoff = min(self.backoff_max, backoff * 1.8)

    def _process_raw_lines(self, buf: bytearray) -> None:
        while b"\n" in buf:
            nl = buf.index(b"\n")
            raw_line = bytes(buf[:nl]).strip()
            del buf[: nl + 1]
            if not raw_line:
                continue
            try:
                msg = json.loads(raw_line.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.corrupt_line_count += 1
                continue
            if not isinstance(msg, dict) or not isinstance(msg.get("t"), str):
                self.corrupt_line_count += 1
                continue
            if self.on_device_message is not None:
                self.on_device_message(msg)

    def _read_connected_loop(self, fd: int, port_path: str, rx_buf: bytearray) -> None:
        self._process_raw_lines(rx_buf)
        while not self._stop_event.is_set():
            # If the underlying path vanished (e.g., symlink removed or USB device unplugged)
            if not os.path.exists(port_path):
                return
            try:
                rlist, _, xlist = select.select([fd], [], [fd], 0.05)
            except (OSError, ValueError):
                return
            if xlist:
                return
            if not rlist:
                continue
            try:
                chunk = os.read(fd, 4096)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    continue
                return
            if not chunk:
                # EOF on serial/PTY means peer disconnected
                return
            rx_buf.extend(chunk)
            if len(rx_buf) > 16384:
                # Guard against unbounded garbage without newline
                rx_buf.clear()
                self.corrupt_line_count += 1
                continue
            self._process_raw_lines(rx_buf)


class KeybowBridgeServer(http.server.ThreadingHTTPServer):
    """Combined HTTP static server, /api/status, and RFC 6455 /ws/device server."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address: tuple[str, int],
        dist_dir: Path,
        serial_port: Optional[str] = None,
        handshake_timeout: float = 1.2,
        backoff_initial: float = 0.15,
        backoff_max: float = 2.0,
        is_simulated: bool = False,
        mode: Optional[str] = None,
        emulator_mgr: Optional[EmulatorSubprocessManager] = None,
    ):
        self.dist_dir = dist_dir.resolve()
        self._ws_lock = threading.Lock()
        self._ws_clients: set[WebSocketClient] = set()
        self.emulator_mgr = emulator_mgr

        effective_simulated = is_simulated or (emulator_mgr is not None)
        effective_mode = mode
        if effective_mode is None:
            if emulator_mgr is not None:
                effective_mode = "circuitpython-emulator"
            elif effective_simulated:
                effective_mode = "simulated-pty"
            else:
                effective_mode = "serial"

        self.serial_mgr = SerialDeviceManager(
            explicit_port=serial_port,
            on_device_message=self._on_device_message,
            on_status_change=self._on_status_change,
            handshake_timeout=handshake_timeout,
            backoff_initial=backoff_initial,
            backoff_max=backoff_max,
            is_simulated=effective_simulated,
            mode=effective_mode,
        )
        super().__init__(server_address, BridgeRequestHandler)

    def start_bridge(self) -> None:
        if self.emulator_mgr is not None:
            pty_path = self.emulator_mgr.start()
            self.serial_mgr.explicit_port = pty_path
        self.serial_mgr.start()

    def stop_bridge(self) -> None:
        self.serial_mgr.stop()
        if self.emulator_mgr is not None:
            self.emulator_mgr.stop()
        with self._ws_lock:
            clients = list(self._ws_clients)
            self._ws_clients.clear()
        for client in clients:
            client.send_close()
            try:
                client.sock.close()
            except OSError:
                pass

    def register_ws_client(self, client: WebSocketClient) -> None:
        with self._ws_lock:
            self._ws_clients.add(client)

    def unregister_ws_client(self, client: WebSocketClient) -> None:
        with self._ws_lock:
            self._ws_clients.discard(client)

    def ws_client_count(self) -> int:
        with self._ws_lock:
            return len(self._ws_clients)

    def broadcast_json(self, obj: dict[str, Any]) -> None:
        text = json.dumps(obj, separators=(",", ":"))
        with self._ws_lock:
            clients = list(self._ws_clients)
        dead: list[WebSocketClient] = []
        for client in clients:
            if not client.send_text(text):
                dead.append(client)
        if dead:
            with self._ws_lock:
                for client in dead:
                    self._ws_clients.discard(client)

    def _on_device_message(self, msg: dict[str, Any]) -> None:
        self.broadcast_json(msg)

    def _on_status_change(self, status: dict[str, Any]) -> None:
        event = {"t": "bridge_status", **status}
        self.broadcast_json(event)


class BridgeRequestHandler(http.server.BaseHTTPRequestHandler):
    """HTTP + RFC 6455 WebSocket handler for Keybow Wonder Studio."""

    protocol_version = "HTTP/1.1"
    server: KeybowBridgeServer

    def log_message(self, format: str, *args: Any) -> None:
        # Keep terminal clean unless verbose logging is explicitly requested.
        if os.environ.get("KEYBOW_BRIDGE_VERBOSE") == "1":
            super().log_message(format, *args)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        req_path = parsed.path

        if req_path == "/ws/device":
            self._handle_websocket()
            return

        if req_path == "/api/status":
            self._handle_api_status()
            return

        if req_path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Cache-Control", "public, max-age=86400")
            self.end_headers()
            return

        self._handle_static(req_path)

    def do_HEAD(self) -> None:
        parsed = urlparse(self.path)
        req_path = parsed.path or "/"
        if req_path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

    def _handle_api_status(self) -> None:
        payload = json.dumps(
            self.server.serial_mgr.get_status(ws_clients=self.server.ws_client_count()),
            separators=(",", ":"),
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _handle_static(self, req_path: str) -> None:
        clean_path = unquote(req_path)
        if "\x00" in clean_path:
            self._send_error_text(400, "Bad Request")
            return

        # Normalize POSIX path and prevent traversal outside dist_dir
        normalized = posixpath.normpath(clean_path)
        if normalized.startswith(".."):
            self._send_error_text(403, "Forbidden")
            return

        rel = normalized.lstrip("/")
        if not rel:
            rel = "index.html"

        candidate = (self.server.dist_dir / rel).resolve()
        try:
            candidate.relative_to(self.server.dist_dir)
        except ValueError:
            self._send_error_text(403, "Forbidden")
            return

        if candidate.is_dir():
            candidate = candidate / "index.html"

        if not candidate.is_file():
            # SPA fallback for extensionless client routes
            if "." not in Path(rel).name:
                candidate = self.server.dist_dir / "index.html"
            if not candidate.is_file():
                self._send_error_text(
                    404,
                    "Not Found (run `npm run build` to populate dist/)",
                )
                return

        try:
            body = candidate.read_bytes()
        except OSError:
            self._send_error_text(500, "Failed to read file")
            return

        ext = candidate.suffix.lower()
        content_type = EXTRA_MIME_TYPES.get(ext) or mimetypes.guess_type(str(candidate))[0] or "application/octet-stream"

        is_asset = req_path.startswith("/assets/")
        cache_control = (
            "public, max-age=31536000, immutable"
            if is_asset
            else "no-cache"
        )

        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache_control)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_error_text(self, status: int, message: str) -> None:
        body = (message + "\n").encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_websocket(self) -> None:
        upgrade = (self.headers.get("Upgrade") or "").lower()
        ws_key = self.headers.get("Sec-WebSocket-Key")
        if upgrade != "websocket" or not ws_key:
            self._send_error_text(426, "Upgrade Required: WebSocket")
            return

        accept = compute_ws_accept(ws_key)
        response = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n"
            "\r\n"
        ).encode("ascii")

        self.connection.sendall(response)
        self.close_connection = True

        client = WebSocketClient(self.connection)
        self.server.register_ws_client(client)

        try:
            # Push immediate bridge status + cached hello if device is already ready
            status = self.server.serial_mgr.get_status(ws_clients=self.server.ws_client_count())
            client.send_text(json.dumps({"t": "bridge_status", **status}, separators=(",", ":")))
            cached_hello = self.server.serial_mgr.get_cached_hello()
            if cached_hello is not None:
                client.send_text(json.dumps(cached_hello, separators=(",", ":")))

            frag_buf = bytearray()
            frag_opcode = 0x1

            while not client.closed:
                frame = read_ws_frame(self.connection)
                if frame is None:
                    break
                fin, opcode, payload = frame

                if opcode == 0x8:  # Close
                    client.send_close()
                    break
                if opcode == 0x9:  # Ping
                    client.send_pong(payload)
                    continue
                if opcode == 0xA:  # Pong
                    continue

                if opcode in (0x1, 0x2):
                    frag_opcode = opcode
                    frag_buf = bytearray(payload)
                elif opcode == 0x0:
                    frag_buf.extend(payload)
                else:
                    continue

                if not fin:
                    continue

                if frag_opcode == 0x1:
                    self._handle_ws_text(client, bytes(frag_buf))
                frag_buf.clear()
        finally:
            self.server.unregister_ws_client(client)

    def _handle_ws_text(self, client: WebSocketClient, raw_payload: bytes) -> None:
        try:
            text = raw_payload.decode("utf-8").strip()
            msg = json.loads(text)
        except (UnicodeDecodeError, json.JSONDecodeError):
            client.send_text(json.dumps({"t": "err", "msg": "invalid json from ws client"}))
            return

        if not isinstance(msg, dict) or not isinstance(msg.get("t"), str):
            client.send_text(json.dumps({"t": "err", "msg": "message must include string type t"}))
            return

        if not self.server.serial_mgr.send_command(msg):
            status = self.server.serial_mgr.get_status(ws_clients=self.server.ws_client_count())
            client.send_text(json.dumps({"t": "bridge_status", **status}, separators=(",", ":")))


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description="Keybow Wonder Studio — Zero-dependency HTTP + WebSocket serial bridge"
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HOST,
        help=f"HTTP/WebSocket bind host (default: {DEFAULT_HOST})",
    )
    parser.add_argument(
        "--http-port",
        type=int,
        default=DEFAULT_HTTP_PORT,
        help=f"HTTP/WebSocket port (default: {DEFAULT_HTTP_PORT})",
    )
    parser.add_argument(
        "--dist",
        type=Path,
        default=repo_root / "dist",
        help="Path to built static web app directory (default: <repo>/dist)",
    )
    parser.add_argument(
        "--port",
        dest="serial_port",
        default=None,
        help="Explicit serial port override (e.g. /dev/cu.usbmodem14203 or /dev/pts/4)",
    )
    parser.add_argument(
        "--simulated",
        action="store_true",
        help="Mark bridge status as connected to a simulated PTY device",
    )
    parser.add_argument(
        "--emu",
        action="store_true",
        help="Spawn the CircuitPython Keybow 2040 emulator on a PTY and attach automatically",
    )
    parser.add_argument(
        "--emu-script",
        type=Path,
        default=repo_root / "firmware" / "keybow-studio-bridge" / "code.py",
        help="CircuitPython firmware script for --emu mode (default: firmware/keybow-studio-bridge/code.py)",
    )
    parser.add_argument(
        "--emu-boot",
        type=Path,
        default=repo_root / "firmware" / "keybow-studio-bridge" / "boot.py",
        help="CircuitPython boot script for --emu mode (default: firmware/keybow-studio-bridge/boot.py)",
    )
    parser.add_argument(
        "--emu-calibration",
        type=Path,
        default=None,
        help="Optional calibration JSON profile passed to --emu",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    emu_mgr: Optional[EmulatorSubprocessManager] = None
    mode: Optional[str] = None
    if args.emu:
        emu_mgr = EmulatorSubprocessManager(
            script_path=args.emu_script,
            boot_path=args.emu_boot,
            calibration_path=args.emu_calibration,
        )
        mode = "circuitpython-emulator"

    server = KeybowBridgeServer(
        (args.host, args.http_port),
        dist_dir=args.dist,
        serial_port=args.serial_port,
        is_simulated=args.simulated or args.emu,
        mode=mode,
        emulator_mgr=emu_mgr,
    )
    try:
        server.start_bridge()
    except Exception as exc:
        print(f"Failed to start Keybow Wonder Studio Bridge: {exc}", file=sys.stderr)
        server.stop_bridge()
        server.server_close()
        return 1

    url = f"http://{args.host}:{args.http_port}"
    print(f"Keybow Wonder Studio Bridge v{BRIDGE_VERSION}")
    print(f"  Studio URL : {url}")
    print(f"  WebSocket  : ws://{args.host}:{args.http_port}/ws/device")
    print(f"  Status API : {url}/api/status")
    print(f"  Static dir : {args.dist.resolve()}")
    if args.emu and emu_mgr is not None:
        print(f"  Mode       : circuitpython-emulator ({args.emu_script})")
        print(f"  EmulatorPTY: {emu_mgr.pty_path}")
    elif args.serial_port:
        print(f"  Serial port: {args.serial_port} (explicit override)")
    else:
        print("  Serial port: auto-detect (Pimoroni Keybow 2040 0x16D0:0x08C6)")
    print("Press Ctrl+C to stop.")

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nShutting down Keybow Wonder Studio Bridge...")
    finally:
        server.stop_bridge()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
