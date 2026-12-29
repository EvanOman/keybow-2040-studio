"""Headless CLI for Keybow 2040 Optical HIL calibration, verification runs, and coverage inspection.

Commands:
  python3 -m optical_hil calibrate [--synthetic | --camera 0 --allow-camera --port <dev>] --out <cal.json>
  python3 -m optical_hil run       [--synthetic | --camera 0 --allow-camera --port <dev>] --calibration <cal.json> [--suite standard|holdout|all] --out-dir <dir>
  python3 -m optical_hil coverage  [--json]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .calibration import CalibrationProfile, run_calibration
from .camera import (
    CameraSource,
    OpenCVCameraSource,
    SyntheticCameraSource,
    SyntheticFaultConfig,
)
from .coverage import format_coverage_table, summarize_coverage
from .device import KeybowDeviceTransport, SerialKeybowTransport, SyntheticKeybowDevice
from .homography import Point2D
from .runner import run_optical_suite


def _parse_corners(raw: str | None) -> list[Point2D] | None:
    if not raw:
        return None
    parts = [float(x.strip()) for x in raw.split(",") if x.strip()]
    if len(parts) != 8:
        raise ValueError("--corners requires 8 comma-separated numbers: x0,y0,x1,y1,x2,y2,x3,y3")
    return [(parts[i], parts[i + 1]) for i in range(0, 8, 2)]


def _build_sources(
    args: argparse.Namespace,
    faults: SyntheticFaultConfig | None = None,
) -> tuple[CameraSource | None, KeybowDeviceTransport | None, str | None]:
    """Instantiate camera + device transports while enforcing privacy consent gates."""
    if getattr(args, "synthetic", False):
        dev = SyntheticKeybowDevice(disconnected=getattr(args, "fault_disconnect_device", False))
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            effective_fps=getattr(args, "synthetic_fps", 30.0),
            faults=faults or SyntheticFaultConfig(),
            seed=getattr(args, "seed", 42),
        )
        return cam, dev, None

    # Real hardware path: strictly enforce --allow-camera
    cam_idx = getattr(args, "camera", None)
    allow_cam = bool(getattr(args, "allow_camera", False))
    port = getattr(args, "port", None)

    if cam_idx is None:
        return None, None, "Specify either --synthetic or --camera <idx> --allow-camera --port <serial_dev>."

    cam = OpenCVCameraSource(
        device_index=int(cam_idx),
        allow_camera=allow_cam,
        width=int(getattr(args, "width", 1280)),
        height=int(getattr(args, "height", 720)),
        lock_exposure=not bool(getattr(args, "no_exposure_lock", False)),
        save_full_frame=False,
    )
    dev = SerialKeybowTransport(port=port) if port else None
    return cam, dev, None


def _cmd_coverage(args: argparse.Namespace) -> int:
    summary = summarize_coverage(None)
    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        print(format_coverage_table(summary))
    return 0


def _cmd_calibrate(args: argparse.Namespace) -> int:
    cam, dev, err = _build_sources(args)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2
    if dev is None or cam is None:
        print("Error: Calibration requires both a camera and a Keybow 2040 device (--port or --synthetic).", file=sys.stderr)
        return 2

    corners = _parse_corners(args.corners)
    try:
        with dev, cam:
            profile = run_calibration(
                camera=cam,
                device=dev,
                explicit_corners=corners,
                expected_rotation_deg=args.rotation,
            )
    except PermissionError as exc:
        print(f"Privacy refusal: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"Calibration failed: {exc}", file=sys.stderr)
        return 1

    out_path = profile.save(args.out)
    print(
        f"Saved calibration profile to {out_path} "
        f"(source={profile.source_kind}, fps={profile.timing.effective_fps:.1f}, "
        f"minSafeStepMs={profile.min_safe_step_ms}, rotation={profile.rotation_deg}deg, "
        f"roi={profile.board_crop_bbox}, valid={profile.valid})"
    )
    for w in profile.warnings:
        print(f"Warning: {w}", file=sys.stderr)
    return 0 if profile.valid else 1


def _cmd_run(args: argparse.Namespace) -> int:
    dead_leds = frozenset(args.fault_dead_led) if args.fault_dead_led else frozenset()
    swap = (1, 0, 2) if args.fault_swap_rg else None
    faults = SyntheticFaultConfig(
        dead_leds=dead_leds,
        channel_swap=swap,
        physical_rotation_deg=args.fault_rotate,
        disconnected=args.fault_disconnect_camera,
        saturated_exposure=args.fault_saturated,
        luminance_scale_drift=args.fault_luminance_drift,
    )
    cam, dev, err = _build_sources(args, faults=faults)
    if err:
        print(f"Error: {err}", file=sys.stderr)
        return 2

    cal_path = Path(args.calibration)
    calibration = CalibrationProfile.load(cal_path) if cal_path.exists() else None

    # Open device and camera gracefully so disconnected faults produce UNKNOWN (never crash/false-PASS)
    if dev is not None:
        try:
            dev.open()
        except Exception as exc:
            print(f"Device open warning: {exc}", file=sys.stderr)
    if cam is not None:
        try:
            cam.open()
        except PermissionError as exc:
            if dev is not None:
                dev.close()
            print(f"Privacy refusal: {exc}", file=sys.stderr)
            return 2
        except Exception as exc:
            print(f"Camera open warning: {exc}", file=sys.stderr)

    try:
        result = run_optical_suite(
            camera=cam,
            device=dev,
            calibration=calibration,
            suite=args.suite,
            out_dir=args.out_dir,
            emulator_gamma=args.emulator_gamma,
        )
    finally:
        if cam is not None:
            cam.close()
        if dev is not None:
            dev.close()

    summary = result.report_data["summary"]
    print(
        f"Optical HIL Run Complete — Verdict: {result.overall_verdict} "
        f"(PASS={summary['pass']} FAIL={summary['fail']} WARN={summary['warn']} "
        f"UNKNOWN={summary['unknown']} SKIPPED={summary['skipped']})"
    )
    for key, path in result.artifact_paths.items():
        print(f"  {key}: {path}")
    for diag in result.report_data.get("aggregateDiagnoses", [])[:5]:
        print(f"  diagnosis: {diag}")

    if result.overall_verdict in ("PASS", "WARN"):
        return 0
    if result.overall_verdict == "FAIL":
        return 1
    return 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m optical_hil",
        description="Keybow 2040 Privacy-First Optical HIL Calibration & Verification Harness",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # coverage
    p_cov = sub.add_parser("coverage", help="Print enumerated Keybow 2040 command & manual coverage matrix")
    p_cov.add_argument("--json", action="store_true", help="Emit machine-readable JSON")
    p_cov.set_defaults(func=_cmd_coverage)

    # calibrate
    p_cal = sub.add_parser("calibrate", help="Run guided optical calibration wizard")
    p_cal.add_argument("--synthetic", action="store_true", help="Use offline synthetic camera & device fixture")
    p_cal.add_argument("--synthetic-fps", type=float, default=30.0, help="Synthetic camera FPS (default 30)")
    p_cal.add_argument("--seed", type=int, default=42, help="Deterministic seed for synthetic fixture")
    p_cal.add_argument("--camera", type=int, default=None, help="Real webcam device index (e.g. 0)")
    p_cal.add_argument("--allow-camera", action="store_true", help="Explicit consent required for real webcam capture")
    p_cal.add_argument("--port", type=str, default=None, help="Keybow 2040 serial device path (e.g. /dev/cu.usbmodem...)")
    p_cal.add_argument("--width", type=int, default=1280, help="Requested camera capture width")
    p_cal.add_argument("--height", type=int, default=720, help="Requested camera capture height")
    p_cal.add_argument("--no-exposure-lock", action="store_true", help="Skip attempting manual exposure lock")
    p_cal.add_argument("--corners", type=str, default=None, help="Optional explicit quad corners x0,y0,x1,y1,x2,y2,x3,y3")
    p_cal.add_argument("--rotation", type=int, default=0, choices=(0, 90, 180, 270), help="Expected rotation if corners explicit")
    p_cal.add_argument("--out", type=str, required=True, help="Output calibration.json path")
    p_cal.set_defaults(func=_cmd_calibrate)

    # run
    p_run = sub.add_parser("run", help="Run optical HIL verification suite")
    p_run.add_argument("--synthetic", action="store_true", help="Use offline synthetic camera & device fixture")
    p_run.add_argument("--synthetic-fps", type=float, default=30.0, help="Synthetic camera FPS (default 30)")
    p_run.add_argument("--seed", type=int, default=42, help="Deterministic seed for synthetic fixture")
    p_run.add_argument("--camera", type=int, default=None, help="Real webcam device index (e.g. 0)")
    p_run.add_argument("--allow-camera", action="store_true", help="Explicit consent required for real webcam capture")
    p_run.add_argument("--port", type=str, default=None, help="Keybow 2040 serial device path")
    p_run.add_argument("--width", type=int, default=1280, help="Requested camera capture width")
    p_run.add_argument("--height", type=int, default=720, help="Requested camera capture height")
    p_run.add_argument("--no-exposure-lock", action="store_true", help="Skip attempting manual exposure lock")
    p_run.add_argument("--calibration", type=str, required=True, help="Path to saved calibration.json")
    p_run.add_argument("--suite", type=str, default="standard", choices=("standard", "holdout", "all"))
    p_run.add_argument("--out-dir", type=str, required=True, help="Output directory for JSON/MD/PNG reports")
    p_run.add_argument("--emulator-gamma", type=float, default=1.0, help="Optional emulator gamma parameter for closed-loop tuning")
    # Synthetic fault injection flags (for anti-false-pass demos & CI)
    p_run.add_argument("--fault-dead-led", type=int, action="append", default=[], help="Inject dead LED at HW index K")
    p_run.add_argument("--fault-rotate", type=int, default=0, choices=(0, 90, 180, 270), help="Inject physical rotation mismatch")
    p_run.add_argument("--fault-swap-rg", action="store_true", help="Inject R/G optical channel swap")
    p_run.add_argument("--fault-disconnect-camera", action="store_true", help="Inject disconnected camera fault")
    p_run.add_argument("--fault-disconnect-device", action="store_true", help="Inject disconnected device fault")
    p_run.add_argument("--fault-saturated", action="store_true", help="Inject saturated exposure sensor fault")
    p_run.add_argument("--fault-luminance-drift", type=float, default=1.0, help="Inject luminance gain scale drift")
    p_run.set_defaults(func=_cmd_run)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    sys.exit(main())
