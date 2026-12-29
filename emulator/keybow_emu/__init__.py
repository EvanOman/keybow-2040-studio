"""Keybow 2040 hardware emulator package.

Provides register-accurate IS31FL3731 I2C LED matrix emulation, RP2040 GPIO/keypad
debounce emulation, USB-CDC (in-memory & POSIX PTY), USB-HID report capture,
and PNG/SVG/ANSI visual renderers for running unchanged CircuitPython firmware.
"""

from .clock import VirtualClock
from .is31fl3731_ic import (
    DEFAULT_I2C_ADDRESS,
    IS31FL3731Chip,
    KEYBOW2040_LOOKUP,
    hw_index_to_charlieplex_rgb,
    hw_index_to_ui_index,
    ui_index_to_hw_index,
)
from .machine import Keybow2040Machine
from .render import render_ansi, render_png, render_svg

__all__ = [
    "DEFAULT_I2C_ADDRESS",
    "IS31FL3731Chip",
    "KEYBOW2040_LOOKUP",
    "Keybow2040Machine",
    "VirtualClock",
    "hw_index_to_charlieplex_rgb",
    "hw_index_to_ui_index",
    "render_ansi",
    "render_png",
    "render_svg",
    "ui_index_to_hw_index",
]
