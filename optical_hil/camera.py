"""Privacy-first camera abstraction, timing benchmark, and realistic synthetic camera fixture.

Privacy & safety guarantees:
- ``OpenCVCameraSource`` REFUSES to open unless ``allow_camera=True`` is explicitly passed.
- ``save_full_frame`` defaults to ``False`` and is disabled by policy.
- Once a board ROI crop bbox is configured, every captured frame is cropped in-memory
  strictly to the Keybow 4x4 ROI rectangle before returning to callers.
- OpenCV (``cv2``) and NumPy are optional and lazily imported ONLY inside
  ``OpenCVCameraSource.open()`` so tests and synthetic fixtures run with zero extra deps.
"""

from __future__ import annotations

import math
import random
import statistics
import sys
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence

from . import RGBTuple, clamp_byte, ui_index_to_hw_index
from .homography import BBox, Homography, Point2D

try:
    from PIL import Image as PILImage  # type: ignore[import-not-found]

    HAS_PIL = True
except ImportError:
    PILImage = None  # type: ignore[assignment]
    HAS_PIL = False


@dataclass
class RGBImage:
    """Lightweight RGB image wrapper backed by raw RGB bytes (and convertible to/from PIL)."""

    width: int
    height: int
    data: bytes  # Row-major RGBRGB... length == width * height * 3

    def __post_init__(self) -> None:
        expected = self.width * self.height * 3
        if self.width <= 0 or self.height <= 0:
            raise ValueError(f"Invalid image dimensions: {self.width}x{self.height}")
        if len(self.data) != expected:
            raise ValueError(f"Expected {expected} RGB bytes, got {len(self.data)}")

    @classmethod
    def solid(cls, width: int, height: int, rgb: RGBTuple) -> RGBImage:
        px = bytes((clamp_byte(rgb[0]), clamp_byte(rgb[1]), clamp_byte(rgb[2])))
        return cls(width=width, height=height, data=px * (width * height))

    @classmethod
    def from_pil(cls, image: object) -> RGBImage:
        if not HAS_PIL:
            raise RuntimeError("Pillow is not installed")
        rgb_img = image.convert("RGB")  # type: ignore[attr-defined]
        w, h = rgb_img.size
        return cls(width=w, height=h, data=rgb_img.tobytes())

    def to_pil(self) -> object:
        if not HAS_PIL:
            raise RuntimeError("Pillow is not installed")
        return PILImage.frombytes("RGB", (self.width, self.height), self.data)

    def get_pixel(self, x: int, y: int) -> RGBTuple:
        idx = (y * self.width + x) * 3
        return (self.data[idx], self.data[idx + 1], self.data[idx + 2])

    def crop(self, bbox: BBox) -> RGBImage:
        """Crop to (x0, y0, x1, y1), clamping to image bounds."""
        x0 = max(0, min(self.width - 1, int(bbox[0])))
        y0 = max(0, min(self.height - 1, int(bbox[1])))
        x1 = max(x0 + 1, min(self.width, int(bbox[2])))
        y1 = max(y0 + 1, min(self.height, int(bbox[3])))
        row_stride = self.width * 3
        start_col = x0 * 3
        end_col = x1 * 3
        rows = [
            self.data[y * row_stride + start_col : y * row_stride + end_col]
            for y in range(y0, y1)
        ]
        return RGBImage(width=x1 - x0, height=y1 - y0, data=b"".join(rows))

    def sample_box_stats(self, bbox: BBox, clip_threshold: int = 252) -> dict[str, object]:
        """Compute per-channel mean, trimmed median, and clipping fraction inside bbox."""
        x0 = max(0, min(self.width - 1, int(bbox[0])))
        y0 = max(0, min(self.height - 1, int(bbox[1])))
        x1 = max(x0 + 1, min(self.width, int(bbox[2])))
        y1 = max(y0 + 1, min(self.height, int(bbox[3])))

        rs: list[int] = []
        gs: list[int] = []
        bs: list[int] = []
        clipped = 0
        row_stride = self.width * 3
        buf = self.data
        for y in range(y0, y1):
            base = y * row_stride + x0 * 3
            end = y * row_stride + x1 * 3
            for i in range(base, end, 3):
                r = buf[i]
                g = buf[i + 1]
                b = buf[i + 2]
                rs.append(r)
                gs.append(g)
                bs.append(b)
                if r >= clip_threshold or g >= clip_threshold or b >= clip_threshold:
                    clipped += 1

        count = len(rs)
        if count == 0:
            return {
                "meanRgb": (0.0, 0.0, 0.0),
                "medianRgb": (0.0, 0.0, 0.0),
                "clippedFraction": 0.0,
                "pixelCount": 0,
            }

        rs.sort()
        gs.sort()
        bs.sort()
        trim = count // 10
        sl = slice(trim, count - trim) if count >= 10 else slice(0, count)
        tr, tg, tb = rs[sl], gs[sl], bs[sl]
        med = (
            float(statistics.median(tr)),
            float(statistics.median(tg)),
            float(statistics.median(tb)),
        )
        mean = (
            sum(rs) / count,
            sum(gs) / count,
            sum(bs) / count,
        )
        return {
            "meanRgb": mean,
            "medianRgb": med,
            "clippedFraction": clipped / count,
            "pixelCount": count,
        }

    def save_png(self, path: str | Path) -> Path:
        out = Path(path)
        out.parent.mkdir(parents=True, exist_ok=True)
        if not HAS_PIL:
            raise RuntimeError("Pillow is required to save PNG images")
        self.to_pil().save(out, format="PNG")  # type: ignore[attr-defined]
        return out


