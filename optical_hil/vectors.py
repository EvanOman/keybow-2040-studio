"""Deterministic multi-step test vectors for standard and held-out generalization suites.

The ``standard`` suite exercises every documented Keybow 2040 Studio firmware command,
boundary value, error-resilience path, and anti-false-pass sub-FPS timing guard.
The ``holdout`` suite uses distinct secondary/pastel/dimmed color patterns NEVER seen
during calibration fitting so closed-loop emulator improvements can be evaluated
without overfitting.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from . import RGBTuple, encode_hw_frame_hex, ui_index_to_hw_index


@dataclass(frozen=True)
class OpticalVector:
    """Single deterministic verification step in an optical HIL suite."""

    vector_id: str
    suite: str  # "standard" | "holdout"
    command_category: str
    description: str
    commands: tuple[str, ...]  # Raw NDJSON lines to send in order
    verification_mode: str  # "protocol_only" | "static_optical" | "brightness_sweep" | "temporal_animation" | "error_resilience" | "sub_fps_guard"
    step_duration_ms: int = 320
    expect_reply_types: tuple[str, ...] = ()
    metadata: dict[str, Any] = field(default_factory=dict)


def _cmd_json(obj: dict[str, Any]) -> str:
    import json

    return json.dumps(obj, separators=(",", ":"))


def _ui_grid_to_hw_hex(ui_colors: list[RGBTuple]) -> str:
    hw_leds: list[RGBTuple] = [(0, 0, 0)] * 16
    for ui_idx, rgb in enumerate(ui_colors):
        hw_leds[ui_index_to_hw_index(ui_idx, 0)] = rgb
    return encode_hw_frame_hex(hw_leds)


def _hsv_rgb(h: float, s: float, v: float) -> RGBTuple:
    h = h % 1.0
    i = int(h * 6.0)
    f = h * 6.0 - i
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
    return (int(round(r * 255)), int(round(g * 255)), int(round(b * 255)))


def build_standard_vectors(min_safe_step_ms: int = 300) -> list[OpticalVector]:
    """Build complete standard command-coverage suite (scaled safely to measured FPS)."""
    safe_ms = max(300, int(min_safe_step_ms))
    vectors: list[OpticalVector] = [
        # 1. Protocol handshake & ping & diag
        OpticalVector(
            vector_id="std_hello",
            suite="standard",
            command_category="cmd_hello",
            description="Handshake hello v1 and verify board/keys/fw/caps + initial state reply",
            commands=(_cmd_json({"t": "hello", "v": 1}),),
            verification_mode="protocol_only",
            step_duration_ms=safe_ms,
            expect_reply_types=("hello",),
        ),
        OpticalVector(
            vector_id="std_ping",
            suite="standard",
            command_category="cmd_ping",
            description="Ping/pong round-trip with matching id and monotonic ticks_ms",
            commands=(
                _cmd_json({"t": "ping", "id": 101}),
                _cmd_json({"t": "ping", "id": 102}),
            ),
            verification_mode="protocol_only",
            step_duration_ms=safe_ms,
            expect_reply_types=("pong",),
        ),
        OpticalVector(
            vector_id="std_diag",
            suite="standard",
            command_category="cmd_diag",
            description="Diagnostic readback verifying frameHash and explicit opticalVerified=false",
            commands=(
                _cmd_json({"t": "bright", "v": 100}),
                _cmd_json({"t": "all", "r": 0, "g": 0, "b": 0}),
                _cmd_json({"t": "diag"}),
            ),
            verification_mode="protocol_only",
            step_duration_ms=safe_ms,
            expect_reply_types=("diag",),
        ),
        # 2. `all` solid fills: black, R, G, B, W, mid-grey
        OpticalVector(
            vector_id="std_all_black",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs off (0,0,0) dark floor verification",
            commands=(
                _cmd_json({"t": "bright", "v": 100}),
                _cmd_json({"t": "all", "r": 0, "g": 0, "b": 0}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="std_all_red",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs primary Red (220,0,0)",
            commands=(_cmd_json({"t": "all", "r": 220, "g": 0, "b": 0}),),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="std_all_green",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs primary Green (0,220,0)",
            commands=(_cmd_json({"t": "all", "r": 0, "g": 220, "b": 0}),),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="std_all_blue",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs primary Blue (0,0,220)",
            commands=(_cmd_json({"t": "all", "r": 0, "g": 0, "b": 220}),),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="std_all_white",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs neutral White (210,210,210)",
            commands=(_cmd_json({"t": "all", "r": 210, "g": 210, "b": 210}),),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="std_all_midgrey",
            suite="standard",
            command_category="cmd_all",
            description="All 16 LEDs mid-grey (128,128,128)",
            commands=(_cmd_json({"t": "all", "r": 128, "g": 128, "b": 128}),),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
    ]

    # 3. Full 16-key spatial walk via `led` (SW0..SW15)
    walk_palette: tuple[RGBTuple, ...] = (
        (220, 40, 40),
        (40, 220, 60),
        (40, 90, 220),
        (220, 190, 30),
    )
    for hw_k in range(16):
        r, g, b = walk_palette[hw_k % len(walk_palette)]
        vectors.append(
            OpticalVector(
                vector_id=f"std_led_walk_sw{hw_k:02d}",
                suite="standard",
                command_category="cmd_led_walk",
                description=f"Spatial walk: single LED SW{hw_k} lit ({r},{g},{b}), all others off",
                commands=(
                    _cmd_json({"t": "all", "r": 0, "g": 0, "b": 0}),
                    _cmd_json({"t": "led", "k": hw_k, "r": r, "g": g, "b": b}),
                ),
                verification_mode="static_optical",
                step_duration_ms=safe_ms,
                metadata={"activeHwKey": hw_k},
            )
        )

    # 4. `frame` 96-hex batch uploads: checkerboard & rainbow gradient
    checker_ui: list[RGBTuple] = []
    for ui in range(16):
        row, col = ui // 4, ui % 4
        checker_ui.append((220, 180, 40) if (row + col) % 2 == 0 else (20, 90, 220))
    rainbow_ui: list[RGBTuple] = [_hsv_rgb(ui / 16.0, 0.90, 0.85) for ui in range(16)]

    vectors.extend(
        [
            OpticalVector(
                vector_id="std_frame_checkerboard",
                suite="standard",
                command_category="cmd_frame",
                description="96-hex frame upload: alternating warm gold & cobalt checkerboard",
                commands=(
                    _cmd_json({"t": "bright", "v": 100}),
                    _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(checker_ui)}),
                ),
                verification_mode="static_optical",
                step_duration_ms=safe_ms,
            ),
            OpticalVector(
                vector_id="std_frame_rainbow",
                suite="standard",
                command_category="cmd_frame",
                description="96-hex frame upload: 16-key full spectrum rainbow gradient",
                commands=(
                    _cmd_json({"t": "bright", "v": 100}),
                    _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(rainbow_ui)}),
                ),
                verification_mode="static_optical",
                step_duration_ms=safe_ms,
            ),
        ]
    )

    # 5. `bright` 0/25/50/75/100% monotonicity sweep
    for pct in (0, 25, 50, 75, 100):
        vectors.append(
            OpticalVector(
                vector_id=f"std_bright_{pct:03d}",
                suite="standard",
                command_category="cmd_bright",
                description=f"Brightness sweep at {pct}% on uniform neutral white (220,220,220)",
                commands=(
                    _cmd_json({"t": "all", "r": 220, "g": 220, "b": 220}),
                    _cmd_json({"t": "bright", "v": pct}),
                ),
                verification_mode="brightness_sweep",
                step_duration_ms=safe_ms,
                metadata={"brightnessPct": pct},
            )
        )

    # 6. `idle` modes: off, rainbow, sparkle, breathe
    vectors.extend(
        [
            OpticalVector(
                vector_id="std_idle_off",
                suite="standard",
                command_category="cmd_idle",
                description="Idle mode 'off': all LEDs remain dark with zero temporal variance",
                commands=(
                    _cmd_json({"t": "bright", "v": 100}),
                    _cmd_json({"t": "idle", "mode": "off"}),
                ),
                verification_mode="static_optical",
                step_duration_ms=safe_ms,
            ),
            OpticalVector(
                vector_id="std_idle_rainbow",
                suite="standard",
                command_category="cmd_idle",
                description="Idle mode 'rainbow': non-zero optical luminance and temporal variance",
                commands=(_cmd_json({"t": "idle", "mode": "rainbow"}),),
                verification_mode="temporal_animation",
                step_duration_ms=max(safe_ms, 500),
                metadata={"idleMode": "rainbow"},
            ),
            OpticalVector(
                vector_id="std_idle_sparkle",
                suite="standard",
                command_category="cmd_idle",
                description="Idle mode 'sparkle': dynamic pixel transitions across frames",
                commands=(_cmd_json({"t": "idle", "mode": "sparkle"}),),
                verification_mode="temporal_animation",
                step_duration_ms=max(safe_ms, 500),
                metadata={"idleMode": "sparkle"},
            ),
            OpticalVector(
                vector_id="std_idle_breathe",
                suite="standard",
                command_category="cmd_idle",
                description="Idle mode 'breathe': smooth brightness modulation across frames",
                commands=(_cmd_json({"t": "idle", "mode": "breathe"}),),
                verification_mode="temporal_animation",
                step_duration_ms=max(safe_ms, 500),
                metadata={"idleMode": "breathe"},
            ),
        ]
    )

    # 7. Malformed / out-of-range error resilience (non-destructive)
    vectors.append(
        OpticalVector(
            vector_id="std_error_resilience",
            suite="standard",
            command_category="cmd_error_resilience",
            description="Malformed JSON, k=99, invalid frame hex, unknown cmd return err without crashing",
            commands=(
                "{broken_json",
                _cmd_json({"t": "led", "k": 99, "r": 255, "g": 0, "b": 0}),
                _cmd_json({"t": "frame", "hex": "DEADBEEF"}),
                _cmd_json({"t": "nonexistent_cmd"}),
                _cmd_json({"t": "ping", "id": 999}),
            ),
            verification_mode="error_resilience",
            step_duration_ms=safe_ms,
            expect_reply_types=("err", "pong"),
        )
    )

    # 8. Sub-FPS aliasing anti-false-pass guard (deliberately faster than 4x frame interval!)
    vectors.append(
        OpticalVector(
            vector_id="std_sub_fps_pwm_guard",
            suite="standard",
            command_category="guard_sub_fps_aliasing",
            description="Sub-FPS 15ms flicker pattern (below camera Nyquist/4x interval) MUST be SKIPPED, never PASS",
            commands=(
                _cmd_json({"t": "all", "r": 220, "g": 0, "b": 0}),
                _cmd_json({"t": "all", "r": 0, "g": 0, "b": 220}),
            ),
            verification_mode="sub_fps_guard",
            step_duration_ms=15,  # Intentionally sub-frame at 30fps (~33.3ms)
        )
    )

    return vectors


def build_holdout_vectors(min_safe_step_ms: int = 300) -> list[OpticalVector]:
    """Build held-out generalization suite with multi-key patterns never used in calibration."""
    safe_ms = max(300, int(min_safe_step_ms))

    # Pattern 1: Diagonal CMY + warm amber cross
    diag_cmy_ui: list[RGBTuple] = []
    for ui in range(16):
        r, c = ui // 4, ui % 4
        if r == c:
            diag_cmy_ui.append((25, 210, 215))  # Cyan main diagonal
        elif r + c == 3:
            diag_cmy_ui.append((215, 35, 195))  # Magenta anti-diagonal
        elif (r + c) % 2 == 0:
            diag_cmy_ui.append((220, 175, 25))  # Warm amber
        else:
            diag_cmy_ui.append((0, 0, 0))  # Off contrast pockets

    # Pattern 2: Four non-primary pastel quadrants at 75% brightness
    quad_pastel_ui: list[RGBTuple] = []
    for ui in range(16):
        r, c = ui // 4, ui % 4
        if r < 2 and c < 2:
            quad_pastel_ui.append((225, 105, 95))  # Coral
        elif r < 2 and c >= 2:
            quad_pastel_ui.append((85, 215, 145))  # Mint
        elif r >= 2 and c < 2:
            quad_pastel_ui.append((110, 130, 230))  # Periwinkle
        else:
            quad_pastel_ui.append((230, 195, 75))  # Soft gold

    # Pattern 3: Alternating teal & violet checkerboard at 40% brightness
    teal_violet_ui: list[RGBTuple] = [
        (30, 195, 175) if ((ui // 4) + (ui % 4)) % 2 == 0 else (155, 55, 220)
        for ui in range(16)
    ]

    # Pattern 4: Secondary hues on the 4 corners only (dark 12-key interior)
    corners_sec_ui: list[RGBTuple] = [(0, 0, 0)] * 16
    corners_sec_ui[0] = (20, 210, 210)   # TL cyan
    corners_sec_ui[3] = (210, 30, 185)   # TR magenta
    corners_sec_ui[12] = (215, 200, 25)  # BL yellow
    corners_sec_ui[15] = (225, 100, 20)  # BR orange

    # Pattern 5: Smooth diagonal HSV gradient at 65% brightness
    diag_grad_ui: list[RGBTuple] = [
        _hsv_rgb(((ui // 4) * 0.14 + (ui % 4) * 0.11 + 0.07) % 1.0, 0.82, 0.85)
        for ui in range(16)
    ]

    return [
        OpticalVector(
            vector_id="holdout_diagonal_cmy",
            suite="holdout",
            command_category="holdout_generalization",
            description="Held-out: cyan/magenta diagonals with amber pockets and dark contrast cells",
            commands=(
                _cmd_json({"t": "bright", "v": 100}),
                _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(diag_cmy_ui)}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="holdout_quadrant_pastels_75",
            suite="holdout",
            command_category="holdout_generalization",
            description="Held-out: 4 pastel quadrants (coral/mint/periwinkle/gold) at 75% brightness",
            commands=(
                _cmd_json({"t": "bright", "v": 75}),
                _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(quad_pastel_ui)}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="holdout_checker_teal_violet_40",
            suite="holdout",
            command_category="holdout_generalization",
            description="Held-out: teal & violet checkerboard at 40% brightness (low-mid linearity test)",
            commands=(
                _cmd_json({"t": "bright", "v": 40}),
                _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(teal_violet_ui)}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="holdout_corners_secondary",
            suite="holdout",
            command_category="holdout_generalization",
            description="Held-out: secondary hues on 4 corners only with dark interior (orientation + crosstalk)",
            commands=(
                _cmd_json({"t": "bright", "v": 100}),
                _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(corners_sec_ui)}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
        OpticalVector(
            vector_id="holdout_diagonal_gradient_65",
            suite="holdout",
            command_category="holdout_generalization",
            description="Held-out: 16-key diagonal HSV gradient at 65% brightness via 96-hex frame",
            commands=(
                _cmd_json({"t": "bright", "v": 65}),
                _cmd_json({"t": "frame", "hex": _ui_grid_to_hw_hex(diag_grad_ui)}),
            ),
            verification_mode="static_optical",
            step_duration_ms=safe_ms,
        ),
    ]


def get_vectors_for_suite(suite: str, min_safe_step_ms: int = 300) -> list[OpticalVector]:
    """Return deterministic vector list for 'standard', 'holdout', or 'all'."""
    if suite == "standard":
        return build_standard_vectors(min_safe_step_ms)
    if suite == "holdout":
        return build_holdout_vectors(min_safe_step_ms)
    if suite == "all":
        return build_standard_vectors(min_safe_step_ms) + build_holdout_vectors(min_safe_step_ms)
    raise ValueError(f"Unknown suite {suite!r}; expected 'standard', 'holdout', or 'all'")
