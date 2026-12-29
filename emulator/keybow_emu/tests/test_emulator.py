"""Comprehensive register-level and end-to-end fidelity tests for keybow_emu."""

from __future__ import annotations

import json
import os
import select
import signal
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from emulator.keybow_emu import (
    DEFAULT_I2C_ADDRESS,
    IS31FL3731Chip,
    KEYBOW2040_LOOKUP,
    Keybow2040Machine,
    hw_index_to_charlieplex_rgb,
    hw_index_to_ui_index,
    render_ansi,
    render_png,
    render_svg,
    ui_index_to_hw_index,
)
from emulator.keybow_emu.is31fl3731_ic import (
    COMMAND_REGISTER,
    CONFIG_BANK,
    ENABLE_OFFSET,
    FRAME_REGISTER,
    PWM_OFFSET,
    SHUTDOWN_REGISTER,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
BOOT_PY = REPO_ROOT / "firmware" / "keybow-studio-bridge" / "boot.py"
CODE_PY = REPO_ROOT / "firmware" / "keybow-studio-bridge" / "code.py"
EXAMPLES_DIR = REPO_ROOT / "examples"


def _select_bank(chip: IS31FL3731Chip, bank: int) -> None:
    chip.write(bytes([COMMAND_REGISTER, bank]))


def _enable_all_leds(chip: IS31FL3731Chip, frame: int) -> None:
    _select_bank(chip, frame)
    chip.write(bytes([ENABLE_OFFSET] + [0xFF] * 18))


def _set_shutdown(chip: IS31FL3731Chip, normal_operation: bool) -> None:
    _select_bank(chip, CONFIG_BANK)
    chip.write(bytes([SHUTDOWN_REGISTER, 1 if normal_operation else 0]))


class TestIS31FL3731Chip(unittest.TestCase):
    """Register-level silicon fidelity tests for IS31FL3731 @ 0x74."""

    def test_power_on_shutdown_keeps_leds_dark_even_with_pwm_255(self) -> None:
        chip = IS31FL3731Chip()
        self.assertEqual(chip.address, DEFAULT_I2C_ADDRESS)
        self.assertTrue(chip.is_in_shutdown)
        self.assertEqual(chip.shutdown_register, 0)

        # Enable all LEDs and set all PWM channels to 255 in frame 0 WITHOUT clearing shutdown
        _enable_all_leds(chip, 0)
        _select_bank(chip, 0)
        chip.write(bytes([PWM_OFFSET] + [255] * 144))

        # Must remain completely dark because Shutdown register 0x0A is still 0!
        self.assertEqual(chip.decode_keybow_leds(), [(0, 0, 0)] * 16)

        # Now clear software shutdown (reg 0x0A = 1): all 16 LEDs illuminate to white
        _set_shutdown(chip, True)
        self.assertFalse(chip.is_in_shutdown)
        self.assertEqual(chip.decode_keybow_leds(), [(255, 255, 255)] * 16)

    def test_disabled_enable_bits_keep_leds_dark(self) -> None:
        chip = IS31FL3731Chip()
        _set_shutdown(chip, True)

        # Write PWM values for SW0 WITHOUT setting LED Enable bits (0x00..0x11 remain 0x00)
        r_addr, g_addr, b_addr = hw_index_to_charlieplex_rgb(0)
        _select_bank(chip, 0)
        chip.write(bytes([PWM_OFFSET + r_addr, 200]))
        chip.write(bytes([PWM_OFFSET + g_addr, 150]))
        chip.write(bytes([PWM_OFFSET + b_addr, 100]))

        self.assertEqual(chip.decode_keybow_leds()[0], (0, 0, 0))

        # Enable ONLY the Green channel bit for SW0
        g_byte, g_bit = divmod(g_addr, 8)
        chip.write(bytes([ENABLE_OFFSET + g_byte, 1 << g_bit]))
        self.assertEqual(chip.decode_keybow_leds()[0], (0, 150, 0))

        # Enable Red and Blue bits too
        r_byte, r_bit = divmod(r_addr, 8)
        b_byte, b_bit = divmod(b_addr, 8)
        chip.write(bytes([ENABLE_OFFSET + r_byte, 1 << r_bit]))
        chip.write(bytes([ENABLE_OFFSET + b_byte, 1 << b_bit]))
        self.assertEqual(chip.decode_keybow_leds()[0], (200, 150, 100))

    def test_inactive_frame_bank_does_not_affect_visible_output_until_switched(self) -> None:
        chip = IS31FL3731Chip()
        _enable_all_leds(chip, 0)
        _enable_all_leds(chip, 1)
        _set_shutdown(chip, True)

        # Display frame is 0; write bright cyan into frame 1
        r_addr, g_addr, b_addr = hw_index_to_charlieplex_rgb(7)
        _select_bank(chip, 1)
        chip.write(bytes([PWM_OFFSET + r_addr, 10]))
        chip.write(bytes([PWM_OFFSET + g_addr, 220]))
        chip.write(bytes([PWM_OFFSET + b_addr, 240]))

        # Frame 0 is still active -> SW7 must still be dark!
        self.assertEqual(chip.display_frame, 0)
        self.assertEqual(chip.decode_keybow_leds()[7], (0, 0, 0))

        # Switch Display Frame register (bank 0x0B, reg 0x01) to frame 1
        _select_bank(chip, CONFIG_BANK)
        chip.write(bytes([FRAME_REGISTER, 1]))
        self.assertEqual(chip.display_frame, 1)
        self.assertEqual(chip.decode_keybow_leds()[7], (10, 220, 240))

    def test_all_16_keybow_charlieplex_addresses_and_readback(self) -> None:
        chip = IS31FL3731Chip()
        _enable_all_leds(chip, 0)
        _set_shutdown(chip, True)

        expected = []
        _select_bank(chip, 0)
        for hw_idx in range(16):
            r = 10 + hw_idx * 15
            g = 250 - hw_idx * 12
            b = (hw_idx * 37 + 19) % 256
            expected.append((r, g, b))
            # Verify exact formula: table_idx = 4*(3 - (k%4)) + (k//4)
            table_idx = 4 * (3 - (hw_idx % 4)) + (hw_idx // 4)
            r_addr, g_addr, b_addr = KEYBOW2040_LOOKUP[table_idx]
            self.assertEqual((r_addr, g_addr, b_addr), hw_index_to_charlieplex_rgb(hw_idx))
            chip.write(bytes([PWM_OFFSET + r_addr, r]))
            chip.write(bytes([PWM_OFFSET + g_addr, g]))
            chip.write(bytes([PWM_OFFSET + b_addr, b]))

        self.assertEqual(chip.decode_keybow_leds(), expected)

        # Verify I2C write_then_readinto register readback
        buf = bytearray(1)
        chip.write_then_readinto(bytes([COMMAND_REGISTER]), buf)
        self.assertEqual(buf[0], 0)
        r0_addr = hw_index_to_charlieplex_rgb(0)[0]
        chip.write_then_readinto(bytes([PWM_OFFSET + r0_addr]), buf)
        self.assertEqual(buf[0], expected[0][0])

        snap = chip.get_register_snapshot()
        self.assertEqual(snap["enabled_led_count"], 144)
        self.assertEqual(snap["nonzero_pwm_count"], 48)
        self.assertFalse(snap["shutdown"])
        self.assertGreater(snap["tx_count"], 48)

    def test_rotation_coordinate_bijectivity(self) -> None:
        for rot in (0, 90, 180, 270):
            seen_ui = set()
            for hw in range(16):
                ui = hw_index_to_ui_index(hw, rot)
                seen_ui.add(ui)
                self.assertEqual(ui_index_to_hw_index(ui, rot), hw)
            self.assertEqual(len(seen_ui), 16)
        # Verify corner top-left mapping matches hardware docs
        self.assertEqual(hw_index_to_ui_index(3, 0), 0)
        self.assertEqual(hw_index_to_ui_index(0, 90), 0)
        self.assertEqual(hw_index_to_ui_index(12, 180), 0)
        self.assertEqual(hw_index_to_ui_index(15, 270), 0)


class TestBootPyExecution(unittest.TestCase):
    """Execute actual unchanged firmware/keybow-studio-bridge/boot.py."""

    def test_normal_boot_enables_console_data_and_keeps_usb_drive(self) -> None:
        with Keybow2040Machine(realtime=False) as machine:
            result = machine.load_and_run_boot(BOOT_PY)
            self.assertTrue(result["boot_executed"])
            self.assertTrue(result["console_enabled"])
            self.assertTrue(result["data_enabled"])
            self.assertTrue(result["usb_drive_enabled"])
            self.assertFalse(result["safe_mode_triggered"])
            # Confirm SW0 was properly released by boot.py's finally: sw0.deinit()
            self.assertEqual(machine.gpio._claimed, {})

        # Verify sys.modules is spotless after exit
        self.assertNotIn("board", sys.modules)
        self.assertNotIn("usb_cdc", sys.modules)

    def test_sw0_held_triggers_safe_mode_disabling_data_cdc(self) -> None:
        with Keybow2040Machine(realtime=False) as machine:
            machine.set_key(0, True)  # Hold SW0 during boot
            result = machine.load_and_run_boot(BOOT_PY)
            self.assertTrue(result["console_enabled"])
            self.assertFalse(result["data_enabled"])
            self.assertTrue(result["usb_drive_enabled"])
            self.assertTrue(result["safe_mode_triggered"])
            self.assertIsNone(machine.usb_cdc.data)


class TestFirmwareOverRealPTY(unittest.TestCase):
    """Execute actual unchanged firmware/keybow-studio-bridge/code.py over a real POSIX PTY."""

    def _read_pty_lines(self, fd: int, timeout_s: float = 1.5, min_lines: int = 1) -> list[dict]:
        deadline = time.monotonic() + timeout_s
        buf = bytearray()
        parsed: list[dict] = []
        while time.monotonic() < deadline:
            rem = max(0.01, deadline - time.monotonic())
            ready, _, _ = select.select([fd], [], [], min(rem, 0.05))
            if ready:
                try:
                    chunk = os.read(fd, 4096)
                except BlockingIOError:
                    chunk = b""
                if chunk:
                    buf.extend(chunk)
                    while b"\n" in buf:
                        nl = buf.index(b"\n")
                        raw_line = bytes(buf[:nl]).decode("utf-8", errors="replace").strip()
                        del buf[: nl + 1]
                        if raw_line.startswith("{"):
                            parsed.append(json.loads(raw_line))
            if len(parsed) >= min_lines:
                # Drain briefly for any immediately following line
                r2, _, _ = select.select([fd], [], [], 0.02)
                if not r2:
                    break
        return parsed

    def test_unchanged_code_py_end_to_end_over_posix_pty(self) -> None:
        with Keybow2040Machine(realtime=True, pty_enabled=True) as machine:
            boot_res = machine.load_and_run_boot(BOOT_PY)
            self.assertTrue(boot_res["data_enabled"])
            self.assertIsNotNone(machine.pty_slave_path)

            machine.start_script(CODE_PY)
            slave_fd = os.open(machine.pty_slave_path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
            try:
                # Drain boot announcement if already queued, then explicitly request hello + ping
                _ = self._read_pty_lines(slave_fd, timeout_s=0.3, min_lines=1)

                os.write(slave_fd, b'{"t":"hello","v":1}\n{"t":"ping","id":42}\n')
                msgs = self._read_pty_lines(slave_fd, timeout_s=1.5, min_lines=3)
                types = [m.get("t") for m in msgs]
                self.assertIn("hello", types)
                self.assertIn("state", types)
                self.assertIn("pong", types)
                pong = next(m for m in msgs if m.get("t") == "pong")
                self.assertEqual(pong["id"], 42)

                # Set single LED via NDJSON and verify directly in IS31FL3731 chip PWM registers!
                os.write(slave_fd, b'{"t":"led","k":5,"r":120,"g":200,"b":55}\n')
                deadline = time.monotonic() + 1.5
                while time.monotonic() < deadline and machine.get_leds_hw()[5] != (120, 200, 55):
                    time.sleep(0.01)
                self.assertEqual(machine.get_leds_hw()[5], (120, 200, 55))

                # Send full 16-LED frame (96 hex chars)
                frame_colors = [(i * 16, 255 - i * 16, (i * 29) % 256) for i in range(16)]
                hex_str = "".join(f"{r:02X}{g:02X}{b:02X}" for r, g, b in frame_colors)
                os.write(slave_fd, f'{{"t":"frame","hex":"{hex_str}"}}\n'.encode("utf-8"))
                deadline = time.monotonic() + 1.5
                while time.monotonic() < deadline and machine.get_leds_hw() != frame_colors:
                    time.sleep(0.01)
                self.assertEqual(machine.get_leds_hw(), frame_colors)

                # Set brightness to 50% and verify scaled PWM registers in IS31FL3731!
                expected_half = [((r * 50) // 100, (g * 50) // 100, (b * 50) // 100) for r, g, b in frame_colors]
                os.write(slave_fd, b'{"t":"bright","v":50}\n')
                deadline = time.monotonic() + 1.5
                while time.monotonic() < deadline and machine.get_leds_hw() != expected_half:
                    time.sleep(0.01)
                self.assertEqual(machine.get_leds_hw(), expected_half)

                # Press and release virtual GPIO switches and verify NDJSON key events over PTY
                for hw_k in (0, 7, 15):
                    machine.set_key(hw_k, True)
                    key_msgs = self._read_pty_lines(slave_fd, timeout_s=1.0, min_lines=1)
                    self.assertTrue(
                        any(m.get("t") == "key" and m.get("k") == hw_k and m.get("down") == 1 for m in key_msgs),
                        f"Expected key down for SW{hw_k}, got {key_msgs}",
                    )
                    machine.set_key(hw_k, False)
                    rel_msgs = self._read_pty_lines(slave_fd, timeout_s=1.0, min_lines=1)
                    self.assertTrue(
                        any(m.get("t") == "key" and m.get("k") == hw_k and m.get("down") == 0 for m in rel_msgs),
                        f"Expected key up for SW{hw_k}, got {rel_msgs}",
                    )
            finally:
                os.close(slave_fd)


class TestDeterministicAndDebounce(unittest.TestCase):
    """Deterministic headless execution, scenario replay, and bounce-chatter rejection."""

    def test_deterministic_scenario_and_debounce_bounce_rejection(self) -> None:
        scenario = {
            "name": "firmware-debounce-and-led",
            "duration_ms": 140,
            "sample_interval_ms": 35,
            "events": [
                {"at_ms": 10, "type": "serial", "line": '{"t":"led","k":3,"r":255,"g":64,"b":12}'},
                {"at_ms": 20, "type": "key", "k": 3, "pressed": True},
                {"at_ms": 80, "type": "key", "k": 3, "pressed": False},
            ],
        }
        # Inject 6ms contact bounce chatter; code.py's 15ms keypad debounce must emit ONE clean press
        cal = {"bounce_chatter_ms": 6.0, "bounce_glitches": 3}
        with Keybow2040Machine(realtime=False, seed=7, calibration=cal) as machine:
            trace = machine.run_script_scenario(CODE_PY, scenario, boot_py_path=BOOT_PY)

        self.assertEqual(trace["final_snapshot"]["leds_hw"][3], [255, 64, 12])
        key_events = [
            json.loads(entry["line"])
            for entry in trace["serial_tx_lines"]
            if '"t":"key"' in entry["line"]
        ]
        downs = [e for e in key_events if e["k"] == 3 and e["down"] == 1]
        ups = [e for e in key_events if e["k"] == 3 and e["down"] == 0]
        self.assertEqual(len(downs), 1, f"Bounce chatter should produce exactly 1 press, got {key_events}")
        self.assertEqual(len(ups), 1, f"Expected exactly 1 release, got {key_events}")


class TestExamplesAndRenderers(unittest.TestCase):
    """Run all 4 standalone examples in deterministic virtual time and verify PNG/SVG/ANSI."""

    def test_rainbow_wave_lights_all_16_leds_and_flashes_on_press(self) -> None:
        scenario = {
            "duration_ms": 160,
            "sample_interval_ms": 40,
            "events": [
                {"at_ms": 60, "type": "key", "k": 4, "pressed": True},
                {"at_ms": 120, "type": "key", "k": 4, "pressed": False},
            ],
        }
        with Keybow2040Machine(realtime=False) as machine:
            trace = machine.run_script_scenario(EXAMPLES_DIR / "rainbow_wave.py", scenario)

        final_leds = trace["final_snapshot"]["leds_hw"]
        lit_count = sum(1 for rgb in final_leds if any(rgb))
        self.assertEqual(lit_count, 16)
        # Verify key 4 flashed very bright white while pressed around 100ms
        pressed_frame = next(f for f in trace["frames"] if f["t_ms"] >= 100.0)
        self.assertGreater(sum(pressed_frame["leds_hw"][4]), 600)

    def test_pomodoro_timer_runs_and_responds_to_controls(self) -> None:
        scenario = {
            "duration_ms": 200,
            "sample_interval_ms": 50,
            "events": [
                # Switch mode twice to Demo (16s), then press SW0 to start
                {"at_ms": 20, "type": "key", "k": 12, "pressed": True},
                {"at_ms": 50, "type": "key", "k": 12, "pressed": False},
                {"at_ms": 80, "type": "key", "k": 0, "pressed": True},
                {"at_ms": 120, "type": "key", "k": 0, "pressed": False},
            ],
        }
        with Keybow2040Machine(realtime=False) as machine:
            trace = machine.run_script_scenario(EXAMPLES_DIR / "pomodoro_timer.py", scenario)

        final_leds = trace["final_snapshot"]["leds_hw"]
        self.assertGreater(sum(1 for rgb in final_leds if any(rgb)), 0)
        self.assertFalse(trace["final_snapshot"]["is31_registers"]["shutdown"])

    def test_macro_deck_emits_real_captured_usb_hid_events(self) -> None:
        scenario = {
            "duration_ms": 180,
            "sample_interval_ms": 45,
            "events": [
                {"at_ms": 20, "type": "key", "k": 3, "pressed": True},   # COMMAND + C
                {"at_ms": 60, "type": "key", "k": 3, "pressed": False},
                {"at_ms": 90, "type": "key", "k": 12, "pressed": True},  # ENTER
                {"at_ms": 130, "type": "key", "k": 12, "pressed": False},
            ],
        }
        with Keybow2040Machine(realtime=False) as machine:
            trace = machine.run_script_scenario(EXAMPLES_DIR / "macro_deck.py", scenario)

        hid_events = trace["hid_events"]
        self.assertEqual(len(hid_events), 2)
        self.assertEqual(hid_events[0]["action"], "send")
        self.assertIn("C", hid_events[0]["names"])
        self.assertEqual(hid_events[1]["names"], ["ENTER"])
        # All 16 macro zone LEDs are lit
        self.assertEqual(sum(1 for rgb in trace["final_snapshot"]["leds_hw"] if any(rgb)), 16)

    def test_reaction_standalone_scores_on_hitting_target_key(self) -> None:
        with Keybow2040Machine(realtime=False) as machine:
            machine.start_script(EXAMPLES_DIR / "reaction_standalone.py")
            machine.step_ms(60)
            leds = machine.get_leds_hw()
            # Find the bright golden target key (255, 225, 45)
            targets = [i for i, rgb in enumerate(leds) if rgb == (255, 225, 45)]
            self.assertEqual(len(targets), 1, f"Expected exactly 1 lit target key, got {leds}")
            first_target = targets[0]

            # Press and release the target key -> target should move and score dot 0 lights green!
            machine.set_key(first_target, True)
            machine.step_ms(50)
            machine.set_key(first_target, False)
            machine.step_ms(50)

            leds_after = machine.get_leds_hw()
            new_targets = [i for i, rgb in enumerate(leds_after) if rgb == (255, 225, 45)]
            self.assertEqual(len(new_targets), 1)
            self.assertNotEqual(new_targets[0], first_target)
            # Score progress LED 0 is green (unless 0 happened to be picked as the new target)
            if new_targets[0] != 0:
                self.assertEqual(leds_after[0], (32, 230, 95))

    def test_png_svg_ansi_renderers_produce_valid_non_blank_output(self) -> None:
        leds = [(i * 15, (255 - i * 14) % 256, 40 + i * 12) for i in range(16)]
        pressed = {0, 15}

        with tempfile.TemporaryDirectory() as tmpdir:
            png_path = Path(tmpdir) / "preview.png"
            render_png(leds, pressed, png_path, rotation=90, title="Render Test", subtitle="ok")
            raw = png_path.read_bytes()
            # Valid PNG signature & IHDR dimensions
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n")
            width, height = struct.unpack(">II", raw[16:24])
            self.assertGreaterEqual(width, 400)
            self.assertGreaterEqual(height, 400)
            self.assertGreater(len(raw), 4000)

        svg = render_svg(leds, pressed, rotation=180, title="SVG Test")
        self.assertTrue(svg.startswith("<svg "))
        self.assertIn("SW0", svg)
        self.assertIn("SW15", svg)
        self.assertIn("PRESS", svg)

        ansi = render_ansi(leds, pressed, rotation=270)
        self.assertIn("\x1b[48;2;", ansi)
        self.assertIn("SW 0", ansi.replace("[SW 0]", "SW 0"))
        self.assertIn("PRESS", ansi)

    def test_cli_pty_mode_prints_machine_parseable_handshake_line(self) -> None:
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "emulator.keybow_emu",
                "run",
                str(CODE_PY),
                "--boot",
                str(BOOT_PY),
                "--pty",
                "--duration-ms",
                "400",
            ],
            cwd=str(REPO_ROOT),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            assert proc.stdout is not None
            first_line = proc.stdout.readline().strip()
            self.assertTrue(
                first_line.startswith("KEYBOW_EMU_PTY=/dev/"),
                f"Expected KEYBOW_EMU_PTY=/dev/..., got {first_line!r}",
            )
            rc = proc.wait(timeout=5.0)
            self.assertEqual(rc, 0)
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
                proc.wait(timeout=3.0)
            if proc.stdout is not None:
                proc.stdout.close()
            if proc.stderr is not None:
                proc.stderr.close()


if __name__ == "__main__":
    unittest.main()