@dataclass(frozen=True)
class CameraFrame:
    """Single camera capture frame with explicit provenance and ROI crop status."""

    timestamp_ms: float
    width: int
    height: int
    rgb_image: RGBImage
    source_kind: str  # "real_camera" | "synthetic_fixture"
    cropped_to_roi: bool = False
    roi_origin: tuple[int, int] = (0, 0)
    metadata: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class CameraTimingStats:
    """Measured camera timing stats — never assumed from nominal hardware specs."""

    effective_fps: float
    interval_p50_ms: float
    interval_p95_ms: float
    jitter_ms: float
    dropped_frames: int
    exposure_locked: bool
    sample_count: int

    def min_safe_step_ms(self) -> int:
        """Compute minimum optically resolvable step duration (>= 4 * frame_interval_ms, >= 250ms)."""
        worst_interval = max(self.interval_p50_ms, self.interval_p95_ms)
        if worst_interval <= 0:
            return 250
        return max(250, int(math.ceil(4.0 * worst_interval)))

    def to_dict(self) -> dict[str, object]:
        return {
            "effectiveFps": round(self.effective_fps, 2),
            "intervalP50Ms": round(self.interval_p50_ms, 2),
            "intervalP95Ms": round(self.interval_p95_ms, 2),
            "jitterMs": round(self.jitter_ms, 2),
            "droppedFrames": self.dropped_frames,
            "exposureLocked": self.exposure_locked,
            "sampleCount": self.sample_count,
            "minSafeStepMs": self.min_safe_step_ms(),
        }

    @classmethod
    def from_dict(cls, data: dict[str, object]) -> CameraTimingStats:
        return cls(
            effective_fps=float(data["effectiveFps"]),  # type: ignore[arg-type]
            interval_p50_ms=float(data["intervalP50Ms"]),  # type: ignore[arg-type]
            interval_p95_ms=float(data["intervalP95Ms"]),  # type: ignore[arg-type]
            jitter_ms=float(data["jitterMs"]),  # type: ignore[arg-type]
            dropped_frames=int(data["droppedFrames"]),  # type: ignore[arg-type]
            exposure_locked=bool(data["exposureLocked"]),
            sample_count=int(data.get("sampleCount", 0)),  # type: ignore[arg-type]
        )


