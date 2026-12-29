"""Comprehensive unit & fault-injection tests for optical_hil.

Covers:
- Pure-Python 8-DOF homography round-trip & 4-corner beacon orientation recovery
- Guided calibration wizard (FPS measurement, safe step duration, photometry, JSON round-trip)
- Full synthetic end-to-end runs (standard + holdout) generating JSON, Markdown, and non-blank PNG/SVG
- Fault-injection anti-false-pass invariants:
  1. Dead LED (USB ACK PASS + optical key dark => FAIL with exact key SW5 diagnosis)
  2. Rotated board mismatch => FAIL + rotation diagnosis
  3. R/G channel swap => FAIL + channel swap diagnosis
  4. Sub-FPS aliasing => SKIPPED (never PASS)
  5. Missing/disconnected camera => UNKNOWN (never PASS)
  6. Saturated exposure sensor => UNKNOWN (never PASS)
  7. Privacy gates: OpenCVCameraSource(allow_camera=False) refuses to open; ROI crop strictly matches bbox
"""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path

from optical_hil import CORNER_HW_KEYS, hw_index_to_ui_index, ui_index_to_hw_index
from optical_hil.__main__ import main as cli_main
from optical_hil.calibration import CalibrationProfile, run_calibration
from optical_hil.camera import (
    HAS_PIL,
    OpenCVCameraSource,
    SyntheticCameraSource,
    SyntheticFaultConfig,
)
from optical_hil.coverage import build_coverage_matrix
from optical_hil.device import SyntheticKeybowDevice
from optical_hil.homography import (
    Homography,
    build_board_roi_layout,
    detect_orientation_from_beacons,
)
from optical_hil.report import ContactSheetTile, render_contact_sheet_svg
from optical_hil.runner import run_optical_suite


class TestHomographyAndOrientation(unittest.TestCase):
    def test_homography_round_trip_under_perspective_warp(self) -> None:
        quad = ((78.0, 42.0), (255.0, 56.0), (274.0, 212.0), (58.0, 198.0))
        h = Homography.from_unit_square_to_quad(quad)
        h_inv = h.invert()

        # Check corners & interior grid points round-trip accurately
        test_pts = [
            (0.0, 0.0),
            (1.0, 0.0),
            (1.0, 1.0),
            (0.0, 1.0),
            (0.125, 0.125),
            (0.5, 0.5),
            (0.875, 0.375),
        ]
        for u, v in test_pts:
            x, y = h.project(u, v)
            u2, v2 = h_inv.project(x, y)
            self.assertAlmostEqual(u, u2, places=6)
            self.assertAlmostEqual(v, v2, places=6)

        # Verify unit corners map to exact target quad
        for (u, v), (tx, ty) in zip(((0, 0), (1, 0), (1, 1), (0, 1)), quad):
            x, y = h.project(u, v)
            self.assertAlmostEqual(x, tx, places=5)
            self.assertAlmostEqual(y, ty, places=5)

    def test_degenerate_quad_rejected(self) -> None:
        collinear = ((0.0, 0.0), (10.0, 0.0), (20.0, 0.0), (30.0, 0.0))
        with self.assertRaises(ValueError):
            Homography.from_unit_square_to_quad(collinear)

    def test_four_corner_beacon_orientation_recovery_all_rotations(self) -> None:
        quad = ((82.0, 38.0), (248.0, 49.0), (266.0, 208.0), (64.0, 195.0))
        h = Homography.from_unit_square_to_quad(quad)

        for rot in (0, 90, 180, 270):
            beacons: dict[int, tuple[float, float]] = {}
            for hw in CORNER_HW_KEYS:
                ui = hw_index_to_ui_index(hw, rot)
                row, col = ui // 4, ui % 4
                beacons[hw] = h.project((col + 0.5) * 0.25, (row + 0.5) * 0.25)

            detected = detect_orientation_from_beacons(beacons)
            self.assertEqual(detected["rotationDeg"], rot)
            self.assertFalse(detected["mirrored"])

            # Verify extrapolated outer board corners closely match original quad
            recovered = detected["boardCornersPx"]
            for (rx, ry), (tx, ty) in zip(recovered, quad):  # type: ignore[arg-type]
                self.assertAlmostEqual(rx, tx, delta=0.5)
                self.assertAlmostEqual(ry, ty, delta=0.5)

    def test_mirrored_webcam_detected(self) -> None:
        quad = ((80.0, 40.0), (240.0, 40.0), (240.0, 200.0), (80.0, 200.0))
        h = Homography.from_unit_square_to_quad(quad)
        # Mirror horizontally: col -> 3 - col at rotation 0
        beacons: dict[int, tuple[float, float]] = {}
        for hw in CORNER_HW_KEYS:
            ui = hw_index_to_ui_index(hw, 0)
            row, col = ui // 4, 3 - (ui % 4)
            beacons[hw] = h.project((col + 0.5) * 0.25, (row + 0.5) * 0.25)

        detected = detect_orientation_from_beacons(beacons)
        self.assertTrue(detected["mirrored"])

    def test_roi_layout_inset_and_crop_bounds(self) -> None:
        quad = ((80.0, 50.0), (240.0, 50.0), (240.0, 210.0), (80.0, 210.0))
        layout = build_board_roi_layout(quad, frame_width=320, frame_height=240, rotation_deg=0, inset_ratio=0.22)
        self.assertEqual(len(layout.key_rois), 16)
        bx0, by0, bx1, by1 = layout.board_crop_bbox
        # Crop strictly smaller than full 320x240 room frame
        self.assertGreater(bx0, 40)
        self.assertLess(bx1, 280)
        self.assertGreater(by0, 20)
        self.assertLess(by1, 235)
        # All 16 HW keys represented bijectively
        self.assertEqual(sorted(r.hw_index for r in layout.key_rois), list(range(16)))


