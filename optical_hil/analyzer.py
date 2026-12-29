"""Multi-frame robust optical extractor, 3-channel comparator, and root-cause diagnosis engine.

Enforces strict optical honesty and anti-false-pass invariants:
- Discards initial settle/rolling-shutter transition frames before sampling.
- Uses multi-frame trimmed medians, relative luminance, hue/chroma tolerances,
  saturation/clipping detection, and explicit per-key confidence scores.
- Independently evaluates (1) USB protocol / diag readback, (2) reference emulator
  expected RGB, and (3) camera observed optical output.
- USB ACK PASS + dark physical LED ALWAYS yields overall FAIL (never PASS!).
- Missing camera, unplugged board, sub-FPS step violation, or full sensor saturation
  ALWAYS yields UNKNOWN or SKIPPED (never PASS!).
"""

from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field
from typing import Any, Sequence

from . import RGBTuple, hw_index_to_ui_index, rotate_coord, ui_index_to_hw_index
from .calibration import CalibrationProfile
from .camera import CameraFrame

Verdict = str  # "PASS" | "FAIL" | "WARN" | "UNKNOWN" | "SKIPPED"


def relative_luminance(rgb: Sequence[float]) -> float:
    """Compute Rec.709 relative luminance in 0..255 scale."""
    return 0.2126 * float(rgb[0]) + 0.7152 * float(rgb[1]) + 0.0722 * float(rgb[2])


def rgb_to_hsv_deg(rgb: Sequence[float]) -> tuple[float, float, float]:
    """Return (hue_deg 0..360, saturation 0..1, value 0..1)."""
    r = max(0.0, min(1.0, float(rgb[0]) / 255.0))
    g = max(0.0, min(1.0, float(rgb[1]) / 255.0))
    b = max(0.0, min(1.0, float(rgb[2]) / 255.0))
    mx = max(r, g, b)
    mn = min(r, g, b)
    df = mx - mn
    if df < 1e-6:
        h = 0.0
    elif mx == r:
        h = (60.0 * ((g - b) / df) + 360.0) % 360.0
    elif mx == g:
        h = (60.0 * ((b - r) / df) + 120.0) % 360.0
    else:
        h = (60.0 * ((r - g) / df) + 240.0) % 360.0
    s = 0.0 if mx < 1e-6 else df / mx
    return h, s, mx


def circular_hue_diff_deg(h1: float, h2: float) -> float:
    """Shortest angular distance in degrees [0..180]."""
    diff = abs(h1 - h2) % 360.0
    return 360.0 - diff if diff > 180.0 else diff


def _trimmed_median(values: Sequence[float]) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    if len(s) >= 5:
        s = s[1:-1]
    return float(statistics.median(s))


@dataclass
class KeyOpticalSample:
    """Robust multi-frame optical measurement for one key."""

    ui_index: int
    hw_index: int
    raw_rgb: tuple[float, float, float]
    calibrated_rgb: tuple[float, float, float]
    luminance: float
    clipped_fraction: float
    temporal_std: float
    confidence: float


@dataclass
class OpticalObservation:
    """Per-step multi-frame optical extraction across all 16 keys."""

    retained_frame_count: int
    discarded_settle_count: int
    keys_by_ui: list[KeyOpticalSample]
    mean_luminance: float
    mean_temporal_std: float
    saturated_key_count: int
    mean_confidence: float

    def by_hw(self) -> list[KeyOpticalSample]:
        out: list[KeyOpticalSample | None] = [None] * 16
        for k in self.keys_by_ui:
            out[k.hw_index] = k
        return [x for x in out if x is not None]