def _percentile(sorted_vals: Sequence[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    pos = (pct / 100.0) * (len(sorted_vals) - 1)
    lo = int(math.floor(pos))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = pos - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


class CameraSource(ABC):
    """Abstract camera source interface supporting both real webcams and synthetic fixtures."""

    source_kind: str = "unknown"

    def __init__(self) -> None:
        self._roi_crop: BBox | None = None
        self._is_open = False
        self._exposure_locked = False

    @property
    def is_open(self) -> bool:
        return self._is_open

    @property
    def exposure_locked(self) -> bool:
        return self._exposure_locked

    @property
    def roi_crop(self) -> BBox | None:
        return self._roi_crop

    def set_roi_crop(self, bbox: BBox | None) -> None:
        """Restrict returned frames strictly to the Keybow 4x4 board ROI bounding box."""
        self._roi_crop = bbox

    @abstractmethod
    def open(self) -> None:
        """Open camera stream."""

    @abstractmethod
    def close(self) -> None:
        """Release camera cleanly."""

    @abstractmethod
    def read_frame(self) -> CameraFrame | None:
        """Read next frame, cropped strictly to ``roi_crop`` when set."""

    def sleep_ms(self, duration_ms: float) -> None:
        """Wait for duration_ms (real wall clock for real camera; virtual clock in synthetic)."""
        if duration_ms > 0:
            time.sleep(duration_ms / 1000.0)

    def measure_timing(self, num_frames: int = 24) -> CameraTimingStats:
        """Measure actual effective FPS, interval percentiles, jitter, and dropped frames."""
        if not self._is_open:
            raise RuntimeError("Camera must be open before measuring timing")

        timestamps: list[float] = []
        failed_reads = 0
        for _ in range(max(4, num_frames)):
            frame = self.read_frame()
            if frame is None:
                failed_reads += 1
                continue
            timestamps.append(frame.timestamp_ms)

        if len(timestamps) < 3:
            return CameraTimingStats(
                effective_fps=0.0,
                interval_p50_ms=0.0,
                interval_p95_ms=0.0,
                jitter_ms=0.0,
                dropped_frames=failed_reads,
                exposure_locked=self._exposure_locked,
                sample_count=len(timestamps),
            )

        intervals = [
            max(0.001, timestamps[i] - timestamps[i - 1]) for i in range(1, len(timestamps))
        ]
        intervals_sorted = sorted(intervals)
        p50 = _percentile(intervals_sorted, 50.0)
        p95 = _percentile(intervals_sorted, 95.0)
        total_ms = max(0.001, timestamps[-1] - timestamps[0])
        eff_fps = (len(intervals) * 1000.0) / total_ms
        jitter = statistics.pstdev(intervals) if len(intervals) >= 2 else 0.0
        # Count intervals exceeding 1.75x median as dropped frames
        dropped = failed_reads + sum(
            max(1, int(round(dt / p50)) - 1) for dt in intervals if p50 > 0 and dt > 1.75 * p50
        )

        return CameraTimingStats(
            effective_fps=eff_fps,
            interval_p50_ms=p50,
            interval_p95_ms=p95,
            jitter_ms=jitter,
            dropped_frames=dropped,
            exposure_locked=self._exposure_locked,
            sample_count=len(timestamps),
        )

    def __enter__(self) -> CameraSource:
        self.open()
        return self

    def __exit__(self, exc_type: object, exc: object, tb: object) -> None:
        self.close()


class OpenCVCameraSource(CameraSource):
    """Privacy-first real webcam source backed by optional OpenCV (AVFoundation on macOS)."""

    source_kind = "real_camera"

    def __init__(
        self,
        device_index: int = 0,
        allow_camera: bool = False,
        width: int = 1280,
        height: int = 720,
        lock_exposure: bool = True,
        save_full_frame: bool = False,
    ) -> None:
        super().__init__()
        self.device_index = int(device_index)
        self.allow_camera = bool(allow_camera)
        self.requested_width = int(width)
        self.requested_height = int(height)
        self.lock_exposure = bool(lock_exposure)
        # Hard privacy default: never persist full room/face frames
        self.save_full_frame = bool(save_full_frame)
        self._cap: object | None = None
        self._cv2: object | None = None
        self._white_balance_locked = False

    def open(self) -> None:
        if not self.allow_camera:
            raise PermissionError(
                "Real webcam capture is disabled by default for privacy. "
                "Pass --allow-camera (allow_camera=True) to explicitly authorize on-device capture."
            )

        try:
            import cv2  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError(
                "OpenCV (cv2) is not installed. Install optional optical dependencies with "
                "`pip install -e \".[optical]\"` or use `--synthetic` for offline verification."
            ) from exc

        self._cv2 = cv2
        backend = getattr(cv2, "CAP_AVFOUNDATION", None) if sys.platform == "darwin" else None
        cap = (
            cv2.VideoCapture(self.device_index, backend)
            if backend is not None
            else cv2.VideoCapture(self.device_index)
        )
        if not cap or not cap.isOpened():
            if cap is not None:
                cap.release()
            raise RuntimeError(
                f"Failed to open camera device {self.device_index}. "
                "On macOS, verify System Settings -> Privacy & Security -> Camera permission."
            )

        cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.requested_width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.requested_height)

        # Attempt manual exposure and white-balance lock; record honest outcome!
        exposure_locked = False
        wb_locked = False
        if self.lock_exposure:
            # OpenCV backends differ: 0.25 (V4L2/AVFoundation manual) or 1.0/0.0.
            # We attempt manual mode and check whether the property accepted a manual setting.
            before_ae = cap.get(cv2.CAP_PROP_AUTO_EXPOSURE)
            set_ok = bool(cap.set(cv2.CAP_PROP_AUTO_EXPOSURE, 0.25))
            after_ae = cap.get(cv2.CAP_PROP_AUTO_EXPOSURE)
            if set_ok and (abs(after_ae - 0.25) < 0.05 or after_ae != before_ae):
                exposure_locked = True
            else:
                set_ok2 = bool(cap.set(cv2.CAP_PROP_AUTO_EXPOSURE, 0.0))
                after_ae2 = cap.get(cv2.CAP_PROP_AUTO_EXPOSURE)
                if set_ok2 and after_ae2 == 0.0:
                    exposure_locked = True

            if hasattr(cv2, "CAP_PROP_AUTO_WB"):
                wb_ok = bool(cap.set(cv2.CAP_PROP_AUTO_WB, 0.0))
                wb_after = cap.get(cv2.CAP_PROP_AUTO_WB)
                wb_locked = wb_ok and wb_after == 0.0

        self._cap = cap
        self._exposure_locked = exposure_locked
        self._white_balance_locked = wb_locked
        self._is_open = True

    def close(self) -> None:
        if self._cap is not None:
            try:
                self._cap.release()  # type: ignore[attr-defined]
            finally:
                self._cap = None
        self._is_open = False

    def read_frame(self) -> CameraFrame | None:
        if not self._is_open or self._cap is None or self._cv2 is None:
            return None

        ok, bgr = self._cap.read()  # type: ignore[attr-defined]
        ts_ms = time.monotonic() * 1000.0
        if not ok or bgr is None:
            return None

        cv2 = self._cv2
        rgb_arr = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)  # type: ignore[attr-defined]
        h, w = int(rgb_arr.shape[0]), int(rgb_arr.shape[1])

        # Enforce on-device geometric crop IMMEDIATELY before leaving read_frame()
        cropped = False
        origin = (0, 0)
        if self._roi_crop is not None:
            x0 = max(0, min(w - 1, int(self._roi_crop[0])))
            y0 = max(0, min(h - 1, int(self._roi_crop[1])))
            x1 = max(x0 + 1, min(w, int(self._roi_crop[2])))
            y1 = max(y0 + 1, min(h, int(self._roi_crop[3])))
            rgb_arr = rgb_arr[y0:y1, x0:x1]
            h, w = int(rgb_arr.shape[0]), int(rgb_arr.shape[1])
            cropped = True
            origin = (x0, y0)

        rgb_img = RGBImage(width=w, height=h, data=rgb_arr.tobytes())
        return CameraFrame(
            timestamp_ms=ts_ms,
            width=w,
            height=h,
            rgb_image=rgb_img,
            source_kind=self.source_kind,
            cropped_to_roi=cropped,
            roi_origin=origin,
            metadata={
                "deviceIndex": self.device_index,
                "exposureLocked": self._exposure_locked,
                "whiteBalanceLocked": self._white_balance_locked,
                "saveFullFrame": False,
            },
        )


