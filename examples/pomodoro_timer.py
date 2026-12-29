"""Pomodoro Timer — 16-LED visual desk sandglass for Pimoroni Keybow 2040.

Controls (with USB-C at TOP):
  - SW0  (bottom-left):  Start / Pause timer
  - SW3  (top-left):     Reset current session
  - SW12 (bottom-right): Switch mode (Work 25m / Break 5m / Demo 16s)

All 16 keys act as a visual progress bar (1 LED = 1/16th of the session).
When finished, the pad pulses softly in emerald green until reset.
"""

import math
import time

from pmk import PMK
from pmk.platform.keybow2040 import Keybow2040 as Hardware

keybow = PMK(Hardware())
keys = keybow.keys

MODES = (
    ("work", 25 * 60.0, (255, 82, 36), (255, 196, 60)),
    ("break", 5 * 60.0, (32, 198, 255), (120, 255, 210)),
    ("demo", 16.0, (190, 88, 255), (255, 175, 255)),
)

# Visual fill order from top-left to bottom-right (UI row-major order at rotation=0)
PROGRESS_ORDER_HW = (
    3, 7, 11, 15,
    2, 6, 10, 14,
    1, 5, 9, 13,
    0, 4, 8, 12,
)

mode_idx = 0
running = False
elapsed_s = 0.0
last_tick = time.monotonic()
last_render = 0.0


def _current_mode():
    return MODES[mode_idx]


def _toggle_run(_key):
    global running, elapsed_s, last_tick
    _, duration, _, _ = _current_mode()
    if elapsed_s >= duration:
        elapsed_s = 0.0
    running = not running
    last_tick = time.monotonic()


def _reset_timer(_key):
    global running, elapsed_s, last_tick
    running = False
    elapsed_s = 0.0
    last_tick = time.monotonic()


def _cycle_mode(_key):
    global mode_idx, running, elapsed_s, last_tick
    mode_idx = (mode_idx + 1) % len(MODES)
    running = False
    elapsed_s = 0.0
    last_tick = time.monotonic()


keybow.on_press(keys[0], _toggle_run)
keybow.on_press(keys[3], _reset_timer)
keybow.on_press(keys[12], _cycle_mode)

while True:
    keybow.update()
    now = time.monotonic()

    if running:
        dt = now - last_tick
        if dt > 0:
            elapsed_s += dt
    last_tick = now

    if (now - last_render) < 0.03:
        time.sleep(0.005)
        continue
    last_render = now

    _, duration, primary_rgb, active_rgb = _current_mode()
    done = elapsed_s >= duration

    if done:
        running = False
        pulse = 0.35 + 0.65 * (0.5 + 0.5 * math.sin(now * 5.0))
        g = int(245 * pulse)
        b = int(115 * pulse)
        keybow.set_all(20, g, b)
        continue

    progress = min(1.0, elapsed_s / duration) * 16.0
    filled = int(progress)
    frac = progress - filled
    breath = 0.45 + 0.55 * (0.5 + 0.5 * math.sin(now * (6.0 if running else 2.2)))

    for slot, hw_idx in enumerate(PROGRESS_ORDER_HW):
        if slot < filled:
            r, g, b = primary_rgb
        elif slot == filled:
            scale = 0.35 + 0.65 * max(frac, breath if running else 0.55)
            r = int(active_rgb[0] * scale)
            g = int(active_rgb[1] * scale)
            b = int(active_rgb[2] * scale)
        else:
            # Soft ambient dim glow for remaining segments
            r = primary_rgb[0] // 14
            g = primary_rgb[1] // 14
            b = primary_rgb[2] // 14

        # Subtle corner status indicator when paused
        if not running and hw_idx == 0:
            r, g, b = (40, 220, 95)
        elif not running and hw_idx == 3:
            r, g, b = (220, 65, 65)
        elif not running and hw_idx == 12:
            r, g, b = (90, 145, 255)

        keys[hw_idx].set_led(r, g, b)