def extract_optical_observation(
    frames: Sequence[CameraFrame],
    calibration: CalibrationProfile,
    settle_frames: int = 2,
) -> OpticalObservation:
    """Discard rolling-shutter settle frames and extract trimmed-median per-key RGB."""
    discarded = min(len(frames), max(0, settle_frames))
    retained = list(frames[discarded:]) if len(frames) > discarded else list(frames)

    if not retained:
        empty = [
            KeyOpticalSample(
                ui_index=i,
                hw_index=calibration.key_rois[i].hw_index,
                raw_rgb=(0.0, 0.0, 0.0),
                calibrated_rgb=(0.0, 0.0, 0.0),
                luminance=0.0,
                clipped_fraction=0.0,
                temporal_std=0.0,
                confidence=0.0,
            )
            for i in range(16)
        ]
        return OpticalObservation(
            retained_frame_count=0,
            discarded_settle_count=discarded,
            keys_by_ui=empty,
            mean_luminance=0.0,
            mean_temporal_std=0.0,
            saturated_key_count=0,
            mean_confidence=0.0,
        )

    samples: list[KeyOpticalSample] = []
    for ui_idx in range(16):
        roi = calibration.key_rois[ui_idx]
        rs: list[float] = []
        gs: list[float] = []
        bs: list[float] = []
        lums: list[float] = []
        clips: list[float] = []

        for frame in retained:
            ox, oy = frame.roi_origin
            local_roi = roi.shifted(ox, oy) if frame.cropped_to_roi else roi
            st = frame.rgb_image.sample_box_stats(local_roi.bbox_px)
            med = st["medianRgb"]
            r, g, b = float(med[0]), float(med[1]), float(med[2])  # type: ignore[index]
            rs.append(r)
            gs.append(g)
            bs.append(b)
            lums.append(relative_luminance((r, g, b)))
            clips.append(float(st["clippedFraction"]))  # type: ignore[arg-type]

        raw_rgb = (_trimmed_median(rs), _trimmed_median(gs), _trimmed_median(bs))
        cal_rgb = calibration.photometry.apply_to_ui_key(ui_idx, raw_rgb)
        cal_lum = relative_luminance(cal_rgb)
        clip_frac = sum(clips) / len(clips)
        temp_std = statistics.pstdev(lums) if len(lums) >= 2 else 0.0

        # Confidence degrades with clipping, low frame count, or unlocked exposure
        conf = 1.0
        if len(retained) < 4:
            conf -= 0.15
        if clip_frac > 0.20:
            conf -= min(0.65, clip_frac * 0.8)
        if not calibration.timing.exposure_locked:
            conf -= 0.10
        conf = max(0.0, min(1.0, conf))

        samples.append(
            KeyOpticalSample(
                ui_index=ui_idx,
                hw_index=roi.hw_index,
                raw_rgb=raw_rgb,
                calibrated_rgb=cal_rgb,
                luminance=cal_lum,
                clipped_fraction=clip_frac,
                temporal_std=temp_std,
                confidence=conf,
            )
        )

    saturated_count = sum(1 for s in samples if s.clipped_fraction >= 0.70)
    mean_lum = sum(s.luminance for s in samples) / 16.0
    mean_tstd = sum(s.temporal_std for s in samples) / 16.0
    mean_conf = sum(s.confidence for s in samples) / 16.0

    return OpticalObservation(
        retained_frame_count=len(retained),
        discarded_settle_count=discarded,
        keys_by_ui=samples,
        mean_luminance=mean_lum,
        mean_temporal_std=mean_tstd,
        saturated_key_count=saturated_count,
        mean_confidence=mean_conf,
    )


@dataclass
class KeyComparison:
    """Per-key comparison between expected emulator RGB and observed calibrated optical RGB."""

    ui_index: int
    hw_index: int
    expected_rgb: RGBTuple
    observed_rgb: tuple[float, float, float]
    expected_lum: float
    observed_lum: float
    rgb_delta: float
    hue_error_deg: float | None
    clipped_fraction: float
    confidence: float
    verdict: Verdict
    issue: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "uiIndex": self.ui_index,
            "hwIndex": self.hw_index,
            "expectedRgb": list(self.expected_rgb),
            "observedRgb": [round(c, 1) for c in self.observed_rgb],
            "expectedLum": round(self.expected_lum, 1),
            "observedLum": round(self.observed_lum, 1),
            "rgbDelta": round(self.rgb_delta, 1),
            "hueErrorDeg": round(self.hue_error_deg, 1) if self.hue_error_deg is not None else None,
            "clippedFraction": round(self.clipped_fraction, 3),
            "confidence": round(self.confidence, 3),
            "verdict": self.verdict,
            "issue": self.issue,
        }