@dataclass
class SyntheticFaultConfig:
    """Injectable optical faults for anti-false-pass verification."""

    dead_leds: frozenset[int] = frozenset()
    channel_swap: tuple[int, int, int] | None = None  # e.g. (1, 0, 2) swaps R and G
    physical_rotation_deg: int = 0
    mirrored: bool = False
    disconnected: bool = False
    saturated_exposure: bool = False
    luminance_scale_drift: float = 1.0


class SyntheticCameraSource(CameraSource):
    """Realistic deterministic optical camera fixture for offline HIL verification.

    Models perspective quad warp, ambient light spill, white-balance color cast,
    per-key neighbor crosstalk, sensor noise, saturation clipping, effective FPS
    with jitter and rolling-shutter transition frames, plus injectable faults.
    """

    source_kind = "synthetic_fixture"

    def __init__(
        self,
        led_state_provider: Callable[[], Sequence[RGBTuple]],
        width: int = 320,
        height: int = 240,
        quad_corners: Sequence[Point2D] | None = None,
        effective_fps: float = 30.0,
        jitter_ms: float = 2.2,
        drop_rate: float = 0.0,
        rolling_shutter_frames: int = 1,
        ambient_rgb: RGBTuple = (10, 12, 14),
        wb_gain: tuple[float, float, float] = (0.94, 0.90, 0.86),
        crosstalk_ratio: float = 0.04,
        sensor_noise_std: float = 2.0,
        exposure_locked: bool = True,
        faults: SyntheticFaultConfig | None = None,
        seed: int = 42,
    ) -> None:
        super().__init__()
        self._led_provider = led_state_provider
        self.width = int(width)
        self.height = int(height)
        # Default realistic slightly-tilted perspective quad centered inside room frame
        self.quad_corners: tuple[Point2D, Point2D, Point2D, Point2D] = (
            tuple((float(p[0]), float(p[1])) for p in quad_corners)  # type: ignore[assignment]
            if quad_corners is not None
            else (
                (width * 0.24, height * 0.16),
                (width * 0.77, height * 0.19),
                (width * 0.81, height * 0.84),
                (width * 0.20, height * 0.81),
            )
        )
        self.effective_fps = max(1.0, float(effective_fps))
        self.jitter_ms = max(0.0, float(jitter_ms))
        self.drop_rate = max(0.0, min(0.5, float(drop_rate)))
        self.rolling_shutter_frames = max(0, int(rolling_shutter_frames))
        self.ambient_rgb = ambient_rgb
        self.wb_gain = wb_gain
        self.crosstalk_ratio = max(0.0, min(0.35, float(crosstalk_ratio)))
        self.sensor_noise_std = max(0.0, float(sensor_noise_std))
        self._exposure_locked = bool(exposure_locked)
        self.faults = faults or SyntheticFaultConfig()
        self._rng = random.Random(seed)

        self._virtual_clock_ms = 1000.0
        self._prev_leds: list[RGBTuple] = [(0, 0, 0)] * 16
        self._transition_remaining = 0

        # Precompute pixel-to-board LUT and fast Gaussian noise table for pure-Python rendering
        self._homography = Homography.from_unit_square_to_quad(self.quad_corners)
        self._inv_homography = self._homography.invert()
        self._pixel_lut = self._build_pixel_lut()
        self._noise_lut = [int(round(self._rng.gauss(0.0, self.sensor_noise_std))) for _ in range(4096)]
        self._frame_counter = 0

    def _build_pixel_lut(self) -> list[tuple[int, int]]:
        """Map each pixel index to (ui_cell_index or -1/-2, quantized glow weight 0..3)."""
        lut: list[tuple[int, int]] = [(-1, 0)] * (self.width * self.height)
        inv_h = self._inv_homography
        m = inv_h.matrix
        for y in range(self.height):
            row_off = y * self.width
            for x in range(self.width):
                w = m[2][0] * x + m[2][1] * y + m[2][2]
                if abs(w) < 1e-9:
                    continue
                u = (m[0][0] * x + m[0][1] * y + m[0][2]) / w
                v = (m[1][0] * x + m[1][1] * y + m[1][2]) / w
                if 0.0 <= u < 1.0 and 0.0 <= v < 1.0:
                    col = min(3, int(u * 4.0))
                    row = min(3, int(v * 4.0))
                    ui_idx = row * 4 + col
                    lu = u * 4.0 - col
                    lv = v * 4.0 - row
                    if 0.08 <= lu <= 0.92 and 0.08 <= lv <= 0.92:
                        dx = abs(lu - 0.5) * 2.0
                        dy = abs(lv - 0.5) * 2.0
                        falloff = max(0.78, 1.0 - 0.16 * (dx * dx + dy * dy))
                        q_idx = min(3, max(0, int(round((falloff - 0.78) / 0.22 * 3.0))))
                        lut[row_off + x] = (ui_idx, q_idx)
                    else:
                        lut[row_off + x] = (-2, 0)
        return lut

    def open(self) -> None:
        if self.faults.disconnected:
            self._is_open = False
            raise RuntimeError("Synthetic camera fault: camera disconnected")
        self._is_open = True

    def close(self) -> None:
        self._is_open = False

    def sleep_ms(self, duration_ms: float) -> None:
        """Advance synthetic virtual clock without slowing down unit tests."""
        if duration_ms > 0:
            self._virtual_clock_ms += duration_ms
            # Settling time allows rolling-shutter transition frames to clear
            frame_ms = 1000.0 / self.effective_fps
            passed_frames = int(duration_ms / frame_ms)
            if passed_frames > 0:
                self._transition_remaining = max(0, self._transition_remaining - passed_frames)

    def _compute_ui_optical_colors(self, hw_leds: Sequence[RGBTuple]) -> list[tuple[float, float, float]]:
        """Apply physical rotation, mirror, faults, crosstalk, WB gain, and ambient light."""
        rot = self.faults.physical_rotation_deg % 360
        ui_raw: list[tuple[float, float, float]] = [(0.0, 0.0, 0.0)] * 16

        for ui_idx in range(16):
            row = ui_idx // 4
            col = ui_idx % 4
            src_col = 3 - col if self.faults.mirrored else col
            mapped_ui = row * 4 + src_col
            hw_idx = ui_index_to_hw_index(mapped_ui, rot)

            if hw_idx in self.faults.dead_leds:
                r, g, b = 0.0, 0.0, 0.0
            else:
                cr, cg, cb = hw_leds[hw_idx]
                if self.faults.channel_swap is not None:
                    ch = (float(cr), float(cg), float(cb))
                    sw = self.faults.channel_swap
                    r, g, b = ch[sw[0]], ch[sw[1]], ch[sw[2]]
                else:
                    r, g, b = float(cr), float(cg), float(cb)
            ui_raw[ui_idx] = (r, g, b)

        # Apply neighbor crosstalk & photometric transform
        out: list[tuple[float, float, float]] = []
        gain_r, gain_g, gain_b = self.wb_gain
        drift = self.faults.luminance_scale_drift
        amb_r, amb_g, amb_b = self.ambient_rgb

        for ui_idx in range(16):
            row, col = ui_idx // 4, ui_idx % 4
            r, g, b = ui_raw[ui_idx]
            if self.crosstalk_ratio > 0.0:
                nr = ng = nb = 0.0
                n_count = 0
                for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    rr, cc = row + dr, col + dc
                    if 0 <= rr < 4 and 0 <= cc < 4:
                        nrgb = ui_raw[rr * 4 + cc]
                        nr += nrgb[0]
                        ng += nrgb[1]
                        nb += nrgb[2]
                        n_count += 1
                if n_count > 0:
                    ct = self.crosstalk_ratio / n_count
                    r += nr * ct
                    g += ng * ct
                    b += nb * ct

            if self.faults.saturated_exposure:
                out.append((255.0, 255.0, 255.0))
            else:
                out.append(
                    (
                        amb_r + r * gain_r * drift,
                        amb_g + g * gain_g * drift,
                        amb_b + b * gain_b * drift,
                    )
                )
        return out

    def read_frame(self) -> CameraFrame | None:
        if not self._is_open or self.faults.disconnected:
            return None

        nominal_ms = 1000.0 / self.effective_fps
        dt = max(1.0, nominal_ms + self._rng.gauss(0.0, self.jitter_ms))
        if self.drop_rate > 0.0 and self._rng.random() < self.drop_rate:
            dt += nominal_ms
        self._virtual_clock_ms += dt

        cur_leds = list(self._led_provider()[:16])
        if cur_leds != self._prev_leds and self.rolling_shutter_frames > 0:
            self._transition_remaining = self.rolling_shutter_frames

        if self._transition_remaining > 0:
            # Rolling shutter partial transition: upper rows show new frame, lower rows still previous
            cur_ui = self._compute_ui_optical_colors(cur_leds)
            prev_ui = self._compute_ui_optical_colors(self._prev_leds)
            ui_colors = [
                cur_ui[i] if i < 8 else prev_ui[i] for i in range(16)
            ]
            self._transition_remaining -= 1
            if self._transition_remaining == 0:
                self._prev_leds = cur_leds
        else:
            self._prev_leds = cur_leds
            ui_colors = self._compute_ui_optical_colors(cur_leds)

        # Determine render bounds (render only inside crop bbox if ROI crop is active!)
        if self._roi_crop is not None:
            x0 = max(0, min(self.width - 1, int(self._roi_crop[0])))
            y0 = max(0, min(self.height - 1, int(self._roi_crop[1])))
            x1 = max(x0 + 1, min(self.width, int(self._roi_crop[2])))
            y1 = max(y0 + 1, min(self.height, int(self._roi_crop[3])))
            cropped = True
            origin = (x0, y0)
        else:
            x0, y0, x1, y1 = 0, 0, self.width, self.height
            cropped = False
            origin = (0, 0)

        out_w = x1 - x0
        out_h = y1 - y0
        buf = bytearray(out_w * out_h * 3)
        lut = self._pixel_lut
        noise_lut = self._noise_lut
        use_noise = self.sensor_noise_std > 0.0
        self._frame_counter += 1
        frame_salt = (self._frame_counter * 7919) & 4095
        amb_r, amb_g, amb_b = self.ambient_rgb
        sat_fault = self.faults.saturated_exposure

        # Precompute 16 x 4 quantized keycap colors for this frame
        weights = (0.78, 0.85, 0.93, 1.0)
        cell_palette: list[list[tuple[int, int, int]]] = []
        for cr, cg, cb in ui_colors:
            if sat_fault:
                # Sensor ADC saturation clips post-vignette to 255 across keycap
                cell_palette.append([(255, 255, 255)] * 4)
            else:
                cell_palette.append(
                    [
                        (
                            int(round(amb_r + (cr - amb_r) * w)),
                            int(round(amb_g + (cg - amb_g) * w)),
                            int(round(amb_b + (cb - amb_b) * w)),
                        )
                        for w in weights
                    ]
                )
        bezel_r = int(round(amb_r * 0.7))
        bezel_g = int(round(amb_g * 0.7))
        bezel_b = int(round(amb_b * 0.7))
        inv_w = 14.0 / self.width
        inv_h = 10.0 / self.height

        idx = 0
        for y in range(y0, y1):
            row_off = y * self.width
            bg_g = int(26.0 + y * inv_h)
            noise_row = (frame_salt + y * 131) & 4095
            for x in range(x0, x1):
                cell, q_idx = lut[row_off + x]
                if cell >= 0:
                    r, g, b = cell_palette[cell][q_idx]
                elif cell == -2:
                    r, g, b = bezel_r, bezel_g, bezel_b
                else:
                    r = int(24.0 + x * inv_w)
                    g = bg_g
                    b = 30

                if use_noise and not sat_fault:
                    n = noise_lut[(noise_row + x * 17) & 4095]
                    r += n
                    g += n
                    b += n

                buf[idx] = 0 if r < 0 else (255 if r > 255 else r)
                buf[idx + 1] = 0 if g < 0 else (255 if g > 255 else g)
                buf[idx + 2] = 0 if b < 0 else (255 if b > 255 else b)
                idx += 3

        img = RGBImage(width=out_w, height=out_h, data=bytes(buf))
        return CameraFrame(
            timestamp_ms=self._virtual_clock_ms,
            width=out_w,
            height=out_h,
            rgb_image=img,
            source_kind=self.source_kind,
            cropped_to_roi=cropped,
            roi_origin=origin,
            metadata={
                "sourceKind": self.source_kind,
                "exposureLocked": self._exposure_locked,
                "effectiveFpsConfigured": self.effective_fps,
                "saveFullFrame": False,
            },
        )
