"""Macro Deck — Color-coded USB HID shortcut keypad for Pimoroni Keybow 2040.

Sends real USB HID keyboard shortcuts via `adafruit_hid.keyboard` + `Keycode`.
Color zones (USB-C at TOP):
  - Blue/Cyan:   Editing shortcuts (Copy, Paste, Cut, Undo, Redo, Save, Find, Select All)
  - Violet:      App & window shortcuts (Spotlight, Switch App, New Tab, Close Tab)
  - Amber/Green: Navigation & productivity (Enter, Escape, Page Up, Page Down)
"""

import time

import usb_hid
from adafruit_hid.keyboard import Keyboard
from adafruit_hid.keycode import Keycode
from pmk import PMK
from pmk.platform.keybow2040 import Keybow2040 as Hardware

keybow = PMK(Hardware())
keys = keybow.keys
keyboard = Keyboard(usb_hid.devices)

# Map HW key index (0..15) -> (base_rgb, tuple_of_keycodes)
MACROS = {
    # Column 0 (SW3 top -> SW0 bottom)
    3: ((30, 140, 255), (Keycode.COMMAND, Keycode.C)),          # Copy
    2: ((30, 185, 255), (Keycode.COMMAND, Keycode.V)),          # Paste
    1: ((20, 115, 235), (Keycode.COMMAND, Keycode.X)),          # Cut
    0: ((40, 210, 165), (Keycode.COMMAND, Keycode.S)),          # Save
    # Column 1 (SW7 top -> SW4 bottom)
    7: ((65, 165, 255), (Keycode.COMMAND, Keycode.Z)),          # Undo
    6: ((65, 200, 255), (Keycode.COMMAND, Keycode.SHIFT, Keycode.Z)),  # Redo
    5: ((45, 130, 240), (Keycode.COMMAND, Keycode.F)),          # Find
    4: ((45, 195, 185), (Keycode.COMMAND, Keycode.A)),          # Select All
    # Column 2 (SW11 top -> SW8 bottom)
    11: ((165, 75, 255), (Keycode.COMMAND, Keycode.SPACE)),     # Spotlight
    10: ((185, 85, 245), (Keycode.COMMAND, Keycode.TAB)),       # Switch App
    9: ((145, 65, 235), (Keycode.COMMAND, Keycode.T)),          # New Tab
    8: ((215, 65, 140), (Keycode.COMMAND, Keycode.W)),          # Close Tab
    # Column 3 (SW15 top -> SW12 bottom)
    15: ((255, 170, 35), (Keycode.PAGE_UP,)),                   # Page Up
    14: ((255, 135, 35), (Keycode.PAGE_DOWN,)),                 # Page Down
    13: ((240, 75, 65), (Keycode.ESCAPE,)),                     # Escape
    12: ((50, 225, 105), (Keycode.ENTER,)),                     # Enter
}

CONFIRM_DURATION_S = 0.25
confirm_until = [0.0] * 16


def _make_handler(hw_idx):
    def _on_press(_key):
        _, combo = MACROS[hw_idx]
        keyboard.send(*combo)
        confirm_until[hw_idx] = time.monotonic() + CONFIRM_DURATION_S
    return _on_press


for hw_idx in range(16):
    keybow.on_press(keys[hw_idx], _make_handler(hw_idx))
    base_rgb, _ = MACROS[hw_idx]
    keys[hw_idx].set_led(*base_rgb)

last_render = 0.0

while True:
    keybow.update()
    now = time.monotonic()
    if (now - last_render) < 0.025:
        time.sleep(0.005)
        continue
    last_render = now

    for hw_idx in range(16):
        base_rgb, _ = MACROS[hw_idx]
        if keys[hw_idx].pressed or now < confirm_until[hw_idx]:
            # Bright mint-white confirmation flash on macro send
            keys[hw_idx].set_led(220, 255, 235)
        else:
            keys[hw_idx].set_led(*base_rgb)