def _color_distance(a: Sequence[float], b: Sequence[float]) -> float:
    return math.sqrt(
        (float(a[0]) - float(b[0])) ** 2
        + (float(a[1]) - float(b[1])) ** 2
        + (float(a[2]) - float(b[2])) ** 2
    )


def _grid_error_for_rotation(
    expected_ui: Sequence[RGBTuple],
    observed_ui: Sequence[tuple[float, float, float]],
    rot_deg: int,
) -> float:
    """Compute mean RGB distance if expected UI grid is rotated clockwise by ``rot_deg``."""
    total = 0.0
    for ui in range(16):
        r, c = ui // 4, ui % 4
        rr, cc = rotate_coord(r, c, rot_deg)
        rot_ui = rr * 4 + cc
        total += _color_distance(expected_ui[ui], observed_ui[rot_ui])
    return total / 16.0


def _grid_error_for_channel_perm(
    expected_ui: Sequence[RGBTuple],
    observed_ui: Sequence[tuple[float, float, float]],
    perm: tuple[int, int, int],
) -> float:
    total = 0.0
    for exp, obs in zip(expected_ui, observed_ui):
        permuted_exp = (exp[perm[0]], exp[perm[1]], exp[perm[2]])
        total += _color_distance(permuted_exp, obs)
    return total / 16.0


