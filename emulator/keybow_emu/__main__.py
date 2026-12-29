"""CLI entrypoint for Keybow 2040 hardware emulator.

Usage:
  python3 -m emulator.keybow_emu run <script.py>
      [--boot boot.py] [--pty] [--tui]
      [--screenshot out.png] [--svg out.svg] [--trace out.json]
      [--scenario scenario.json] [--duration-ms N]
      [--rotation 0|90|180|270] [--calibration cal.json]
"""

from __future__ import annotations

import argparse
import json
import select
import signal
import sys
import termios
import time
import tty
from pathlib import Path
from typing import Any

from .is31fl3731_ic import ui_index_to_hw_index
from .machine import Keybow2040Machine
from .render import render_ansi, render_png, render_svg

# 4x4 desktop keyboard shortcuts matching Keybow Wonder Studio UI row-major layout
_TUI_KEYMAP: dict[str, int] = {
    "1": 0, "2": 1, "3": 2, "4": 3,
    "q": 4, "w": 5, "e": 6, "r": 7,
    "a": 8, "s": 9, "d": 10, "f": 11,
    "z": 12, "x": 13, "c": 14, "v": 15,
}


def _load_json(path: str | None) -> dict[str, Any] | None:
    if not path:
        return None
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _write_outputs(
    machine: Keybow2040Machine,
    *,
    script_path: Path,
    rotation: int,
    screenshot_path: str | None,
    svg_path: str | None,
    trace_path: str | None,
    trace_payload: dict[str, Any] | None,
) -> None:
    leds_hw = machine.get_leds_hw()
    pressed_hw = machine.gpio.get_pressed_set()
    title = f"Keybow 2040: {script_path.name}"
    subtitle = f"I2C tx={machine.is31.tx_count}"

    if screenshot_path:
        render_png(
            leds_hw,
            pressed_hw,
            screenshot_path,
            rotation=rotation,
            title=title,
            subtitle=subtitle,
        )
    if svg_path:
        svg_str = render_svg(leds_hw, pressed_hw, rotation=rotation, title=title)
        dest = Path(svg_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(svg_str, encoding="utf-8")
    if trace_path:
        payload = trace_payload if trace_payload is not None else {
            "script": str(script_path),
            "rotation": rotation,
            "final_snapshot": machine.get_state_snapshot(),
            "hid_events": machine.get_hid_events(),
        }
        dest = Path(trace_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def _run_interactive_tui(
    machine: Keybow2040Machine,
    *,
    script_path: Path,
    rotation: int,
    duration_ms: float | None,
    stop_flag: list[bool],
) -> None:
    """Interactive ANSI truecolor TUI with 1234/qwer/asdf/zxcv key toggles."""
    stdin_is_tty = sys.stdin.isatty()
    old_tty = None
    if stdin_is_tty:
        old_tty = termios.tcgetattr(sys.stdin.fileno())
        tty.setcbreak(sys.stdin.fileno())

    start = time.monotonic()
    toggled: set[int] = set()
    try:
        while not stop_flag[0]:
            if duration_ms is not None and (time.monotonic() - start) * 1000.0 >= duration_ms:
                break

            if stdin_is_tty:
                ready, _, _ = select.select([sys.stdin], [], [], 0.05)
                if ready:
                    ch = sys.stdin.read(1).lower()
                    if ch in ("\x03", "\x04"):  # Ctrl+C / Ctrl+D
                        break
                    if ch in _TUI_KEYMAP:
                        ui_idx = _TUI_KEYMAP[ch]
                        hw_idx = ui_index_to_hw_index(ui_idx, rotation)
                        if hw_idx in toggled:
                            toggled.remove(hw_idx)
                            machine.set_key(hw_idx, False)
                        else:
                            toggled.add(hw_idx)
                            machine.set_key(hw_idx, True)
            else:
                time.sleep(0.05)

            frame_ansi = render_ansi(
                machine.get_leds_hw(),
                machine.gpio.get_pressed_set(),
                rotation=rotation,
            )
            pty_info = f" | PTY: {machine.pty_slave_path}" if machine.pty_slave_path else ""
            header = (
                f"\x1b[2J\x1b[HKeybow 2040 Emulator — {script_path.name}"
                f" (rot {rotation}deg, I2C tx={machine.is31.tx_count}{pty_info})\n"
                "Keys: [1234 / qwer / asdf / zxcv] toggle press | Ctrl+C to quit\n\n"
            )
            sys.stdout.write(header + frame_ansi + "\n")
            sys.stdout.flush()
    finally:
        if old_tty is not None:
            termios.tcsetattr(sys.stdin.fileno(), termios.TCSADRAIN, old_tty)


def _cmd_run(args: argparse.Namespace) -> int:
    script_path = Path(args.script)
    if not script_path.exists():
        print(f"Error: script not found: {script_path}", file=sys.stderr)
        return 2

    calibration = _load_json(args.calibration)
    scenario = _load_json(args.scenario)
    rotation = int(args.rotation)

    stop_flag = [False]

    def _handle_sig(signum: int, frame: Any) -> None:
        stop_flag[0] = True

    signal.signal(signal.SIGINT, _handle_sig)
    signal.signal(signal.SIGTERM, _handle_sig)

    # Real-time mode for --pty or interactive --tui (when no scenario file is given)
    use_realtime = bool(args.pty or (args.tui and scenario is None and args.duration_ms is None))

    if use_realtime:
        machine = Keybow2040Machine(
            realtime=True,
            pty_enabled=bool(args.pty),
            calibration=calibration,
        )
        try:
            if args.boot:
                machine.load_and_run_boot(args.boot)
            machine.start_script(script_path)

            if args.pty and machine.pty_slave_path:
                # Machine-parseable handshake line flushed immediately for bridges & test harnesses
                sys.stdout.write(f"KEYBOW_EMU_PTY={machine.pty_slave_path}\n")
                sys.stdout.flush()

            if args.tui:
                _run_interactive_tui(
                    machine,
                    script_path=script_path,
                    rotation=rotation,
                    duration_ms=args.duration_ms,
                    stop_flag=stop_flag,
                )
            else:
                start = time.monotonic()
                while not stop_flag[0]:
                    if args.duration_ms is not None and (time.monotonic() - start) * 1000.0 >= args.duration_ms:
                        break
                    time.sleep(0.02)

            _write_outputs(
                machine,
                script_path=script_path,
                rotation=rotation,
                screenshot_path=args.screenshot,
                svg_path=args.svg,
                trace_path=args.trace,
                trace_payload=None,
            )
        finally:
            machine.stop()
        return 0

    # Deterministic headless mode
    machine = Keybow2040Machine(
        realtime=False,
        pty_enabled=False,
        calibration=calibration,
    )
    trace_payload: dict[str, Any] | None = None
    try:
        if scenario is not None:
            if args.duration_ms is not None:
                scenario = dict(scenario)
                scenario["duration_ms"] = args.duration_ms
            if "rotation" not in scenario:
                scenario = dict(scenario)
                scenario["rotation"] = rotation
            trace_payload = machine.run_script_scenario(
                script_path,
                scenario,
                boot_py_path=args.boot,
            )
            # Final snapshot already captured before stop() in run_script_scenario
            final_leds = [tuple(rgb) for rgb in trace_payload["final_snapshot"]["leds_hw"]]
            final_pressed = set(trace_payload["final_snapshot"]["keys_pressed"])
            if args.screenshot:
                render_png(
                    final_leds,
                    final_pressed,
                    args.screenshot,
                    rotation=rotation,
                    title=f"Keybow 2040: {script_path.name}",
                    subtitle=f"t={trace_payload['duration_ms']:.0f}ms",
                )
            if args.svg:
                svg_str = render_svg(
                    final_leds,
                    final_pressed,
                    rotation=rotation,
                    title=f"Keybow 2040: {script_path.name}",
                )
                Path(args.svg).parent.mkdir(parents=True, exist_ok=True)
                Path(args.svg).write_text(svg_str, encoding="utf-8")
            if args.trace:
                Path(args.trace).parent.mkdir(parents=True, exist_ok=True)
                Path(args.trace).write_text(json.dumps(trace_payload, indent=2) + "\n", encoding="utf-8")
            if args.tui or not (args.screenshot or args.svg or args.trace):
                print(render_ansi(final_leds, final_pressed, rotation=rotation))
        else:
            if args.boot:
                machine.load_and_run_boot(args.boot)
            machine.start_script(script_path)
            duration_ms = float(args.duration_ms) if args.duration_ms is not None else 500.0
            if duration_ms > 0:
                machine.step_ms(duration_ms)
            _write_outputs(
                machine,
                script_path=script_path,
                rotation=rotation,
                screenshot_path=args.screenshot,
                svg_path=args.svg,
                trace_path=args.trace,
                trace_payload=None,
            )
            if args.tui or not (args.screenshot or args.svg or args.trace):
                print(
                    render_ansi(
                        machine.get_leds_hw(),
                        machine.gpio.get_pressed_set(),
                        rotation=rotation,
                    )
                )
    finally:
        machine.stop()

    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="keybow_emu",
        description="Register-accurate Pimoroni Keybow 2040 CircuitPython hardware emulator.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    run_p = sub.add_parser("run", help="Run an unchanged CircuitPython script on the virtual Keybow 2040.")
    run_p.add_argument("script", help="Path to CircuitPython script (e.g. code.py or examples/rainbow_wave.py)")
    run_p.add_argument("--boot", default=None, help="Optional boot.py to execute before script")
    run_p.add_argument("--pty", action="store_true", help="Expose usb_cdc.data on a real POSIX PTY")
    run_p.add_argument("--tui", action="store_true", help="Render 24-bit ANSI terminal view")
    run_p.add_argument("--screenshot", default=None, help="Save visual PNG render of final LED state")
    run_p.add_argument("--svg", default=None, help="Save visual SVG render of final LED state")
    run_p.add_argument("--trace", default=None, help="Save JSON trace / hardware snapshot")
    run_p.add_argument("--scenario", default=None, help="JSON scenario file with timed key/serial events")
    run_p.add_argument("--duration-ms", type=float, default=None, help="Run duration in milliseconds")
    run_p.add_argument(
        "--rotation",
        type=int,
        choices=(0, 90, 180, 270),
        default=0,
        help="Physical Keybow rotation in degrees (0=USB-C top)",
    )
    run_p.add_argument("--calibration", default=None, help="Optional calibration JSON (jitter/bounce)")
    run_p.set_defaults(func=_cmd_run)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