class TestCalibrationWizard(unittest.TestCase):
    def test_calibration_wizard_and_json_round_trip(self) -> None:
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            width=320,
            height=240,
            effective_fps=24.0,
            jitter_ms=1.8,
            ambient_rgb=(12, 14, 16),
            wb_gain=(0.92, 0.88, 0.84),
            crosstalk_ratio=0.04,
            seed=101,
        )
        with dev, cam:
            profile = run_calibration(camera=cam, device=dev, timing_frames=18)

        self.assertTrue(profile.valid)
        self.assertEqual(profile.source_kind, "synthetic_fixture")
        self.assertEqual(profile.rotation_deg, 0)
        self.assertGreater(profile.timing.effective_fps, 18.0)
        self.assertLess(profile.timing.effective_fps, 32.0)
        # minSafeStepMs MUST be >= max(4 * interval, 250)
        expected_min = max(250, int(math.ceil(4.0 * max(profile.timing.interval_p50_ms, profile.timing.interval_p95_ms))))
        self.assertGreaterEqual(profile.min_safe_step_ms, expected_min)

        # Photometry recovers dark floor and WB channel gains reasonably
        self.assertAlmostEqual(profile.photometry.channel_gain[0], 0.92, delta=0.14)
        self.assertAlmostEqual(profile.photometry.channel_gain[1], 0.88, delta=0.14)
        self.assertAlmostEqual(profile.photometry.channel_gain[2], 0.84, delta=0.14)
        self.assertGreater(profile.photometry.crosstalk_ratio, 0.0)
        self.assertLess(profile.photometry.crosstalk_ratio, 0.20)

        # JSON save & load round-trip
        with tempfile.TemporaryDirectory() as tmp:
            cal_path = Path(tmp) / "cal.json"
            profile.save(cal_path)
            loaded = CalibrationProfile.load(cal_path)
            self.assertEqual(loaded.format_name, "keybow-optical-cal/v1")
            self.assertEqual(loaded.schema_version, 1)
            self.assertEqual(loaded.board_crop_bbox, profile.board_crop_bbox)
            self.assertEqual(loaded.min_safe_step_ms, profile.min_safe_step_ms)
            self.assertEqual(loaded.rotation_deg, profile.rotation_deg)
            self.assertEqual(len(loaded.key_rois), 16)