def diagnose_optical_mismatch(
    expected_ui: Sequence[RGBTuple],
    observed_ui: Sequence[tuple[float, float, float]],
    key_comparisons: Sequence[KeyComparison],
    usb_verdict: Verdict,
    calibration: CalibrationProfile,
) -> tuple[list[str], list[dict[str, Any]]]:
    """Infer concrete root causes and calibration/emulator improvement suggestions."""
    diagnoses: list[str] = []
    suggestions: list[dict[str, Any]] = []

    base_err = sum(_color_distance(e, o) for e, o in zip(expected_ui, observed_ui)) / 16.0

    # 1. Check for board rotation mismatch (90/180/270 deg)
    has_spatial_variation = len(set(expected_ui)) > 1
    if has_spatial_variation and base_err > 35.0:
        best_rot = 0
        best_rot_err = base_err
        for rot in (90, 180, 270):
            err = _grid_error_for_rotation(expected_ui, observed_ui, rot)
            if err < best_rot_err:
                best_rot_err = err
                best_rot = rot
        if best_rot != 0 and best_rot_err < base_err * 0.55 and best_rot_err < 40.0:
            diagnoses.append(
                f"Board appears rotated {best_rot}° clockwise relative to calibration "
                f"(mean RGB error drops from {base_err:.1f} to {best_rot_err:.1f}) — "
                "re-run calibration or verify physical USB-C cable orientation."
            )
            suggestions.append(
                {
                    "kind": "geometry_rotation",
                    "suggestedRotationDeltaDeg": best_rot,
                    "errorReduction": round(base_err - best_rot_err, 1),
                }
            )

    # 2. Check for RGB channel swap (e.g. R/G or R/B swapped)
    has_chromatic_keys = any(
        max(rgb) - min(rgb) > 40 for rgb in expected_ui
    )
    if has_chromatic_keys and base_err > 40.0:
        channel_names = ("R", "G", "B")
        perms = (
            (1, 0, 2),
            (2, 1, 0),
            (0, 2, 1),
            (1, 2, 0),
            (2, 0, 1),
        )
        best_perm = None
        best_perm_err = base_err
        for perm in perms:
            err = _grid_error_for_channel_perm(expected_ui, observed_ui, perm)
            if err < best_perm_err:
                best_perm_err = err
                best_perm = perm
        if best_perm is not None and best_perm_err < base_err * 0.45 and best_perm_err < 45.0:
            label = "/".join(channel_names[i] for i in best_perm)
            diagnoses.append(
                f"RGB channel swap detected: observed camera output matches ({label}) instead of (R/G/B) "
                f"(mean RGB error drops from {base_err:.1f} to {best_perm_err:.1f}) — "
                "check IS31FL3731 color channel order or pixelrgb argument order."
            )
            suggestions.append(
                {
                    "kind": "channel_mapping",
                    "observedChannelOrder": list(best_perm),
                }
            )

    # 3. Check for dead LED(s) (USB ACK succeeded, expected lit key is dark!)
    dead_keys = [k for k in key_comparisons if k.issue == "expected_lit_but_dark"]
    if dead_keys and not any("rotated" in d for d in diagnoses):
        for dk in dead_keys[:4]:
            prefix = "USB ACK succeeded but " if usb_verdict == "PASS" else ""
            diagnoses.append(
                f"{prefix}optical key SW{dk.hw_index} (UI #{dk.ui_index}) remained dark "
                f"(expected lum={dk.expected_lum:.0f}, observed lum={dk.observed_lum:.0f}) — "
                "check IS31FL3731 enable bit, LED hardware, or key ROI mask."
            )
        if len(dead_keys) > 4:
            diagnoses.append(f"...and {len(dead_keys) - 4} additional dark optical key(s).")

    # 4. Check for systematic luminance scale / gamma offset drift
    lit_ratios = [
        k.observed_lum / k.expected_lum
        for k in key_comparisons
        if k.expected_lum >= 45.0 and k.observed_lum >= 12.0
    ]
    if len(lit_ratios) >= 4 and not dead_keys:
        med_ratio = float(statistics.median(lit_ratios))
        if med_ratio < 0.78 or med_ratio > 1.24:
            diagnoses.append(
                f"Calibration luminance gain/gamma drift detected (median observed/expected ratio={med_ratio:.2f}) — "
                "suggest updating emulator brightness/gamma model or re-running photometric calibration."
            )
            suggestions.append(
                {
                    "kind": "luminance_gain_patch",
                    "medianObservedToExpectedRatio": round(med_ratio, 3),
                    "suggestedExposureScale": round(med_ratio, 3),
                }
            )

    # 5. Crosstalk warning if calibration crosstalk is elevated
    if calibration.photometry.crosstalk_ratio > 0.14:
        diagnoses.append(
            f"High optical neighbor crosstalk ({calibration.photometry.crosstalk_ratio:.2f}) — "
            "add a matte diffuser or increase ROI inset ratio."
        )

    return diagnoses, suggestions


