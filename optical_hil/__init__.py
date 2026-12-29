"""Keybow Wonder Studio — Privacy-First Optical Hardware-in-the-Loop (HIL) Harness.

Provides closed-loop physical verification combining:
1. Non-destructive USB-CDC NDJSON protocol & diagnostic readback
2. Reference Keybow 2040 emulator expected LED state
3. On-device ROI-cropped camera optical measurement & calibration

Zero third-party dependencies are required at import time; Pillow is used for
PNG contact sheets when installed (with SVG fallback), and OpenCV/NumPy are
strictly optional and lazily imported only when capturing from a real webcam
with explicit ``--allow-camera`` consent.
"""

from __future__ import annotations

__version__ = "1.0.0"

KEYBOW_VID = 0x16D0
KEYBOW_PID = 0x08C6

# Physical corner switch indices with USB-C at top (rotation = 0 deg):
#   SW3  (top-left), SW15 (top-right), SW0 (bottom-left), SW12 (bottom-right)
CORNER_HW_KEYS = (3, 15, 0, 12)
CORNER_ORDER_CW_0DEG = (3, 15, 12, 0)  # TL, TR, BR, BL at 0 deg

RGBTuple = tuple[int, int, int]


def clamp_byte(val: float | int) -> int:
    """Clamp numeric value to integer 0..255."""
    iv = int(round(val))
    if iv < 0:
        return 0
    if iv > 255:
        return 255
    return iv


def rotate_coord(row: int, col: int, rotation: int) -> tuple[int, int]:
    """Rotate (row, col) in a 4x4 grid clockwise by 0/90/180/270 degrees."""
    rot = rotation % 360
    if rot == 0:
        return row, col
    if rot == 90:
        return col, 3 - row
    if rot == 180:
        return 3 - row, 3 - col
    if rot == 270:
        return 3 - col, row
    raise ValueError(f"Unsupported rotation degrees: {rotation}")


def hw_index_to_ui_index(hw_index: int, rotation: int = 0) -> int:
    """Map physical Keybow 2040 HW index (SW0..SW15) to UI row-major index (0..15)."""
    if hw_index < 0 or hw_index > 15:
        raise ValueError(f"hw_index out of range 0..15: {hw_index}")
    col0 = hw_index // 4
    row0 = 3 - (hw_index % 4)
    row, col = rotate_coord(row0, col0, rotation)
    return row * 4 + col


def ui_index_to_hw_index(ui_index: int, rotation: int = 0) -> int:
    """Map UI row-major index (0..15) to physical Keybow 2040 HW index (SW0..SW15)."""
    if ui_index < 0 or ui_index > 15:
        raise ValueError(f"ui_index out of range 0..15: {ui_index}")
    row = ui_index // 4
    col = ui_index % 4
    inv_rot = (360 - (rotation % 360)) % 360
    row0, col0 = rotate_coord(row, col, inv_rot)
    return col0 * 4 + (3 - row0)


def encode_hw_frame_hex(hw_leds: list[RGBTuple] | tuple[RGBTuple, ...]) -> str:
    """Encode 16 HW-indexed RGB tuples into 96 uppercase hex characters."""
    if len(hw_leds) != 16:
        raise ValueError(f"Expected 16 LEDs, got {len(hw_leds)}")
    parts: list[str] = []
    for r, g, b in hw_leds:
        parts.append(f"{clamp_byte(r):02X}{clamp_byte(g):02X}{clamp_byte(b):02X}")
    return "".join(parts)


def decode_hw_frame_hex(hex_str: str) -> list[RGBTuple]:
    """Decode 96 hex characters into 16 HW-indexed RGB tuples."""
    clean = hex_str.strip()
    if len(clean) != 96:
        raise ValueError(f"Expected 96 hex chars, got {len(clean)}")
    raw = bytes.fromhex(clean)
    return [(raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2]) for i in range(16)]


def compute_frame_hash(hw_leds: list[RGBTuple] | tuple[RGBTuple, ...]) -> str:
    """Compute deterministic 8-hex CRC32/FNV-style frame digest matching diag semantics."""
    import zlib

    raw = bytes(
        c
        for rgb in hw_leds[:16]
        for c in (clamp_byte(rgb[0]), clamp_byte(rgb[1]), clamp_byte(rgb[2]))
    )
    return f"{zlib.crc32(raw) & 0xFFFFFFFF:08x}"
