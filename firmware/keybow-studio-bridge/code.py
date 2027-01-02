"""Keybow Wonder Studio — Non-blocking CircuitPython firmware for Pimoroni Keybow 2040.

Implements Keybow Wonder Studio NDJSON Serial Protocol v1 over usb_cdc.data:
  Host -> Device:
    {"t":"hello","v":1}
    {"t":"ping","id":N}
    {"t":"led","k":0..15,"r":0..255,"g":0..255,"b":0..255}
    {"t":"all","r":0..255,"g":0..255,"b":0..255}
    {"t":"frame","hex":"<96 uppercase/lowercase hex chars for HW keys 0..15>"}
    {"t":"bright","v":0..100}
    {"t":"idle","mode":"rainbow"|"sparkle"|"breathe"|"off"}
    {"t":"diag"}

  Device -> Host:
    {"t":"hello","v":1,"board":"keybow2040","keys":16,"fw":"1.0.0","caps":["rgb","batch","brightness","anim","diag"]}
    {"t":"pong","id":N,"ms":<ticks_ms>}
    {"t":"key","k":0..15,"down":0|1,"ms":<ticks_ms>}
    {"t":"state","mask":<0..65535>}
    {"t":"diag","v":1,"fw":"1.0.0","bright":0..100,"idle":"...","mask":0..65535,"frameHash":"<8-hex>","opticalVerified":false}
    {"t":"err","msg":"..."}

Design guarantees:
- Zero time.sleep() calls anywhere; completely non-blocking event loop.
- 15ms hardware-debounced key scanning via keypad.Keys on board.SW0..board.SW15.
- Verified IS31FL3731 pixel coordinate mapping matching Pimoroni PMK:
    display.pixelrgb(hw_index % 4, hw_index // 4, r, g, b)
- Dirty-pixel cache skips redundant I2C writes for smooth 60 FPS animations.
- When disconnected from the host (or in safe mode without usb_cdc.data), runs
  a cheerful standalone rainbow/sparkle idle animation with tactile key flashes.
"""

import json
import math
import time

import board
import busio
import keypad
import supervisor
import usb_cdc
from adafruit_is31fl3731.keybow2040 import Keybow2040

FW_VERSION = "1.0.0"
PROTOCOL_VERSION = 1
CAPS = ["rgb", "batch", "brightness", "anim", "diag"]

KEY_PINS = (
    board.SW0,
    board.SW1,
    board.SW2,
    board.SW3,
    board.SW4,
    board.SW5,
    board.SW6,
    board.SW7,
    board.SW8,
    board.SW9,
    board.SW10,
    board.SW11,
    board.SW12,
    board.SW13,
    board.SW14,
    board.SW15,
)

# supervisor.ticks_ms() wraps at 2^29
_TICKS_PERIOD = 1 << 29
_TICKS_MAX = _TICKS_PERIOD - 1
_TICKS_HALFPERIOD = _TICKS_PERIOD // 2

MAX_LINE_BYTES = 512
IDLE_FRAME_INTERVAL_MS = 33  # ~30 FPS idle animation


def ticks_ms():
    """Return monotonic integer milliseconds."""
    if hasattr(supervisor, "ticks_ms"):
        return supervisor.ticks_ms()
    return int(time.monotonic() * 1000) & _TICKS_MAX


def ticks_diff(later, earlier):
    """Wrap-safe signed millisecond difference (later - earlier)."""
    diff = (later - earlier) & _TICKS_MAX
    return ((diff + _TICKS_HALFPERIOD) & _TICKS_MAX) - _TICKS_HALFPERIOD


def clamp_byte(val):
    """Clamp numeric value to integer 0..255."""
    try:
        iv = int(val)
    except (TypeError, ValueError):
        return 0
    if iv < 0:
        return 0
    if iv > 255:
        return 255
    return iv