def compare_static_optical_step(
    expected_hw_leds: Sequence[RGBTuple],
    observation: OpticalObservation,
    calibration: CalibrationProfile,
    usb_verdict: Verdict,
) -> dict[str, Any]:
    """Compare expected emulator RGB vs observed optical RGB with strict anti-false-pass rules."""
    if observation.retained_frame_count == 0:
        return {
            "opticalVerdict": "UNKNOWN",
            "overallVerdict": "FAIL" if usb_verdict == "FAIL" else "UNKNOWN",
            "reason": "no_camera_frames_captured",
            "keyComparisons": [],
            "diagnoses": ["Camera returned zero frames; cannot verify optical LED output."],
            "suggestions": [],
            "meanRgbDelta": None,
            "meanConfidence": 0.0,
        }

    # Anti-false-pass: full sensor saturation cannot prove colors!
    if observation.saturated_key_count >= 12:
        return {
            "opticalVerdict": "UNKNOWN",
            "overallVerdict": "FAIL" if usb_verdict == "FAIL" else "UNKNOWN",
            "reason": "sensor_saturation_clipping",
            "keyComparisons": [],
            "diagnoses": [
                f"Sensor clipping saturated {observation.saturated_key_count}/16 keys — "
                "reduce ambient lighting, lock lower webcam exposure, or lower LED brightness."
            ],
            "suggestions": [{"kind": "exposure_reduction", "reason": "saturated_sensor"}],
            "meanRgbDelta": None,
            "meanConfidence": round(observation.mean_confidence, 3),
        }

    # Map expected HW RGBs into UI order matching calibration rotation
    expected_ui: list[RGBTuple] = [(0, 0, 0)] * 16
    for ui_idx in range(16):
        hw_idx = calibration.key_rois[ui_idx].hw_index
        expected_ui[ui_idx] = expected_hw_leds[hw_idx]

    observed_ui = [k.calibrated_rgb for k in observation.keys_by_ui]

    # Dynamic dark bleed ceiling accounts for measured neighbor crosstalk
    max_expected_lum = max((relative_luminance(rgb) for rgb in expected_ui), default=0.0)
    dark_bleed_limit = max(24.0, max_expected_lum * (calibration.photometry.crosstalk_ratio + 0.10))

    key_comps: list[KeyComparison] = []
    fail_keys = 0
    warn_keys = 0

    for ui_idx in range(16):
        sample = observation.keys_by_ui[ui_idx]
        exp_rgb = expected_ui[ui_idx]
        obs_rgb = sample.calibrated_rgb
        exp_lum = relative_luminance(exp_rgb)
        obs_lum = sample.luminance
        rgb_delta = _color_distance(exp_rgb, obs_rgb)

        exp_h, exp_s, exp_v = rgb_to_hsv_deg(exp_rgb)
        obs_h, obs_s, obs_v = rgb_to_hsv_deg(obs_rgb)
        hue_err: float | None = None
        if exp_s >= 0.25 and exp_v >= 0.16 and obs_v >= 0.08:
            hue_err = circular_hue_diff_deg(exp_h, obs_h)

        verdict: Verdict = "PASS"
        issue = ""

        if exp_lum < 8.0:
            # Expected dark key
            if obs_lum > dark_bleed_limit + 22.0:
                verdict = "FAIL"
                issue = "expected_dark_but_lit"
            elif obs_lum > dark_bleed_limit:
                verdict = "WARN"
                issue = "elevated_dark_bleed"
        else:
            # Expected lit key
            lum_ratio = obs_lum / max(1.0, exp_lum)
            if obs_lum < max(10.0, exp_lum * 0.22):
                verdict = "FAIL"
                issue = "expected_lit_but_dark"
            elif hue_err is not None and hue_err > 34.0:
                verdict = "FAIL"
                issue = f"hue_mismatch_{hue_err:.0f}deg"
            elif lum_ratio < 0.55 or lum_ratio > 1.55:
                verdict = "FAIL"
                issue = f"luminance_ratio_{lum_ratio:.2f}"
            elif rgb_delta > 65.0:
                verdict = "FAIL"
                issue = "rgb_delta_exceeded"
            elif (hue_err is not None and hue_err > 20.0) or lum_ratio < 0.76 or lum_ratio > 1.26 or rgb_delta > 38.0:
                verdict = "WARN"
                issue = "photometric_drift"

        if verdict == "FAIL":
            fail_keys += 1
        elif verdict == "WARN":
            warn_keys += 1

        key_comps.append(
            KeyComparison(
                ui_index=ui_idx,
                hw_index=sample.hw_index,
                expected_rgb=exp_rgb,
                observed_rgb=obs_rgb,
                expected_lum=exp_lum,
                observed_lum=obs_lum,
                rgb_delta=rgb_delta,
                hue_error_deg=hue_err,
                clipped_fraction=sample.clipped_fraction,
                confidence=sample.confidence,
                verdict=verdict,
                issue=issue,
            )
        )

    if fail_keys > 0:
        optical_verdict: Verdict = "FAIL"
    elif warn_keys > 0:
        optical_verdict = "WARN"
    else:
        optical_verdict = "PASS"

    # Combine 3 channels strictly: USB PASS + Optical FAIL => overall FAIL!
    if usb_verdict == "FAIL" or optical_verdict == "FAIL":
        overall: Verdict = "FAIL"
    elif usb_verdict == "UNKNOWN" or optical_verdict == "UNKNOWN":
        overall = "UNKNOWN"
    elif usb_verdict == "WARN" or optical_verdict == "WARN":
        overall = "WARN"
    else:
        overall = "PASS"

    diagnoses, suggestions = diagnose_optical_mismatch(
        expected_ui=expected_ui,
        observed_ui=observed_ui,
        key_comparisons=key_comps,
        usb_verdict=usb_verdict,
        calibration=calibration,
    )

    mean_delta = sum(k.rgb_delta for k in key_comps) / 16.0
    return {
        "opticalVerdict": optical_verdict,
        "overallVerdict": overall,
        "reason": "ok" if optical_verdict == "PASS" else (key_comps[0].issue if fail_keys == 1 else optical_verdict.lower()),
        "failedKeyCount": fail_keys,
        "warnKeyCount": warn_keys,
        "meanRgbDelta": round(mean_delta, 2),
        "meanConfidence": round(observation.mean_confidence, 3),
        "keyComparisons": [k.to_dict() for k in key_comps],
        "diagnoses": diagnoses,
        "suggestions": suggestions,
    }


