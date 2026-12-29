"""Non-destructive Keybow 2040 USB-CDC transport and reference emulator model.

Safety guarantees:
- Only sends documented read/display NDJSON commands (``hello``, ``ping``, ``diag``,
  ``led``, ``all``, ``frame``, ``bright``, ``idle``) and malformed-input resilience probes.
- NEVER performs flash writes, firmware updates, or bootloader commands.
- Explicitly distinguishes protocol/register readback (``diag.opticalVerified == False``)
  from physical camera optical measurements.
"""

from __future__ import annotations

import json
import math
import os
import select
import termios
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from . import RGBTuple, clamp_byte, compute_frame_hash

SAFE_COMMAND_TYPES = frozenset({"hello", "ping", "diag", "led", "all", "frame", "bright", "idle"})


def _hsv_to_rgb(h: float, s: float, v: float) -> RGBTuple:
    h = h % 1.0
    i = int(h * 6.0)
    f = (h * 6.0) - i
    p = v * (1.0 - s)
    q = v * (1.0 - f * s)
    t = v * (1.0 - (1.0 - f) * s)
    i %= 6
    if i == 0:
        r, g, b = v, t, p
    elif i == 1:
        r, g, b = q, v, p
    elif i == 2:
        r, g, b = p, v, t
    elif i == 3:
        r, g, b = p, q, v
    elif i == 4:
        r, g, b = t, p, v
    else:
        r, g, b = v, p, q
    return int(r * 255), int(g * 255), int(b * 255)