class TestEndToEndAndFaultInjection(unittest.TestCase):
    def _calibrate_clean(self, seed: int = 42) -> CalibrationProfile:
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(led_state_provider=dev.get_hw_leds, seed=seed)
        with dev, cam:
            return run_calibration(camera=cam, device=dev, timing_frames=16)

    def test_full_synthetic_end_to_end_standard_and_holdout_reports(self) -> None:
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(led_state_provider=dev.get_hw_leds, seed=42)

        with tempfile.TemporaryDirectory() as tmp, dev, cam:
            out_dir = Path(tmp) / "run_all"
            result = run_optical_suite(
                camera=cam,
                device=dev,
                calibration=cal,
                suite="all",
                out_dir=out_dir,
            )
            self.assertEqual(result.overall_verdict, "PASS", msg=result.report_data.get("aggregateDiagnoses"))
            self.assertEqual(result.report_data["summary"]["fail"], 0)
            self.assertEqual(result.report_data["summary"]["unknown"], 0)
            # Sub-FPS aliasing guard MUST be SKIPPED, never PASS!
            sub_fps_steps = [s for s in result.report_data["steps"] if s["vectorId"] == "std_sub_fps_pwm_guard"]
            self.assertEqual(len(sub_fps_steps), 1)
            self.assertEqual(sub_fps_steps[0]["verdict"], "SKIPPED")
            self.assertEqual(sub_fps_steps[0]["opticalVerdict"], "SKIPPED")

            # Verify diag explicitly reported opticalVerified=False
            diag_steps = [s for s in result.report_data["steps"] if s["vectorId"] == "std_diag"]
            self.assertEqual(diag_steps[0]["usb"]["diag"]["opticalVerified"], False)

            # Verify all 3 output artifacts exist & are non-empty
            json_path = out_dir / "optical_report.json"
            md_path = out_dir / "optical_report.md"
            sheet_path = result.artifact_paths["contactSheet"]
            self.assertTrue(json_path.is_file() and json_path.stat().st_size > 500)
            self.assertTrue(md_path.is_file() and md_path.stat().st_size > 400)
            self.assertTrue(sheet_path.is_file() and sheet_path.stat().st_size > 1000)

            parsed = json.loads(json_path.read_text(encoding="utf-8"))
            self.assertEqual(parsed["format"], "keybow-optical-report/v1")
            self.assertEqual(parsed["privacy"]["saveFullFrame"], False)
            self.assertEqual(parsed["privacy"]["roiCroppedFramesOnly"], True)
            self.assertGreater(parsed["coverage"]["manualChecklistTotal"], 0)

            # Verify contact_sheet.png is a real, non-blank PNG image
            if HAS_PIL:
                from PIL import Image

                self.assertEqual(sheet_path.name, "contact_sheet.png")
                with Image.open(sheet_path) as im:
                    self.assertGreater(im.width, 600)
                    self.assertGreater(im.height, 400)
                    extrema = im.getextrema()
                    # Non-constant pixels across R, G, B channels
                    self.assertTrue(any(hi - lo > 100 for lo, hi in extrema))

            # Also verify SVG fallback renderer produces valid SVG
            svg_path = render_contact_sheet_svg(
                tiles=[
                    ContactSheetTile(
                        vector_id="svg_test",
                        description="SVG fallback check",
                        usb_verdict="PASS",
                        optical_verdict="PASS",
                        overall_verdict="PASS",
                        expected_ui_rgb=[(200, 50, 50)] * 16,
                        key_verdicts_ui=["PASS"] * 16,
                        key_deltas_ui=[2.0] * 16,
                        roi_image=None,
                        summary_note="ok",
                    )
                ],
                report_data=result.report_data,
                out_path=out_dir / "fallback.svg",
            )
            svg_txt = svg_path.read_text(encoding="utf-8")
            self.assertIn("<svg", svg_txt)
            self.assertIn("svg_test", svg_txt)

    def test_fault_dead_led_usb_ack_pass_but_optical_fail(self) -> None:
        """CRITICAL ANTI-FALSE-PASS: USB ACK PASS + dark physical LED SW5 MUST verdict FAIL!"""
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            faults=SyntheticFaultConfig(dead_leds=frozenset({5})),
            seed=42,
        )
        with dev, cam:
            result = run_optical_suite(camera=cam, device=dev, calibration=cal, suite="standard")

        self.assertEqual(result.overall_verdict, "FAIL")
        sw5_step = next(s for s in result.report_data["steps"] if s["vectorId"] == "std_led_walk_sw05")
        # Channel 1 (USB protocol) succeeded, Channel 3 (Optical) FAILED -> overall FAIL!
        self.assertEqual(sw5_step["usbVerdict"], "PASS")
        self.assertEqual(sw5_step["opticalVerdict"], "FAIL")
        self.assertEqual(sw5_step["verdict"], "FAIL")
        diag_text = " ".join(sw5_step["diagnoses"])
        self.assertIn("SW5", diag_text)
        self.assertIn("dark", diag_text.lower())

    def test_fault_rotated_board_detected_and_diagnosed(self) -> None:
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            faults=SyntheticFaultConfig(physical_rotation_deg=90),
            seed=42,
        )
        with dev, cam:
            result = run_optical_suite(camera=cam, device=dev, calibration=cal, suite="holdout")

        self.assertEqual(result.overall_verdict, "FAIL")
        all_diags = " ".join(result.report_data["aggregateDiagnoses"]).lower()
        self.assertIn("rotated", all_diags)

    def test_fault_channel_swap_rg_detected_and_diagnosed(self) -> None:
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            faults=SyntheticFaultConfig(channel_swap=(1, 0, 2)),
            seed=42,
        )
        with dev, cam:
            result = run_optical_suite(camera=cam, device=dev, calibration=cal, suite="holdout")

        self.assertEqual(result.overall_verdict, "FAIL")
        all_diags = " ".join(result.report_data["aggregateDiagnoses"]).lower()
        self.assertIn("channel swap", all_diags)
        self.assertIn("g/r/b", all_diags)

    def test_fault_missing_camera_verdicts_unknown_never_pass(self) -> None:
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            faults=SyntheticFaultConfig(disconnected=True),
            seed=42,
        )
        with dev:
            with self.assertRaises(RuntimeError):
                cam.open()
            result = run_optical_suite(camera=cam, device=dev, calibration=cal, suite="holdout")

        self.assertEqual(result.overall_verdict, "UNKNOWN")
        for step in result.report_data["steps"]:
            self.assertNotEqual(step["verdict"], "PASS")
            self.assertEqual(step["opticalVerdict"], "UNKNOWN")

    def test_fault_saturated_exposure_verdicts_unknown_never_pass(self) -> None:
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(
            led_state_provider=dev.get_hw_leds,
            faults=SyntheticFaultConfig(saturated_exposure=True),
            seed=42,
        )
        with dev, cam:
            result = run_optical_suite(camera=cam, device=dev, calibration=cal, suite="holdout")

        self.assertEqual(result.overall_verdict, "UNKNOWN")
        for step in result.report_data["steps"]:
            self.assertNotEqual(step["verdict"], "PASS")
            self.assertEqual(step["optical"]["reason"], "sensor_saturation_clipping")

    def test_privacy_allow_camera_gate_and_strict_roi_crop(self) -> None:
        # 1. Real webcam source MUST refuse to open without allow_camera=True
        cam_real = OpenCVCameraSource(device_index=0, allow_camera=False)
        self.assertFalse(cam_real.save_full_frame)
        with self.assertRaises(PermissionError):
            cam_real.open()
        self.assertFalse(cam_real.is_open)

        # 2. ROI-cropped frames strictly match board crop bounding box (no full room frame!)
        cal = self._calibrate_clean()
        dev = SyntheticKeybowDevice()
        cam = SyntheticCameraSource(led_state_provider=dev.get_hw_leds, width=320, height=240, seed=42)
        with dev, cam:
            cam.set_roi_crop(cal.board_crop_bbox)
            frame = cam.read_frame()
            self.assertIsNotNone(frame)
            assert frame is not None
            bx0, by0, bx1, by1 = cal.board_crop_bbox
            self.assertTrue(frame.cropped_to_roi)
            self.assertEqual(frame.width, bx1 - bx0)
            self.assertEqual(frame.height, by1 - by0)
            self.assertLess(frame.width, 320)
            self.assertLess(frame.height, 240)
            self.assertEqual(frame.roi_origin, (bx0, by0))
            self.assertEqual(frame.metadata.get("saveFullFrame"), False)


