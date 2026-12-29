"""Rainbow Wave — Smooth diagonal rainbow with tactile press flash for Keybow 2040.

Deploy directly as `code.py` on a Pimoroni Keybow 2040 with `pmk` and
`adafruit_is31fl3731` in `CIRCUITPY/lib/`, or preview offline with `keybow_emu`.
"""

import time

from pmk import PMK, hsv_to_rgb
from pmk.platform.keybow2040 import Keybow2040 as Hardware

keybow = PMK(Hardware())
keys = keybow.keys

FLASH_DURATION_S = 0.45
RIPPLE_DURATION_S = 0.30
FRAME_INTERVAL_S = 0.02

# Track per-key press flash timestamps
flash_until = [0.0] * 16
ripple_until = [0.0] * 16


def _trigger_flash(key):
    now = time.monotonic()
    idx = key.number
    flash_until[idx] = now + FLASH_DURATION_S
    kx, ky = idx % 4, idx // 4
    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        nx, ny = kx + dx, ky + dy
        if 0 <= nx < 4 and 0 <= ny < 4:
            neighbor = ny * 4 + nx
            ripple_until[neighbor] = max(ripple_until[neighbor], now + RIPPLE_DURATION_S)


for key in keys:
    keybow.on_press(key, _trigger_flash)

last_frame = 0.0

while True:
    keybow.update()
    now = time.monotonic()
    if (now - last_frame) < FRAME_INTERVAL_S:
        time.sleep(0.005)
        continue
    last_frame = now

    base_hue = (now * 0.22) % 1.0
    for idx, key in enumerate(keys):
        col = idx // 4
        row = 3 - (idx % 4)
        hue = (base_hue + (col * 0.09) + (row * 0.09)) % 1.0
        r, g, b = hsv_to_rgb(hue, 0.95, 0.65)

        if key.pressed or now < flash_until[idx]:
            # Crisp bright white flash decaying back into the rainbow
            rem = 1.0 if key.pressed else max(0.0, (flash_until[idx] - now) / FLASH_DURATION_S)
            r = int(r + (255 - r) * rem)
            g = int(g + (255 - g) * rem)
            b = int(b + (255 - b) * rem)
        elif now < ripple_until[idx]:
            boost = max(0.0, (ripple_until[idx] - now) / RIPPLE_DURATION_S) * 0.55
            r = min(255, int(r + (255 - r) * boost))
            g = min(255, int(g + (255 - g) * boost))
            b = min(255, int(b + (255 - b) * boost))

        key.set_led(r, g, b)