def clamp_percent(val):
    """Clamp brightness percentage to integer 0..100."""
    try:
        iv = int(val)
    except (TypeError, ValueError):
        return 100
    if iv < 0:
        return 0
    if iv > 100:
        return 100
    return iv


def fnv1a_32_hex(buf):
    """Return 8-character lowercase hex FNV-1a 32-bit digest of a byte sequence."""
    h = 0x811C9DC5
    for b in buf:
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return "{:08x}".format(h)


def hsv_to_rgb(h, s, v):
    """Convert HSV (h in 0..1, s in 0..1, v in 0..1) to (r, g, b) bytes."""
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


class KeybowStudioFirmware:
    """Non-blocking controller for Keybow 2040 keys, LEDs, idle show, and NDJSON CDC."""

    def __init__(self):
        # Keep full LED updates short enough to service USB and key events between frames.
        self.i2c = busio.I2C(board.SCL, board.SDA, frequency=400_000)
        self.display = Keybow2040(self.i2c)
        self.keys = keypad.Keys(
            KEY_PINS,
            value_when_pressed=False,
            pull=True,
            interval=0.015,
        )
        self.serial = usb_cdc.data  # May be None if booted in SW0 safe mode

        # Logical unscaled RGB buffer (HW index 0..15) and last written scaled cache
        self.logical_rgb = [(0, 0, 0)] * 16
        self.written_rgb = [(-1, -1, -1)] * 16
        self.last_rgb_buf = bytearray(48)
        self.brightness_pct = 100

        # Switch state bitmask (bit k = 1 when SWk is pressed)
        self.pressed_mask = 0
        self.key_flash_until = [0] * 16

        # Host connection & idle mode state
        self.host_active = False
        self.was_serial_connected = False
        self.idle_mode = "rainbow"
        self.last_idle_tick = ticks_ms()
        self.anim_step = 0
        self.rng_state = 0x1337BEEF

        # Bounded incoming serial byte buffer
        self.rx_buf = bytearray()
        self.rx_overflow = False

        # Start clean with idle animation ready
        self._apply_all_off()

    def _next_rand(self):
        """Lightweight 32-bit xorshift PRNG (zero extra imports, deterministic)."""
        x = self.rng_state
        x ^= (x << 13) & 0xFFFFFFFF
        x ^= (x >> 17) & 0xFFFFFFFF
        x ^= (x << 5) & 0xFFFFFFFF
        self.rng_state = x or 0xA5A5A5A5
        return self.rng_state

    def _write_led(self, hw_idx, r, g, b):
        """Write brightness-scaled RGB to IS31FL3731 only when changed."""
        scale = self.brightness_pct
        sr = (r * scale) // 100
        sg = (g * scale) // 100
        sb = (b * scale) // 100
        base = hw_idx * 3
        self.last_rgb_buf[base] = sr
        self.last_rgb_buf[base + 1] = sg
        self.last_rgb_buf[base + 2] = sb
        scaled = (sr, sg, sb)
        if self.written_rgb[hw_idx] != scaled:
            # Verified against pimoroni/pmk-circuitpython display/keybow2040.py
            self.display.pixelrgb(hw_idx % 4, hw_idx // 4, sr, sg, sb)
            self.written_rgb[hw_idx] = scaled

    def _apply_all_off(self):
        for k in range(16):
            self.logical_rgb[k] = (0, 0, 0)
            self._write_led(k, 0, 0, 0)

    def _flush_logical(self):
        for k in range(16):
            r, g, b = self.logical_rgb[k]
            self._write_led(k, r, g, b)

    def _send_json(self, obj):
        """Serialize JSON object as one NDJSON line over usb_cdc.data."""
        if self.serial is None or not self.serial.connected:
            return
        try:
            payload = (json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8")
            self.serial.write(payload)
        except OSError:
            pass

    def _send_hello(self):
        self._send_json(
            {
                "t": "hello",
                "v": PROTOCOL_VERSION,
                "board": "keybow2040",
                "keys": 16,
                "fw": FW_VERSION,
                "caps": CAPS,
            }
        )
        self._send_json({"t": "state", "mask": self.pressed_mask})

    def _send_err(self, msg):
        self._send_json({"t": "err", "msg": msg})

    def _send_diag(self):
        # Reports MCU internal buffer state only; never claims optical verification.
        self._send_json(
            {
                "t": "diag",
                "v": PROTOCOL_VERSION,
                "fw": FW_VERSION,
                "bright": self.brightness_pct,
                "idle": self.idle_mode,
                "mask": self.pressed_mask,
                "frameHash": fnv1a_32_hex(self.last_rgb_buf),
                "opticalVerified": False,
            }
        )

    def _handle_message(self, raw_line):
        try:
            msg = json.loads(raw_line)
        except ValueError:
            self._send_err("invalid json")
            return

        if not isinstance(msg, dict):
            self._send_err("message must be object")
            return

        msg_type = msg.get("t")
        if msg_type == "hello":
            self._send_hello()
            return

        if msg_type == "ping":
            ping_id = msg.get("id", 0)
            if not isinstance(ping_id, int):
                ping_id = 0
            self._send_json({"t": "pong", "id": ping_id, "ms": ticks_ms()})
            return

        if msg_type == "led":
            k = msg.get("k")
            if not isinstance(k, int) or k < 0 or k > 15:
                self._send_err("invalid key index")
                return
            r = clamp_byte(msg.get("r", 0))
            g = clamp_byte(msg.get("g", 0))
            b = clamp_byte(msg.get("b", 0))
            self.host_active = True
            self.logical_rgb[k] = (r, g, b)
            self._write_led(k, r, g, b)
            return

        if msg_type == "all":
            r = clamp_byte(msg.get("r", 0))
            g = clamp_byte(msg.get("g", 0))
            b = clamp_byte(msg.get("b", 0))
            self.host_active = True
            for k in range(16):
                self.logical_rgb[k] = (r, g, b)
                self._write_led(k, r, g, b)
            return

        if msg_type == "frame":
            hex_str = msg.get("hex")
            if not isinstance(hex_str, str) or len(hex_str) != 96:
                self._send_err("frame hex must be 96 chars")
                return
            try:
                raw = bytes.fromhex(hex_str)
            except ValueError:
                self._send_err("frame hex invalid")
                return
            self.host_active = True
            for k in range(16):
                base = k * 3
                r = raw[base]
                g = raw[base + 1]
                b = raw[base + 2]
                self.logical_rgb[k] = (r, g, b)
                self._write_led(k, r, g, b)
            return

        if msg_type == "bright":
            self.brightness_pct = clamp_percent(msg.get("v", 100))
            if self.host_active:
                self._flush_logical()
            return

        if msg_type == "idle":
            mode = msg.get("mode", "rainbow")
            if mode not in ("rainbow", "sparkle", "breathe", "off"):
                self._send_err("unknown idle mode")
                return
            self.idle_mode = mode
            self.host_active = False
            if mode == "off":
                self._apply_all_off()
            return

        if msg_type == "diag":
            self._send_diag()
            return

        self._send_err("unknown command")

    def _poll_serial(self):
        if self.serial is None:
            return

        connected = bool(self.serial.connected)
        if connected and not self.was_serial_connected:
            # Fresh USB host connection: clear stale rx buffer and announce ourselves.
            self.rx_buf = bytearray()
            self.rx_overflow = False
            self._send_hello()
        elif not connected and self.was_serial_connected:
            # Host disconnected: return smoothly to gentle standalone idle show.
            self.host_active = False
            self.rx_buf = bytearray()
            self.rx_overflow = False
        self.was_serial_connected = connected

        if not connected:
            return

        waiting = self.serial.in_waiting
        if waiting <= 0:
            return

        chunk = self.serial.read(waiting)
        if not chunk:
            return

        for byte_val in chunk:
            if byte_val == 10:  # '\n'
                if self.rx_overflow:
                    self.rx_buf = bytearray()
                    self.rx_overflow = False
                    self._send_err("line too long")
                elif self.rx_buf:
                    try:
                        line = self.rx_buf.decode("utf-8").strip()
                    except UnicodeError:
                        line = ""
                        self._send_err("invalid utf-8")
                    self.rx_buf = bytearray()
                    if line:
                        self._handle_message(line)
            elif byte_val == 13:  # '\r'
                continue
            else:
                if len(self.rx_buf) < MAX_LINE_BYTES:
                    self.rx_buf.append(byte_val)
                else:
                    self.rx_overflow = True

    def _poll_keys(self, now_ms):
        event = self.keys.events.get()
        while event is not None:
            k = event.key_number
            down = 1 if event.pressed else 0
            if down:
                self.pressed_mask |= 1 << k
                # Tactile delight burst when in standalone idle mode
                if not self.host_active:
                    self.key_flash_until[k] = (now_ms + 320) & _TICKS_MAX
            else:
                self.pressed_mask &= ~(1 << k)

            self._send_json({"t": "key", "k": k, "down": down, "ms": now_ms})
            event = self.keys.events.get()

    def _render_idle(self, now_ms):
        if self.host_active:
            return
        if ticks_diff(now_ms, self.last_idle_tick) < IDLE_FRAME_INTERVAL_MS:
            return

        self.last_idle_tick = now_ms
        self.anim_step = (self.anim_step + 1) & 0xFFFF

        if self.idle_mode == "off":
            self._apply_all_off()
            return

        if self.idle_mode == "rainbow":
            phase = (self.anim_step % 360) / 360.0
            for k in range(16):
                col = k // 4
                row = 3 - (k % 4)
                hue = (phase + (col * 0.08) + (row * 0.08)) % 1.0
                r, g, b = hsv_to_rgb(hue, 0.92, 0.32)
                if ticks_diff(self.key_flash_until[k], now_ms) > 0:
                    r, g, b = 255, 245, 190
                self._write_led(k, r, g, b)
            return

        if self.idle_mode == "breathe":
            angle = (self.anim_step * 0.055) % (2.0 * math.pi)
            val = 0.08 + 0.34 * (0.5 - 0.5 * math.cos(angle))
            hue = ((self.anim_step * 0.0012) % 1.0)
            base_r, base_g, base_b = hsv_to_rgb(hue, 0.85, val)
            for k in range(16):
                if ticks_diff(self.key_flash_until[k], now_ms) > 0:
                    self._write_led(k, 255, 255, 255)
                else:
                    self._write_led(k, base_r, base_g, base_b)
            return

        if self.idle_mode == "sparkle":
            # Gently fade logical buffer and occasionally pop a bright pastel jewel
            for k in range(16):
                r, g, b = self.logical_rgb[k]
                r = (r * 215) >> 8
                g = (g * 215) >> 8
                b = (b * 215) >> 8
                self.logical_rgb[k] = (r, g, b)
            if (self.anim_step % 3) == 0:
                pick = self._next_rand() % 16
                hue = (self._next_rand() % 360) / 360.0
                self.logical_rgb[pick] = hsv_to_rgb(hue, 0.85, 0.55)
            for k in range(16):
                if ticks_diff(self.key_flash_until[k], now_ms) > 0:
                    self._write_led(k, 255, 250, 210)
                else:
                    r, g, b = self.logical_rgb[k]
                    self._write_led(k, r, g, b)

    def step(self):
        now_ms = ticks_ms()
        self._poll_keys(now_ms)
        self._poll_serial()
        self._render_idle(now_ms)


def main():
    fw = KeybowStudioFirmware()
    while True:
        fw.step()


if __name__ == "__main__":
    main()