class ReferenceEmulatorModel:
    """Deterministic Keybow 2040 firmware state model matching ``code.py`` semantics.

    Tracks logical RGB, brightness scaling ``(c * brightness_pct) // 100``, idle modes,
    and optional calibration gamma/gain tuning so closed-loop runs can compare
    emulator predictions against real/synthetic optical measurements.
    """

    def __init__(self, gamma: float = 1.0) -> None:
        self.gamma = max(0.2, min(4.0, float(gamma)))
        self.logical_rgb: list[RGBTuple] = [(0, 0, 0)] * 16
        self.written_rgb: list[RGBTuple] = [(0, 0, 0)] * 16
        self.brightness_pct: int = 100
        self.idle_mode: str = "rainbow"
        self.host_active: bool = False
        self.pressed_mask: int = 0
        self.anim_step: int = 0
        self.rng_state: int = 0x1337BEEF
        self.ticks_ms: int = 0

    def _next_rand(self) -> int:
        x = self.rng_state
        x ^= (x << 13) & 0xFFFFFFFF
        x ^= (x >> 17) & 0xFFFFFFFF
        x ^= (x << 5) & 0xFFFFFFFF
        self.rng_state = x or 0xA5A5A5A5
        return self.rng_state

    def _scale_rgb(self, r: int, g: int, b: int) -> RGBTuple:
        scale = self.brightness_pct
        sr = (r * scale) // 100
        sg = (g * scale) // 100
        sb = (b * scale) // 100
        if abs(self.gamma - 1.0) > 1e-6:
            sr = clamp_byte(255.0 * ((sr / 255.0) ** self.gamma))
            sg = clamp_byte(255.0 * ((sg / 255.0) ** self.gamma))
            sb = clamp_byte(255.0 * ((sb / 255.0) ** self.gamma))
        return (sr, sg, sb)

    def _flush_logical(self) -> None:
        for k in range(16):
            r, g, b = self.logical_rgb[k]
            self.written_rgb[k] = self._scale_rgb(r, g, b)

    def apply_raw_line(self, raw_line: str) -> list[dict[str, Any]]:
        """Process one NDJSON command line and return any device reply dicts."""
        try:
            msg = json.loads(raw_line)
        except ValueError:
            return [{"t": "err", "msg": "invalid json"}]

        if not isinstance(msg, dict):
            return [{"t": "err", "msg": "message must be object"}]

        msg_type = msg.get("t")
        if msg_type == "hello":
            return [
                {
                    "t": "hello",
                    "v": 1,
                    "board": "keybow2040",
                    "keys": 16,
                    "fw": "1.0.0",
                    "caps": ["rgb", "batch", "brightness", "anim"],
                },
                {"t": "state", "mask": self.pressed_mask},
            ]

        if msg_type == "ping":
            ping_id = msg.get("id", 0)
            if not isinstance(ping_id, int):
                ping_id = 0
            self.ticks_ms += 5
            return [{"t": "pong", "id": ping_id, "ms": self.ticks_ms}]

        if msg_type == "diag":
            return [
                {
                    "t": "diag",
                    "v": 1,
                    "fw": "1.0.0",
                    "bright": self.brightness_pct,
                    "idle": self.idle_mode,
                    "mask": self.pressed_mask,
                    "frameHash": compute_frame_hash(self.written_rgb),
                    "opticalVerified": False,
                }
            ]

        if msg_type == "led":
            k = msg.get("k")
            if not isinstance(k, int) or isinstance(k, bool) or k < 0 or k > 15:
                return [{"t": "err", "msg": "invalid key index"}]
            r = clamp_byte(msg.get("r", 0))
            g = clamp_byte(msg.get("g", 0))
            b = clamp_byte(msg.get("b", 0))
            self.host_active = True
            self.logical_rgb[k] = (r, g, b)
            self.written_rgb[k] = self._scale_rgb(r, g, b)
            return []

        if msg_type == "all":
            r = clamp_byte(msg.get("r", 0))
            g = clamp_byte(msg.get("g", 0))
            b = clamp_byte(msg.get("b", 0))
            self.host_active = True
            for k in range(16):
                self.logical_rgb[k] = (r, g, b)
                self.written_rgb[k] = self._scale_rgb(r, g, b)
            return []

        if msg_type == "frame":
            hex_str = msg.get("hex")
            if not isinstance(hex_str, str) or len(hex_str) != 96:
                return [{"t": "err", "msg": "frame hex must be 96 chars"}]
            try:
                raw = bytes.fromhex(hex_str)
            except ValueError:
                return [{"t": "err", "msg": "frame hex invalid"}]
            self.host_active = True
            for k in range(16):
                base = k * 3
                r, g, b = raw[base], raw[base + 1], raw[base + 2]
                self.logical_rgb[k] = (r, g, b)
                self.written_rgb[k] = self._scale_rgb(r, g, b)
            return []

        if msg_type == "bright":
            val = msg.get("v", 100)
            try:
                iv = int(val)
            except (TypeError, ValueError):
                iv = 100
            self.brightness_pct = max(0, min(100, iv))
            if self.host_active:
                self._flush_logical()
            return []

        if msg_type == "idle":
            mode = msg.get("mode", "rainbow")
            if mode not in ("rainbow", "sparkle", "breathe", "off"):
                return [{"t": "err", "msg": "unknown idle mode"}]
            self.idle_mode = mode
            self.host_active = False
            if mode == "off":
                for k in range(16):
                    self.logical_rgb[k] = (0, 0, 0)
                    self.written_rgb[k] = (0, 0, 0)
            else:
                self.advance_idle_tick()
            return []

        return [{"t": "err", "msg": "unknown command"}]

    def advance_idle_tick(self, steps: int = 1) -> None:
        """Advance standalone idle animation when ``host_active`` is False."""
        if self.host_active:
            return
        for _ in range(max(1, steps)):
            self.anim_step = (self.anim_step + 1) & 0xFFFF
            self.ticks_ms += 33
            if self.idle_mode == "off":
                for k in range(16):
                    self.logical_rgb[k] = (0, 0, 0)
                    self.written_rgb[k] = (0, 0, 0)
            elif self.idle_mode == "rainbow":
                phase = (self.anim_step * 9 % 360) / 360.0
                for k in range(16):
                    col = k // 4
                    row = 3 - (k % 4)
                    hue = (phase + (col * 0.08) + (row * 0.08)) % 1.0
                    r, g, b = _hsv_to_rgb(hue, 0.92, 0.45)
                    self.written_rgb[k] = self._scale_rgb(r, g, b)
            elif self.idle_mode == "breathe":
                angle = (self.anim_step * 0.45) % (2.0 * math.pi)
                val = 0.08 + 0.45 * (0.5 - 0.5 * math.cos(angle))
                hue = (self.anim_step * 0.015) % 1.0
                r, g, b = _hsv_to_rgb(hue, 0.85, val)
                for k in range(16):
                    self.written_rgb[k] = self._scale_rgb(r, g, b)
            elif self.idle_mode == "sparkle":
                for k in range(16):
                    r, g, b = self.logical_rgb[k]
                    self.logical_rgb[k] = ((r * 185) >> 8, (g * 185) >> 8, (b * 185) >> 8)
                for _p in range(2):
                    pick = self._next_rand() % 16
                    hue = (self._next_rand() % 360) / 360.0
                    self.logical_rgb[pick] = _hsv_to_rgb(hue, 0.85, 0.65)
                for k in range(16):
                    r, g, b = self.logical_rgb[k]
                    self.written_rgb[k] = self._scale_rgb(r, g, b)

    def get_hw_leds(self) -> list[RGBTuple]:
        return list(self.written_rgb)