class TestCLIAndCoverage(unittest.TestCase):
    def test_coverage_matrix_separates_automated_and_manual(self) -> None:
        matrix = build_coverage_matrix()
        auto = [m for m in matrix if m["automation"] != "manual_only"]
        manual = [m for m in matrix if m["automation"] == "manual_only"]
        self.assertGreaterEqual(len(auto), 10)
        self.assertGreaterEqual(len(manual), 3)

    def test_cli_end_to_end_synthetic_workflow(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cal_path = Path(tmp) / "calibration.json"
            out_dir = Path(tmp) / "out"

            rc_cov = cli_main(["coverage", "--json"])
            self.assertEqual(rc_cov, 0)

            rc_cal = cli_main(["calibrate", "--synthetic", "--out", str(cal_path)])
            self.assertEqual(rc_cal, 0)
            self.assertTrue(cal_path.is_file())

            rc_run = cli_main(
                [
                    "run",
                    "--synthetic",
                    "--calibration",
                    str(cal_path),
                    "--suite",
                    "holdout",
                    "--out-dir",
                    str(out_dir),
                ]
            )
            self.assertEqual(rc_run, 0)
            self.assertTrue((out_dir / "optical_report.json").is_file())
            self.assertTrue((out_dir / "optical_report.md").is_file())

            # CLI refuses real camera without --allow-camera
            rc_refuse = cli_main(
                [
                    "calibrate",
                    "--camera",
                    "0",
                    "--port",
                    "/dev/null",
                    "--out",
                    str(cal_path),
                ]
            )
            self.assertEqual(rc_refuse, 2)


if __name__ == "__main__":
    unittest.main()