def evaluate_temporal_animation_step(
    observation: OpticalObservation,
    idle_mode: str,
    usb_verdict: Verdict,
) -> dict[str, Any]:
    """Verify animated idle modes produce real optical light AND temporal variance."""
    if observation.retained_frame_count < 3:
        return {
            "opticalVerdict": "UNKNOWN",
            "overallVerdict": "FAIL" if usb_verdict == "FAIL" else "UNKNOWN",
            "reason": "insufficient_frames_for_temporal_check",
            "meanLuminance": round(observation.mean_luminance, 2),
            "meanTemporalStd": round(observation.mean_temporal_std, 2),
            "diagnoses": ["Need >= 3 frames to evaluate idle animation temporal variance."],
            "suggestions": [],
        }

    if observation.saturated_key_count >= 12:
        return {
            "opticalVerdict": "UNKNOWN",
            "overallVerdict": "FAIL" if usb_verdict == "FAIL" else "UNKNOWN",
            "reason": "sensor_saturation_clipping",
            "meanLuminance": round(observation.mean_luminance, 2),
            "meanTemporalStd": round(observation.mean_temporal_std, 2),
            "diagnoses": ["Sensor saturated during idle animation; temporal variance unreadable."],
            "suggestions": [],
        }

    max_lum = max(k.luminance for k in observation.keys_by_ui)
    max_tstd = max(k.temporal_std for k in observation.keys_by_ui)
    diagnoses: list[str] = []

    if max_lum < 15.0:
        optical_verdict: Verdict = "FAIL"
        reason = "idle_animation_dark"
        diagnoses.append(
            f"Idle mode '{idle_mode}' produced near-dark optical output (max key lum={max_lum:.1f})."
        )
    elif max_tstd < 2.5:
        optical_verdict = "FAIL"
        reason = "idle_animation_frozen"
        diagnoses.append(
            f"Idle mode '{idle_mode}' showed no temporal optical change across frames (max std={max_tstd:.2f})."
        )
    else:
        optical_verdict = "PASS"
        reason = "ok"

    overall: Verdict = "FAIL" if (usb_verdict == "FAIL" or optical_verdict == "FAIL") else optical_verdict
    return {
        "opticalVerdict": optical_verdict,
        "overallVerdict": overall,
        "reason": reason,
        "meanLuminance": round(observation.mean_luminance, 2),
        "maxLuminance": round(max_lum, 2),
        "meanTemporalStd": round(observation.mean_temporal_std, 2),
        "maxTemporalStd": round(max_tstd, 2),
        "meanConfidence": round(observation.mean_confidence, 3),
        "diagnoses": diagnoses,
        "suggestions": [],
    }