@dataclass
class CommandExchange:
    """Recorded non-destructive USB-CDC exchange for auditability."""

    tx_raw: str
    rx_messages: list[dict[str, Any]] = field(default_factory=list)
    rtt_ms: float | None = None
    transport_error: str | None = None


class KeybowDeviceTransport(ABC):
    """Abstract safe device transport (USB-CDC serial or synthetic DUT)."""

    device_kind: str = "unknown"

    @property
    @abstractmethod
    def is_connected(self) -> bool:
        """Whether transport is currently connected."""

    @abstractmethod
    def open(self) -> None:
        """Connect to device safely."""

    @abstractmethod
    def close(self) -> None:
        """Close transport cleanly."""

    @abstractmethod
    def send_raw_line(
        self,
        raw_line: str,
        expect_reply_types: tuple[str, ...] = (),
        timeout_s: float = 0.4,
    ) -> CommandExchange:
        """Send one NDJSON line and optionally await matching reply message type(s)."""

    def send_command(
        self,
        cmd: dict[str, Any],
        expect_reply_types: tuple[str, ...] = (),
        timeout_s: float = 0.4,
    ) -> CommandExchange:
        raw = json.dumps(cmd, separators=(",", ":"))
        return self.send_raw_line(raw, expect_reply_types=expect_reply_types, timeout_s=timeout_s)

    def tick_idle(self, steps: int = 1) -> None:
        """Advance synthetic idle animations (no-op for physical USB boards)."""

    def __enter__(self) -> KeybowDeviceTransport:
        self.open()
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        self.close()


class SyntheticKeybowDevice(KeybowDeviceTransport):
    """In-memory Keybow 2040 DUT backed by ``ReferenceEmulatorModel``."""

    device_kind = "synthetic_emulator"

    def __init__(self, disconnected: bool = False) -> None:
        self.model = ReferenceEmulatorModel()
        self._disconnected_fault = bool(disconnected)
        self._connected = False

    @property
    def is_connected(self) -> bool:
        return self._connected and not self._disconnected_fault

    def open(self) -> None:
        if self._disconnected_fault:
            self._connected = False
            raise RuntimeError("Synthetic device fault: Keybow 2040 board unplugged")
        self._connected = True

    def close(self) -> None:
        self._connected = False

    def get_hw_leds(self) -> list[RGBTuple]:
        return self.model.get_hw_leds()

    def tick_idle(self, steps: int = 1) -> None:
        self.model.advance_idle_tick(steps=steps)

    def send_raw_line(
        self,
        raw_line: str,
        expect_reply_types: tuple[str, ...] = (),
        timeout_s: float = 0.4,
    ) -> CommandExchange:
        if not self.is_connected:
            return CommandExchange(tx_raw=raw_line, transport_error="device_disconnected")
        replies = self.model.apply_raw_line(raw_line)
        return CommandExchange(tx_raw=raw_line, rx_messages=replies, rtt_ms=0.5)


