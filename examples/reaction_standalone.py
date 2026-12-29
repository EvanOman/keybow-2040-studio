"""Reaction Standalone — Computer-free reflex light game on Pimoroni Keybow 2040.

How to play:
  - A bright golden-cyan target key lights up on the 4x4 grid.
  - Press the lit target key to score a point (bottom keys fill green as your score bar).
  - Pressing a wrong key flashes brief coral-red.
  - Score 8 hits to trigger a rainbow victory burst and start a faster round!
"""

import time

from pmk import PMK, hsv_to_rgb
from pmk.platform.keybow2040 import Keybow2040 as Hardware

keybow = PMK(Hardware())
keys = keybow.keys

TARGET_SCORE = 8
CELEBRATION_S = 1.6

rng_state = 0x5A17C0DE


def _next_rand():
    global rng_state
    x = rng_state
    x ^= (x << 13) & 0xFFFFFFFF
    x ^= (x >> 17) & 0xFFFFFFFF
    x ^= (x << 5) & 0xFFFFFFFF
    rng_state = x or 0x12345678
    return rng_state


def _pick_next_target(prev_target):
    candidate = _next_rand() % 16
    if candidate == prev_target:
        candidate = (candidate + 5) % 16
    return candidate


score = 0
target_key = _pick_next_target(-1)
hit_flash_until = 0.0
miss_key = -1
miss_flash_until = 0.0
celebrate_until = 0.0
last_render = 0.0


def _handle_press(key):
    global score, target_key, hit_flash_until, miss_key, miss_flash_until, celebrate_until
    now = time.monotonic()
    if now < celebrate_until:
        return

    if key.number == target_key:
        score += 1
        hit_flash_until = now + 0.18
        if score >= TARGET_SCORE:
            celebrate_until = now + CELEBRATION_S
            score = 0
        target_key = _pick_next_target(target_key)
    else:
        miss_key = key.number
        miss_flash_until = now + 0.25


for key in keys:
    keybow.on_press(key, _handle_press)

while True:
    keybow.update()
    now = time.monotonic()
    if (now - last_render) < 0.025:
        time.sleep(0.005)
        continue
    last_render = now

    if now < celebrate_until:
        phase = (now * 1.4) % 1.0
        for idx, key in enumerate(keys):
            hue = (phase + idx / 16.0) % 1.0
            key.set_led(*hsv_to_rgb(hue, 1.0, 0.85))
        continue

    for idx, key in enumerate(keys):
        if idx == target_key:
            # Bright high-contrast gold-cyan beacon for the active target
            key.set_led(255, 225, 45)
        elif idx == miss_key and now < miss_flash_until:
            key.set_led(255, 42, 42)
        elif idx < score:
            # Score progress dots in vibrant green
            key.set_led(32, 230, 95)
        elif now < hit_flash_until:
            key.set_led(28, 70, 52)
        else:
            # Gentle dark-indigo ambient pad glow so key grid stays visible
            key.set_led(10, 14, 30)
