"""Guided Calibration Wizard & Versioned Calibration Profile (``keybow-optical-cal/v1``).

Measures real camera effective FPS/jitter, detects board corners & orientation
via sequential corner LED beacon differential frames (or explicit corners),
enables strict ROI cropping immediately, and characterizes per-key dark floor,
color channel gain/offset, saturation headroom, and neighbor crosstalk.
"""

from __future__ import annotations

import json
import math
import statistics
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

from . import CORNER_HW_KEYS
from .camera import CameraFrame, CameraSource, CameraTimingStats
from .device import KeybowDeviceTransport
from .homography import (
    BBox,
    BoardROILayout,
    Homography,
    KeyROI,
    Point2D,
    build_board_roi_layout,
    detect_orientation_from_beacons,
)

CALIBRATION_FORMAT = "keybow-optical-cal/v1"
CALIBRATION_SCHEMA_VERSION = 1


@dataclass
class PhotometricProfile:
    """Per-channel photometric calibration parameters estimated from reference frames."""

    dark_floor_rgb: list[tuple[float, float, float]]  # 16 entries indexed by UI 0..15
    channel_gain: tuple[float, float, float]
    channel_offset: tuple[float, float, float]
    white_reference_rgb: tuple[float, float, float]
    mid50_ratio: float
    saturation_headroom: float
    crosstalk_ratio: float
    saturated_keys: list[int] = field(default_factory=list)

    def apply_to_ui_key(
        self,
        ui_index: int,
        raw_rgb: tuple[float, float, float],
    ) -> tuple[float, float, float]:
        """Convert raw camera RGB into calibrated 0..255 Keybow RGB estimate."""
        floor = self.dark_floor_rgb[ui_index]
        gr, gg, gb = self.channel_gain
        cr = max(0.0, min(255.0, (raw_rgb[0] - floor[0]) / max(0.15, gr)))
        cg = max(0.0, min(255.0, (raw_rgb[1] - floor[1]) / max(0.15, gg)))
        cb = max(0.0, min(255.0, (raw_rgb[2] - floor[2]) / max(0.15, gb)))
        return (cr, cg, cb)

    def to_dict(self) -> dict[str, Any]:
        return {
            "darkFloorRgb": [[round(c, 2) for c in rgb] for rgb in self.dark_floor_rgb],
            "channelGain": [round(v, 4) for v in self.channel_gain],
            "channelOffset": [round(v, 2) for v in self.channel_offset],
            "whiteReferenceRgb": [round(v, 2) for v in self.white_reference_rgb],
            "mid50Ratio": round(self.mid50_ratio, 4),
            "saturationHeadroom": round(self.saturation_headroom, 4),
            "crosstalkRatio": round(self.crosstalk_ratio, 4),
            "saturatedKeys": list(self.saturated_keys),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> PhotometricProfile:
        dark = [
            (float(rgb[0]), float(rgb[1]), float(rgb[2]))
            for rgb in data["darkFloorRgb"]
        ]
        cg = data["channelGain"]
        co = data["channelOffset"]
        wr = data["whiteReferenceRgb"]
        return cls(
            dark_floor_rgb=dark,
            channel_gain=(float(cg[0]), float(cg[1]), float(cg[2])),
            channel_offset=(float(co[0]), float(co[1]), float(co[2])),
            white_reference_rgb=(float(wr[0]), float(wr[1]), float(wr[2])),
            mid50_ratio=float(data["mid50Ratio"]),
            saturation_headroom=float(data["saturationHeadroom"]),
            crosstalk_ratio=float(data["crosstalkRatio"]),
            saturated_keys=[int(k) for k in data.get("saturatedKeys", [])],
        )


@dataclass
class CalibrationProfile:
    """Complete saved calibration profile for Keybow 2040 optical HIL verification."""

    schema_version: int
    format_name: str
    created_at_utc: str
    source_kind: str
    device_kind: str
    frame_width: int
    frame_height: int
    timing: CameraTimingStats
    min_safe_step_ms: int
    settle_frames: int
    capture_frames: int
    rotation_deg: int
    mirrored: bool
    corners_px: tuple[Point2D, Point2D, Point2D, Point2D]
    homography: Homography
    board_crop_bbox: BBox
    roi_inset_ratio: float
    key_rois: tuple[KeyROI, ...]
    photometry: PhotometricProfile
    valid: bool = True
    warnings: list[str] = field(default_factory=list)

    def to_roi_layout(self) -> BoardROILayout:
        return BoardROILayout(
            homography=self.homography,
            corners_px=self.corners_px,
            board_crop_bbox=self.board_crop_bbox,
            rotation_deg=self.rotation_deg,
            inset_ratio=self.roi_inset_ratio,
            key_rois=self.key_rois,
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "schemaVersion": self.schema_version,
            "format": self.format_name,
            "createdAtUtc": self.created_at_utc,
            "sourceKind": self.source_kind,
            "deviceKind": self.device_kind,
            "valid": self.valid,
            "warnings": list(self.warnings),
            "camera": {
                "frameWidth": self.frame_width,
                "frameHeight": self.frame_height,
                "timing": self.timing.to_dict(),
                "minSafeStepMs": self.min_safe_step_ms,
                "settleFrames": self.settle_frames,
                "captureFrames": self.capture_frames,
            },
            "geometry": {
                "rotationDeg": self.rotation_deg,
                "mirrored": self.mirrored,
                "cornersPx": [[round(x, 2), round(y, 2)] for x, y in self.corners_px],
                "homography": self.homography.to_list(),
                "boardCropBbox": list(self.board_crop_bbox),
                "roiInsetRatio": self.roi_inset_ratio,
                "keyRois": [roi.to_dict() for roi in self.key_rois],
            },
            "photometry": self.photometry.to_dict(),
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> CalibrationProfile:
        if int(data.get("schemaVersion", 0)) != CALIBRATION_SCHEMA_VERSION:
            raise ValueError(f"Unsupported calibration schemaVersion: {data.get('schemaVersion')}")
        if data.get("format") != CALIBRATION_FORMAT:
            raise ValueError(f"Unsupported calibration format: {data.get('format')}")
        cam = data["camera"]
        geo = data["geometry"]
        corners = tuple((float(p[0]), float(p[1])) for p in geo["cornersPx"])
        bbox_raw = geo["boardCropBbox"]
        return cls(
            schema_version=int(data["schemaVersion"]),
            format_name=str(data["format"]),
            created_at_utc=str(data["createdAtUtc"]),
            source_kind=str(data["sourceKind"]),
            device_kind=str(data.get("deviceKind", "unknown")),
            frame_width=int(cam["frameWidth"]),
            frame_height=int(cam["frameHeight"]),
            timing=CameraTimingStats.from_dict(cam["timing"]),
            min_safe_step_ms=int(cam["minSafeStepMs"]),
            settle_frames=int(cam["settleFrames"]),
            capture_frames=int(cam["captureFrames"]),
            rotation_deg=int(geo["rotationDeg"]),
            mirrored=bool(geo.get("mirrored", False)),
            corners_px=corners,  # type: ignore[arg-type]
            homography=Homography.from_list(geo["homography"]),
            board_crop_bbox=(int(bbox_raw[0]), int(bbox_raw[1]), int(bbox_raw[2]), int(bbox_raw[3])),
            roi_inset_ratio=float(geo["roiInsetRatio"]),
            key_rois=tuple(KeyROI.from_dict(r) for r in geo["keyRois"]),
            photometry=PhotometricProfile.from_dict(data["photometry"]),
            valid=bool(data.get("valid", True)),
            warnings=[str(w) for w in data.get("warnings", [])],
        )

    def save(self, path: str | Path) -> Path:
        out = Path(path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(self.to_dict(), indent=2) + "\n", encoding="utf-8")
        return out

    @classmethod
    def load(cls, path: str | Path) -> CalibrationProfile:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return cls.from_dict(data)


def _find_beacon_centroid(dark_frame: CameraFrame, lit_frame: CameraFrame) -> tuple[Point2D, float]:
    """Find bright LED beacon centroid from differential luminance ``max(0, lit - dark)``."""
    w = min(dark_frame.width, lit_frame.width)
    h = min(dark_frame.height, lit_frame.height)
    d_buf = dark_frame.rgb_image.data
    l_buf = lit_frame.rgb_image.data

    # Compute per-pixel luminance delta
    deltas: list[float] = [0.0] * (w * h)
    max_delta = 0.0
    for idx in range(w * h):
        p = idx * 3
        dlum = (
            0.2126 * max(0, l_buf[p] - d_buf[p])
            + 0.7152 * max(0, l_buf[p + 1] - d_buf[p + 1])
            + 0.0722 * max(0, l_buf[p + 2] - d_buf[p + 2])
        )
        deltas[idx] = dlum
        if dlum > max_delta:
            max_delta = dlum

    if max_delta < 20.0:
        raise ValueError(f"Beacon signal too weak (peak luminance delta={max_delta:.1f} < 20.0)")

    # Weighted centroid over pixels >= 60% of peak delta
    thresh = max(18.0, max_delta * 0.60)
    sum_w = 0.0
    sum_x = 0.0
    sum_y = 0.0
    for y in range(h):
        row_off = y * w
        for x in range(w):
            v = deltas[row_off + x]
            if v >= thresh:
                sum_w += v
                sum_x += x * v
                sum_y += y * v

    if sum_w <= 0.0:
        raise ValueError("Unable to locate beacon centroid above threshold")
    return (sum_x / sum_w, sum_y / sum_w), max_delta


def _capture_settled_frames(
    camera: CameraSource,
    settle_ms: float,
    settle_frames: int,
    capture_frames: int,
) -> list[CameraFrame]:
    camera.sleep_ms(settle_ms)
    for _ in range(max(0, settle_frames)):
        camera.read_frame()
    frames: list[CameraFrame] = []
    for _ in range(max(1, capture_frames)):
        f = camera.read_frame()
        if f is not None:
            frames.append(f)
    return frames


def _median_rgb_for_roi(frames: Sequence[CameraFrame], roi: KeyROI) -> tuple[tuple[float, float, float], float]:
    """Compute trimmed median RGB and average clipped fraction across frames for one key ROI."""
    rs: list[float] = []
    gs: list[float] = []
    bs: list[float] = []
    clips: list[float] = []
    for frame in frames:
        ox, oy = frame.roi_origin
        local_roi = roi.shifted(ox, oy) if frame.cropped_to_roi else roi
        stats = frame.rgb_image.sample_box_stats(local_roi.bbox_px)
        med = stats["medianRgb"]
        rs.append(float(med[0]))  # type: ignore[index]
        gs.append(float(med[1]))  # type: ignore[index]
        bs.append(float(med[2]))  # type: ignore[index]
        clips.append(float(stats["clippedFraction"]))  # type: ignore[arg-type]

    if not rs:
        return (0.0, 0.0, 0.0), 0.0
    return (
        float(statistics.median(rs)),
        float(statistics.median(gs)),
        float(statistics.median(bs)),
    ), sum(clips) / len(clips)


def run_calibration(
    camera: CameraSource,
    device: KeybowDeviceTransport,
    explicit_corners: Sequence[Point2D] | None = None,
    expected_rotation_deg: int = 0,
    timing_frames: int = 20,
    settle_frames: int = 2,
    capture_frames: int = 4,
    roi_inset_ratio: float = 0.22,
) -> CalibrationProfile:
    """Execute full guided calibration wizard and return a ``CalibrationProfile``."""
    warnings: list[str] = []

    if not camera.is_open:
        raise RuntimeError("Camera must be open before running calibration")
    if not device.is_connected:
        raise RuntimeError("Device must be connected before running calibration")

    # 1. Measure real effective FPS, jitter, and drops BEFORE setting safe step duration
    camera.set_roi_crop(None)
    timing = camera.measure_timing(num_frames=timing_frames)
    if timing.effective_fps <= 0.0 or timing.sample_count < 3:
        raise RuntimeError("Failed to measure camera frame timing — check camera stream")

    min_safe_step_ms = timing.min_safe_step_ms()
    if not timing.exposure_locked:
        warnings.append(
            "Camera auto-exposure could not be locked; photometric tolerances may drift on bright frames."
        )
    if timing.dropped_frames > 0:
        warnings.append(f"Detected {timing.dropped_frames} dropped camera frame(s) during timing probe.")

    # Reset board state to 100% brightness and all LEDs off
    device.send_command({"t": "bright", "v": 100})
    device.send_command({"t": "all", "r": 0, "g": 0, "b": 0})
    dark_full_frames = _capture_settled_frames(
        camera,
        settle_ms=min_safe_step_ms * 0.5,
        settle_frames=settle_frames,
        capture_frames=2,
    )
    if not dark_full_frames:
        raise RuntimeError("Camera returned no frames during dark baseline capture")
    dark_full = dark_full_frames[-1]
    frame_w, frame_h = dark_full.width, dark_full.height

    # 2. Detect 4 board corners and orientation from sequential corner LED beacons (or explicit corners)
    rotation_deg = expected_rotation_deg % 360
    mirrored = False
    if explicit_corners is not None:
        corners_px = tuple((float(p[0]), float(p[1])) for p in explicit_corners)
        if len(corners_px) != 4:
            raise ValueError("explicit_corners must contain 4 (x, y) tuples")
    else:
        beacon_centroids: dict[int, Point2D] = {}
        for hw_key in CORNER_HW_KEYS:
            device.send_command({"t": "all", "r": 0, "g": 0, "b": 0})
            device.send_command({"t": "led", "k": hw_key, "r": 220, "g": 220, "b": 220})
            lit_frames = _capture_settled_frames(
                camera,
                settle_ms=min_safe_step_ms * 0.5,
                settle_frames=settle_frames,
                capture_frames=2,
            )
            if not lit_frames:
                raise RuntimeError(f"Camera returned no frames during corner beacon SW{hw_key}")
            centroid, peak_delta = _find_beacon_centroid(dark_full, lit_frames[-1])
            beacon_centroids[hw_key] = centroid
            if peak_delta < 45.0:
                warnings.append(f"Weak corner beacon contrast on SW{hw_key} (delta={peak_delta:.1f}).")

        orientation = detect_orientation_from_beacons(beacon_centroids)
        rotation_deg = int(orientation["rotationDeg"])  # type: ignore[arg-type]
        mirrored = bool(orientation["mirrored"])
        corners_px = tuple(
            (float(p[0]), float(p[1]))
            for p in orientation["boardCornersPx"]  # type: ignore[index]
        )
        if mirrored:
            warnings.append(
                "Camera image appears horizontally mirrored (common on selfie webcams); "
                "disable webcam mirroring or flip mount for exact physical layout."
            )

    # 3. Build homography + 16 interior key ROIs and IMMEDIATELY enable privacy ROI crop!
    layout = build_board_roi_layout(
        corners_tl_tr_br_bl=corners_px,
        frame_width=frame_w,
        frame_height=frame_h,
        rotation_deg=rotation_deg,
        inset_ratio=roi_inset_ratio,
    )
    camera.set_roi_crop(layout.board_crop_bbox)

    # 4. Photometric calibration (strictly inside cropped Keybow ROI!)
    def sample_uniform_pattern(r: int, g: int, b: int) -> tuple[list[tuple[float, float, float]], list[float]]:
        device.send_command({"t": "all", "r": r, "g": g, "b": b})
        frames = _capture_settled_frames(
            camera,
            settle_ms=min_safe_step_ms * 0.5,
            settle_frames=settle_frames,
            capture_frames=capture_frames,
        )
        rgbs: list[tuple[float, float, float]] = []
        clips: list[float] = []
        for ui_idx in range(16):
            rgb, clip = _median_rgb_for_roi(frames, layout.key_rois[ui_idx])
            rgbs.append(rgb)
            clips.append(clip)
        return rgbs, clips

    ref_val = 220.0
    dark_rgbs, _ = sample_uniform_pattern(0, 0, 0)
    red_rgbs, red_clips = sample_uniform_pattern(220, 0, 0)
    green_rgbs, green_clips = sample_uniform_pattern(0, 220, 0)
    blue_rgbs, blue_clips = sample_uniform_pattern(0, 0, 220)
    white_rgbs, white_clips = sample_uniform_pattern(220, 220, 220)
    mid50_rgbs, _ = sample_uniform_pattern(128, 128, 128)

    # Estimate per-channel gain & dark offset
    r_gains = [(red_rgbs[i][0] - dark_rgbs[i][0]) / ref_val for i in range(16)]
    g_gains = [(green_rgbs[i][1] - dark_rgbs[i][1]) / ref_val for i in range(16)]
    b_gains = [(blue_rgbs[i][2] - dark_rgbs[i][2]) / ref_val for i in range(16)]

    gain_r = max(0.05, float(statistics.median(r_gains)))
    gain_g = max(0.05, float(statistics.median(g_gains)))
    gain_b = max(0.05, float(statistics.median(b_gains)))

    off_r = float(statistics.median(rgb[0] for rgb in dark_rgbs))
    off_g = float(statistics.median(rgb[1] for rgb in dark_rgbs))
    off_b = float(statistics.median(rgb[2] for rgb in dark_rgbs))

    white_med = (
        float(statistics.median(rgb[0] for rgb in white_rgbs)),
        float(statistics.median(rgb[1] for rgb in white_rgbs)),
        float(statistics.median(rgb[2] for rgb in white_rgbs)),
    )
    mid50_lums = [
        0.2126 * (mid50_rgbs[i][0] - dark_rgbs[i][0])
        + 0.7152 * (mid50_rgbs[i][1] - dark_rgbs[i][1])
        + 0.0722 * (mid50_rgbs[i][2] - dark_rgbs[i][2])
        for i in range(16)
    ]
    white_lums = [
        0.2126 * (white_rgbs[i][0] - dark_rgbs[i][0])
        + 0.7152 * (white_rgbs[i][1] - dark_rgbs[i][1])
        + 0.0722 * (white_rgbs[i][2] - dark_rgbs[i][2])
        for i in range(16)
    ]
    med_white_lum = float(statistics.median(white_lums))
    mid50_ratio = (
        float(statistics.median(mid50_lums)) / med_white_lum if med_white_lum > 5.0 else 0.0
    )

    # Saturation headroom: fraction of max white headroom remaining below 255
    saturated_keys = [
        i
        for i in range(16)
        if max(red_clips[i], green_clips[i], blue_clips[i], white_clips[i]) >= 0.5
    ]
    peak_white = max(white_med)
    saturation_headroom = max(0.0, (255.0 - peak_white) / 255.0)
    if saturated_keys:
        warnings.append(
            f"Sensor clipping detected on {len(saturated_keys)} key(s) during calibration; "
            "lower ambient light or reduce exposure/LED test brightness."
        )

    # 5. Neighbor crosstalk probe: light one interior key (UI index 5 -> row 1, col 1)
    probe_roi = layout.key_rois[5]
    device.send_command({"t": "all", "r": 0, "g": 0, "b": 0})
    device.send_command({"t": "led", "k": probe_roi.hw_index, "r": 220, "g": 220, "b": 220})
    ct_frames = _capture_settled_frames(
        camera,
        settle_ms=min_safe_step_ms * 0.5,
        settle_frames=settle_frames,
        capture_frames=capture_frames,
    )
    lit_rgb, _ = _median_rgb_for_roi(ct_frames, probe_roi)
    lit_sig = max(
        1.0,
        (lit_rgb[0] - dark_rgbs[5][0] + lit_rgb[1] - dark_rgbs[5][1] + lit_rgb[2] - dark_rgbs[5][2])
        / 3.0,
    )
    neighbor_sigs: list[float] = []
    for n_ui in (1, 9, 4, 6):  # Orthogonal neighbors of UI index 5
        n_rgb, _ = _median_rgb_for_roi(ct_frames, layout.key_rois[n_ui])
        sig = max(
            0.0,
            (
                (n_rgb[0] - dark_rgbs[n_ui][0])
                + (n_rgb[1] - dark_rgbs[n_ui][1])
                + (n_rgb[2] - dark_rgbs[n_ui][2])
            )
            / 3.0,
        )
        neighbor_sigs.append(sig)
    crosstalk_ratio = (sum(neighbor_sigs) / len(neighbor_sigs)) / lit_sig if neighbor_sigs else 0.0

    # Turn LEDs off cleanly at end of calibration
    device.send_command({"t": "all", "r": 0, "g": 0, "b": 0})

    valid = True
    if len(saturated_keys) >= 12 or med_white_lum < 15.0:
        valid = False
        warnings.append(
            "Calibration contrast invalid (either sensor fully saturated or LEDs too dim/occluded)."
        )

    photometry = PhotometricProfile(
        dark_floor_rgb=dark_rgbs,
        channel_gain=(gain_r, gain_g, gain_b),
        channel_offset=(off_r, off_g, off_b),
        white_reference_rgb=white_med,
        mid50_ratio=mid50_ratio,
        saturation_headroom=saturation_headroom,
        crosstalk_ratio=crosstalk_ratio,
        saturated_keys=saturated_keys,
    )

    return CalibrationProfile(
        schema_version=CALIBRATION_SCHEMA_VERSION,
        format_name=CALIBRATION_FORMAT,
        created_at_utc=datetime.now(timezone.utc).isoformat(timespec="seconds"),
        source_kind=camera.source_kind,
        device_kind=device.device_kind,
        frame_width=frame_w,
        frame_height=frame_h,
        timing=timing,
        min_safe_step_ms=min_safe_step_ms,
        settle_frames=settle_frames,
        capture_frames=capture_frames,
        rotation_deg=rotation_deg,
        mirrored=mirrored,
        corners_px=layout.corners_px,
        homography=layout.homography,
        board_crop_bbox=layout.board_crop_bbox,
        roi_inset_ratio=roi_inset_ratio,
        key_rois=layout.key_rois,
        photometry=photometry,
        valid=valid,
        warnings=warnings,
    )
