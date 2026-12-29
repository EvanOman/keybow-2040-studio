"""Keybow Wonder Studio — Safe CircuitPython boot.py for Pimoroni Keybow 2040.

Hardware: Pimoroni Keybow 2040 (PIM565, RP2040, USB VID 0x16D0, PID 0x08C6).

Safety guarantees:
1. NEVER disables the CIRCUITPY USB mass-storage drive, so you can always edit
   files or recover from Finder on macOS.
2. ALWAYS keeps the CircuitPython REPL console serial port enabled (console=True).
3. Enables the dedicated second USB-CDC data serial port (data=True) for low-latency
   NDJSON communication with Keybow Wonder Studio.
4. Physical Safe-Mode Bypass: hold SW0 (bottom-left key when USB-C is at the top)
   while plugging in or pressing RESET to skip enabling usb_cdc.data.
"""

import board
import digitalio
import usb_cdc


def _is_safe_mode_requested():
    """Return True if physical key SW0 is held down during boot."""
    sw0 = digitalio.DigitalInOut(board.SW0)
    try:
        sw0.direction = digitalio.Direction.INPUT
        sw0.pull = digitalio.Pull.UP
        # Active-low switch: pressed pulls the pin to GND (False).
        # Sample twice to allow the internal pull-up to settle cleanly.
        first = not sw0.value
        second = not sw0.value
        return first and second
    finally:
        # Always release SW0 so code.py can claim it via keypad.Keys.
        sw0.deinit()


if _is_safe_mode_requested():
    # Safe mode: console REPL + CIRCUITPY drive only (no secondary data CDC port).
    usb_cdc.enable(console=True, data=False)
else:
    # Normal Wonder Studio mode: console REPL + dedicated data CDC + CIRCUITPY drive.
    usb_cdc.enable(console=True, data=True)