def _configure_raw_tty(fd: int, baud: int = 115200) -> None:
    attrs = termios.tcgetattr(fd)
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
    attrs[1] &= ~termios.OPOST
    attrs[2] &= ~(termios.CSIZE | termios.PARENB | termios.CSTOPB)
    attrs[2] |= termios.CS8 | termios.CREAD | termios.CLOCAL
    attrs[3] &= ~(termios.ECHO | termios.ECHONL | termios.ICANON | termios.ISIG | termios.IEXTEN)
    baud_const = getattr(termios, f"B{baud}", termios.B115200)
    attrs[4] = baud_const
    attrs[5] = baud_const
    attrs[6][termios.VMIN] = 0
    attrs[6][termios.VTIME] = 0
    termios.tcsetattr(fd, termios.TCSANOW, attrs)


class SerialKeybowTransport(KeybowDeviceTransport):
    """Zero-dependency POSIX serial transport for real Keybow 2040 ``usb_cdc.data`` or PTY."""

    device_kind = "usb_cdc_serial"

    def __init__(self, port: str, baud: int = 115200) -> None:
        self.port = port
        self.baud = int(baud)
        self._fd: int | None = None
        self._rx_buf = bytearray()

    @property
    def is_connected(self) -> bool:
        return self._fd is not None

    def open(self) -> None:
        if not self.port or not os.path.exists(self.port):
            raise RuntimeError(f"Keybow serial port not found: {self.port!r}")
        flags = os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK
        fd = os.open(self.port, flags)
        try:
            _configure_raw_tty(fd, self.baud)
        except termios.error:
            # Some PTYs or virtual ports ignore baud settings; keep fd usable
            pass
        self._fd = fd
        self._rx_buf = bytearray()
        # Drain any stale buffered banner lines
        self._drain_messages(timeout_s=0.05)

    def close(self) -> None:
        if self._fd is not None:
            try:
                os.close(self._fd)
            finally:
                self._fd = None

    def _drain_messages(self, timeout_s: float) -> list[dict[str, Any]]:
        if self._fd is None:
            return []
        out: list[dict[str, Any]] = []
        deadline = time.monotonic() + max(0.01, timeout_s)
        while time.monotonic() < deadline:
            remaining = max(0.0, deadline - time.monotonic())
            rlist, _, _ = select.select([self._fd], [], [], min(0.05, remaining))
            if not rlist:
                if out:
                    break
                continue
            try:
                chunk = os.read(self._fd, 4096)
            except BlockingIOError:
                continue
            except OSError:
                break
            if not chunk:
                break
            self._rx_buf.extend(chunk)
            while b"\n" in self._rx_buf:
                idx = self._rx_buf.index(b"\n")
                raw_line = bytes(self._rx_buf[:idx]).decode("utf-8", errors="replace").strip()
                del self._rx_buf[: idx + 1]
                if raw_line.startswith("{"):
                    try:
                        obj = json.loads(raw_line)
                        if isinstance(obj, dict):
                            out.append(obj)
                    except ValueError:
                        pass
        return out

    def send_raw_line(
        self,
        raw_line: str,
        expect_reply_types: tuple[str, ...] = (),
        timeout_s: float = 0.4,
    ) -> CommandExchange:
        if self._fd is None:
            return CommandExchange(tx_raw=raw_line, transport_error="serial_not_open")
        t0 = time.monotonic()
        payload = (raw_line.rstrip("\r\n") + "\n").encode("utf-8")
        try:
            os.write(self._fd, payload)
        except OSError as exc:
            return CommandExchange(tx_raw=raw_line, transport_error=f"serial_write_failed: {exc}")

        if not expect_reply_types:
            # Brief drain to catch unexpected {"t":"err"} replies
            msgs = self._drain_messages(timeout_s=0.04)
            return CommandExchange(tx_raw=raw_line, rx_messages=msgs, rtt_ms=(time.monotonic() - t0) * 1000.0)

        collected: list[dict[str, Any]] = []
        deadline = time.monotonic() + timeout_s
        wanted = set(expect_reply_types)
        while time.monotonic() < deadline:
            batch = self._drain_messages(timeout_s=max(0.02, deadline - time.monotonic()))
            collected.extend(batch)
            if any(m.get("t") in wanted or m.get("t") == "err" for m in collected):
                break
        rtt = (time.monotonic() - t0) * 1000.0
        return CommandExchange(tx_raw=raw_line, rx_messages=collected, rtt_ms=rtt)
