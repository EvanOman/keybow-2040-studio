"""End-to-end closed-loop Optical HIL Runner.

Executes calibrated deterministic test suites (``standard``, ``holdout``, ``all``)
against either:
- Synthetic camera + synthetic Keybow 2040 DUT (with optional fault injection), OR
- Real webcam (``--allow-camera`` required) + real Keybow 2040 serial port.

Independently tracks:
1. USB protocol / ``diag`` readback (explicitly verifying ``opticalVerified=false``)
2. Reference emulator expected RGB state
3. On-device ROI-cropped camera optical observation

Produces ``optical_report.json``, ``optical_report.md``, and ``contact_sheet.png``.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import RGBTuple, compute_frame_hash
from .analyzer import (
    Verdict,
    compare_static_optical_step,
    evaluate_temporal_animation_step,
    extract_optical_observation,
    relative_luminance,
)
from .calibration import CalibrationProfile
from .camera import CameraFrame, CameraSource
from .coverage import summarize_coverage
from .device import CommandExchange, KeybowDeviceTransport, ReferenceEmulatorModel
from .report import (
    REPORT_FORMAT,
    REPORT_SCHEMA_VERSION,
    ContactSheetTile,
    write_all_reports,
)
from .vectors import OpticalVector, get_vectors_for_suite


@dataclass
class RunResult:
    """Return value of ``run_optical_suite`` with report data and written artifact paths."""

    overall_verdict: Verdict
    report_data: dict[str, Any]
    artifact_paths: dict[str, Path]


def _evaluate_protocol_step(
    vector: OpticalVector,
    exchanges: list[CommandExchange],
    emulator: ReferenceEmulatorModel,
) -> tuple[Verdict, dict[str, Any], list[str]]:
    """Evaluate channel 1 (USB protocol & diag readback) independently of camera."""
    diagnoses: list[str] = []
    errors = [ex.transport_error for ex in exchanges if ex.transport_error]
    if errors:
        return "UNKNOWN", {"transportErrors": errors, "rxCount": 0}, [f"USB transport error: {errors[0]}"]

    all_rx = [msg for ex in exchanges for msg in ex.rx_messages]
    info: dict[str, Any] = {
        "txCount": len(exchanges),
        "rxCount": len(all_rx),
        "rttsMs": [round(ex.rtt_ms, 2) for ex in exchanges if ex.rtt_ms is not None],
    }

    if vector.verification_mode == "error_resilience":
        err_msgs = [m for m in all_rx if m.get("t") == "err"]
        pong_msgs = [m for m in all_rx if m.get("t") == "pong" and m.get("id") == 999]
        info["errReplyCount"] = len(err_msgs)
        info["recoveryPongReceived"] = bool(pong_msgs)
        if len(err_msgs) >= 3 and pong_msgs:
            return "PASS", info, []
        diagnoses.append(
            f"Error resilience check expected >=3 err replies and recovery pong(id=999), "
            f"got {len(err_msgs)} err(s) and pong={bool(pong_msgs)}."
        )
        return "FAIL", info, diagnoses

    unexpected_errs = [m for m in all_rx if m.get("t") == "err"]
    if unexpected_errs:
        diagnoses.append(f"Device returned unexpected protocol error: {unexpected_errs[0]}")
        info["unexpectedErrors"] = unexpected_errs
        return "FAIL", info, diagnoses

    if vector.vector_id == "std_hello":
        hellos = [m for m in all_rx if m.get("t") == "hello"]
        if not hellos:
            return "FAIL", info, ["Missing hello reply from Keybow 2040."]
        h = hellos[-1]
        info["hello"] = h
        if h.get("board") != "keybow2040" or h.get("keys") != 16:
            return "FAIL", info, [f"Unexpected hello payload: {h}"]
        return "PASS", info, []

    if vector.vector_id == "std_ping":
        pongs = [m for m in all_rx if m.get("t") == "pong"]
        ids = [p.get("id") for p in pongs]
        info["pongs"] = pongs
        if 101 in ids and 102 in ids:
            return "PASS", info, []
        return "FAIL", info, [f"Ping/pong mismatch; received ids={ids}"]

    if vector.vector_id == "std_diag":
        diags = [m for m in all_rx if m.get("t") == "diag"]
        if not diags:
            # Older v1 firmware without optional diag returns err or silent; warn rather than false-pass
            return "WARN", info, ["Device did not reply to optional diag command."]
        d = diags[-1]
        info["diag"] = d
        expected_hash = compute_frame_hash(emulator.get_hw_leds())
        info["expectedFrameHash"] = expected_hash
        if d.get("opticalVerified") is not False:
            return "FAIL", info, [
                "Protocol honesty violation: firmware diag reported opticalVerified != False."
            ]
        if d.get("frameHash") and d.get("frameHash") != expected_hash:
            return "FAIL", info, [
                f"Firmware diag frameHash ({d.get('frameHash')}) != emulator ({expected_hash})."
            ]
        return "PASS", info, []

    return "PASS", info, []


def _capture_step_frames(
    camera: CameraSource,
    step_duration_ms: int,
    settle_frames: int,
    capture_frames: int,
    device: KeybowDeviceTransport | None = None,
    tick_idle_between_frames: bool = False,
) -> list[CameraFrame]:
    """Wait settle period and capture ``settle_frames + capture_frames`` ROI-cropped frames."""
    settle_wait = max(50.0, step_duration_ms * 0.45)
    camera.sleep_ms(settle_wait)
    frames: list[CameraFrame] = []
    total = max(1, settle_frames) + max(4, capture_frames)
    for _ in range(total):
        if tick_idle_between_frames and device is not None:
            device.tick_idle(steps=2)
        f = camera.read_frame()
        if f is not None:
            frames.append(f)
    return frames


def _aggregate_verdict(step_verdicts: list[Verdict], has_optical_pass: bool) -> Verdict:
    if "FAIL" in step_verdicts:
        return "FAIL"
    if "UNKNOWN" in step_verdicts:
        return "UNKNOWN"
    if "WARN" in step_verdicts:
        return "WARN"
    if has_optical_pass:
        return "PASS"
    return "UNKNOWN"


def run_optical_suite(
    camera: CameraSource | None,
    device: KeybowDeviceTransport | None,
    calibration: CalibrationProfile | None,
    suite: str = "standard",
    out_dir: str | Path | None = None,
    emulator_gamma: float = 1.0,
) -> RunResult:
    """Run full closed-loop optical verification suite and emit reports + contact sheet."""
    min_safe_ms = calibration.min_safe_step_ms if calibration is not None else 300
    vectors = get_vectors_for_suite(suite, min_safe_step_ms=min_safe_ms)
    emulator = ReferenceEmulatorModel(gamma=emulator_gamma)

    camera_ready = camera is not None and camera.is_open
    device_ready = device is not None and device.is_connected
    cal_ready = calibration is not None and calibration.valid

    # Enforce privacy ROI crop immediately whenever camera & calibration are ready
    if camera_ready and calibration is not None:
        camera.set_roi_crop(calibration.board_crop_bbox)  # type: ignore[union-attr]

    step_records: list[dict[str, Any]] = []
    tiles: list[ContactSheetTile] = []
    aggregate_diagnoses: list[str] = []
    aggregate_suggestions: list[dict[str, Any]] = []
    brightness_lums: list[tuple[int, float]] = []

    if not camera_ready:
        aggregate_diagnoses.append(
            "Camera unavailable or disconnected — optical verification cannot pass (verdict UNKNOWN)."
        )
    if not device_ready:
        aggregate_diagnoses.append(
            "Keybow 2040 device unavailable or unplugged — USB & optical steps cannot pass (verdict UNKNOWN)."
        )
    if calibration is None or not calibration.valid:
        aggregate_diagnoses.append(
            "Calibration profile missing or invalid — run `python3 -m optical_hil calibrate` first."
        )

    for vector in vectors:
        # Advance reference emulator model in lockstep with host commands
        for raw_cmd in vector.commands:
            emulator.apply_raw_line(raw_cmd)

        expected_hw = emulator.get_hw_leds()
        expected_ui: list[RGBTuple] = [(0, 0, 0)] * 16
        if calibration is not None:
            for ui_idx in range(16):
                expected_ui[ui_idx] = expected_hw[calibration.key_rois[ui_idx].hw_index]

        # Guard 1: Device unavailable -> UNKNOWN (never PASS)
        if not device_ready or device is None:
            step_records.append(
                {
                    "vectorId": vector.vector_id,
                    "suite": vector.suite,
                    "commandCategory": vector.command_category,
                    "description": vector.description,
                    "verificationMode": vector.verification_mode,
                    "usbVerdict": "UNKNOWN",
                    "opticalVerdict": "UNKNOWN",
                    "verdict": "UNKNOWN",
                    "usb": {"reason": "device_not_connected"},
                    "optical": {"reason": "device_not_connected"},
                    "diagnoses": ["Keybow 2040 device is not connected."],
                }
            )
            continue

        # Guard 2: Sub-FPS / unresolvable step timing -> SKIPPED (never PASS!)
        if vector.verification_mode == "sub_fps_guard" or (
            vector.verification_mode in ("static_optical", "brightness_sweep", "temporal_animation")
            and vector.step_duration_ms < min_safe_ms
        ):
            reason = (
                f"sub_fps_unresolvable: step_duration_ms={vector.step_duration_ms}ms < "
                f"minSafeStepMs={min_safe_ms}ms (>= 4x measured camera frame interval)"
            )
            step_records.append(
                {
                    "vectorId": vector.vector_id,
                    "suite": vector.suite,
                    "commandCategory": vector.command_category,
                    "description": vector.description,
                    "verificationMode": vector.verification_mode,
                    "usbVerdict": "SKIPPED",
                    "opticalVerdict": "SKIPPED",
                    "verdict": "SKIPPED",
                    "usb": {"reason": "sub_fps_guard"},
                    "optical": {"reason": reason},
                    "diagnoses": [reason],
                }
            )
            tiles.append(
                ContactSheetTile(
                    vector_id=vector.vector_id,
                    description=vector.description,
                    usb_verdict="SKIPPED",
                    optical_verdict="SKIPPED",
                    overall_verdict="SKIPPED",
                    expected_ui_rgb=expected_ui,
                    key_verdicts_ui=["SKIPPED"] * 16,
                    key_deltas_ui=[],
                    roi_image=None,
                    summary_note="SKIPPED: below 4x camera frame interval (anti-aliasing guard)",
                )
            )
            continue

        # Send commands to DUT
        exchanges: list[CommandExchange] = []
        for idx, raw_cmd in enumerate(vector.commands):
            expect_types = vector.expect_reply_types if (
                vector.verification_mode in ("protocol_only", "error_resilience")
                and (vector.verification_mode == "error_resilience" or idx == len(vector.commands) - 1 or vector.vector_id == "std_ping")
            ) else ()
            exchanges.append(device.send_raw_line(raw_cmd, expect_reply_types=expect_types))

        # Optionally query diag readback on static optical steps to prove Channel 1 vs Channel 3 independence!
        diag_payload: dict[str, Any] | None = None
        if vector.verification_mode in ("static_optical", "brightness_sweep"):
            diag_ex = device.send_command({"t": "diag"}, expect_reply_types=("diag",), timeout_s=0.15)
            for msg in diag_ex.rx_messages:
                if msg.get("t") == "diag":
                    diag_payload = msg

        usb_verdict, usb_info, usb_diagnoses = _evaluate_protocol_step(vector, exchanges, emulator)
        if diag_payload is not None:
            usb_info["diagReadback"] = diag_payload

        # Protocol-only & error-resilience steps do not require optical capture
        if vector.verification_mode in ("protocol_only", "error_resilience"):
            step_records.append(
                {
                    "vectorId": vector.vector_id,
                    "suite": vector.suite,
                    "commandCategory": vector.command_category,
                    "description": vector.description,
                    "verificationMode": vector.verification_mode,
                    "usbVerdict": usb_verdict,
                    "opticalVerdict": "SKIPPED",
                    "verdict": usb_verdict,
                    "usb": usb_info,
                    "optical": {"reason": "protocol_only_step"},
                    "diagnoses": usb_diagnoses,
                }
            )
            continue

        # Guard 3: Missing camera or invalid calibration on optical step -> UNKNOWN (never PASS!)
        if not camera_ready or camera is None or not cal_ready or calibration is None:
            reason = "camera_unavailable" if not camera_ready else "calibration_invalid"
            step_verdict: Verdict = "FAIL" if usb_verdict == "FAIL" else "UNKNOWN"
            step_records.append(
                {
                    "vectorId": vector.vector_id,
                    "suite": vector.suite,
                    "commandCategory": vector.command_category,
                    "description": vector.description,
                    "verificationMode": vector.verification_mode,
                    "usbVerdict": usb_verdict,
                    "opticalVerdict": "UNKNOWN",
                    "verdict": step_verdict,
                    "usb": usb_info,
                    "optical": {"reason": reason},
                    "diagnoses": usb_diagnoses + [f"Optical step unverified ({reason})."],
                }
            )
            tiles.append(
                ContactSheetTile(
                    vector_id=vector.vector_id,
                    description=vector.description,
                    usb_verdict=usb_verdict,
                    optical_verdict="UNKNOWN",
                    overall_verdict=step_verdict,
                    expected_ui_rgb=expected_ui,
                    key_verdicts_ui=["UNKNOWN"] * 16,
                    key_deltas_ui=[],
                    roi_image=None,
                    summary_note=f"UNKNOWN: {reason}",
                )
            )
            continue

        # Capture ROI-cropped multi-frame burst
        is_anim = vector.verification_mode == "temporal_animation"
        frames = _capture_step_frames(
            camera=camera,
            step_duration_ms=vector.step_duration_ms,
            settle_frames=calibration.settle_frames,
            capture_frames=max(6, calibration.capture_frames) if is_anim else calibration.capture_frames,
            device=device,
            tick_idle_between_frames=is_anim,
        )
        obs = extract_optical_observation(
            frames=frames,
            calibration=calibration,
            settle_frames=calibration.settle_frames,
        )
        last_roi_img = frames[-1].rgb_image if frames and frames[-1].cropped_to_roi else None

        if is_anim:
            idle_mode = str(vector.metadata.get("idleMode", "rainbow"))
            opt_res = evaluate_temporal_animation_step(obs, idle_mode=idle_mode, usb_verdict=usb_verdict)
            step_diagnoses = usb_diagnoses + list(opt_res.get("diagnoses", []))
            step_verdict = str(opt_res["overallVerdict"])
            key_verdicts = [str(opt_res["opticalVerdict"])] * 16
            key_deltas: list[float] = []
            note = (
                f"idle={idle_mode} meanLum={opt_res.get('meanLuminance')} "
                f"maxStd={opt_res.get('maxTemporalStd')}"
            )
        else:
            opt_res = compare_static_optical_step(
                expected_hw_leds=expected_hw,
                observation=obs,
                calibration=calibration,
                usb_verdict=usb_verdict,
            )
            step_diagnoses = usb_diagnoses + list(opt_res.get("diagnoses", []))
            step_verdict = str(opt_res["overallVerdict"])
            kcs = opt_res.get("keyComparisons") or []
            key_verdicts = [str(k["verdict"]) for k in kcs] if len(kcs) == 16 else [str(opt_res["opticalVerdict"])] * 16
            key_deltas = [float(k["rgbDelta"]) for k in kcs] if len(kcs) == 16 else []
            note = step_diagnoses[0] if step_diagnoses else f"mean dRGB={opt_res.get('meanRgbDelta')}"

            if vector.verification_mode == "brightness_sweep" and obs.retained_frame_count > 0:
                pct = int(vector.metadata.get("brightnessPct", 0))
                brightness_lums.append((pct, obs.mean_luminance))

        for d in step_diagnoses:
            if d not in aggregate_diagnoses:
                aggregate_diagnoses.append(d)
        for s in opt_res.get("suggestions", []):
            if s not in aggregate_suggestions:
                aggregate_suggestions.append(s)

        step_records.append(
            {
                "vectorId": vector.vector_id,
                "suite": vector.suite,
                "commandCategory": vector.command_category,
                "description": vector.description,
                "verificationMode": vector.verification_mode,
                "usbVerdict": usb_verdict,
                "opticalVerdict": str(opt_res["opticalVerdict"]),
                "verdict": step_verdict,
                "usb": usb_info,
                "emulatorExpectedHw": [list(rgb) for rgb in expected_hw],
                "optical": opt_res,
                "diagnoses": step_diagnoses,
            }
        )
        tiles.append(
            ContactSheetTile(
                vector_id=vector.vector_id,
                description=vector.description,
                usb_verdict=usb_verdict,
                optical_verdict=str(opt_res["opticalVerdict"]),
                overall_verdict=step_verdict,
                expected_ui_rgb=expected_ui,
                key_verdicts_ui=key_verdicts,
                key_deltas_ui=key_deltas,
                roi_image=last_roi_img,
                summary_note=note,
            )
        )

    # Post-check brightness monotonicity across 0 -> 25 -> 50 -> 75 -> 100%
    if len(brightness_lums) >= 3:
        ordered = sorted(brightness_lums, key=lambda x: x[0])
        non_mono = [
            (ordered[i - 1], ordered[i])
            for i in range(1, len(ordered))
            if ordered[i][1] < ordered[i - 1][1] - 3.0
        ]
        if non_mono:
            msg = f"Brightness sweep monotonicity violated: {non_mono}"
            aggregate_diagnoses.append(msg)
            # Flag the violating brightness step as FAIL
            bad_pct = non_mono[0][1][0]
            for rec in step_records:
                if rec["vectorId"] == f"std_bright_{bad_pct:03d}":
                    rec["opticalVerdict"] = "FAIL"
                    rec["verdict"] = "FAIL"
                    rec["diagnoses"].append(msg)

    # Restore clean dark state on device at end of run
    if device_ready and device is not None:
        device.send_command({"t": "bright", "v": 100})
        device.send_command({"t": "all", "r": 0, "g": 0, "b": 0})

    verdicts = [str(r["verdict"]) for r in step_records]
    has_optical_pass = any(
        r["opticalVerdict"] in ("PASS", "WARN") for r in step_records
    )
    overall = _aggregate_verdict(verdicts, has_optical_pass=has_optical_pass)

    counts = {
        "pass": sum(1 for v in verdicts if v == "PASS"),
        "fail": sum(1 for v in verdicts if v == "FAIL"),
        "warn": sum(1 for v in verdicts if v == "WARN"),
        "unknown": sum(1 for v in verdicts if v == "UNKNOWN"),
        "skipped": sum(1 for v in verdicts if v == "SKIPPED"),
        "totalSteps": len(verdicts),
    }

    coverage_summary = summarize_coverage(step_records)
    cal_summary = (
        {
            "effectiveFps": round(calibration.timing.effective_fps, 2),
            "intervalP50Ms": round(calibration.timing.interval_p50_ms, 2),
            "intervalP95Ms": round(calibration.timing.interval_p95_ms, 2),
            "minSafeStepMs": calibration.min_safe_step_ms,
            "exposureLocked": calibration.timing.exposure_locked,
            "rotationDeg": calibration.rotation_deg,
            "boardCropBbox": list(calibration.board_crop_bbox),
            "valid": calibration.valid,
        }
        if calibration is not None
        else None
    )

    report_data: dict[str, Any] = {
        "schemaVersion": REPORT_SCHEMA_VERSION,
        "format": REPORT_FORMAT,
        "timestampUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "suite": suite,
        "sourceKind": camera.source_kind if camera is not None else "unavailable",
        "deviceKind": device.device_kind if device is not None else "unavailable",
        "overallVerdict": overall,
        "summary": counts,
        "privacy": {
            "saveFullFrame": False,
            "roiCroppedFramesOnly": True,
            "audioCaptured": False,
            "localArtifactsOnly": True,
        },
        "calibrationSummary": cal_summary,
        "aggregateDiagnoses": aggregate_diagnoses,
        "calibrationPatchSuggestions": aggregate_suggestions,
        "coverage": coverage_summary,
        "steps": step_records,
    }

    artifact_paths: dict[str, Path] = {}
    if out_dir is not None:
        artifact_paths = write_all_reports(report_data, tiles, out_dir)

    return RunResult(
        overall_verdict=overall,
        report_data=report_data,
        artifact_paths=artifact_paths,
    )
