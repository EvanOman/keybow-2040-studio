"""Unified developer and user CLI (`keybowctl`) for Keybow 2040 Studio.

Zero required third-party dependencies (Python >= 3.10 stdlib only).

Subcommands:
  keybowctl emu ...           Run the Python CircuitPython Keybow 2040 emulator
  keybowctl studio ...        Launch the local HTTP + WebSocket studio bridge (supports --emu)
  keybowctl diff record ...   Record a versioned differential trace (emu or physical serial)
  keybowctl diff compare ...  Compare baseline vs candidate traces with tolerances & calibration
  keybowctl rp2040-probe ...  Run the Node/rp2040js ARM Cortex-M0+ CPU-level emulation probe
  keybowctl firmware backup   Safely back up CIRCUITPY before updating firmware
  keybowctl firmware install  Safely install Keybow Studio firmware onto CIRCUITPY
"""

from __future__ import annotations

import importlib.util
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Callable, Optional, Sequence

from keybowctl import __version__

REPO_ROOT = Path(__file__).resolve().parent.parent

TOP_HELP = """usage: keybowctl [-h] [--version] <command> [args...]

Unified CLI toolkit for Pimoroni Keybow 2040 (PIM565) emulation, studio bridge,
firmware management, and simulator-vs-hardware differential testing.

commands:
  emu            Run the register-accurate CircuitPython Keybow 2040 emulator
  studio         Start the local HTTP + WebSocket studio bridge (supports --emu, --port, --http-port)
  diff           Differential simulator-vs-real-board test harness (`record` | `compare`)
  optical        Webcam optical hardware-in-the-loop (HIL) calibration & verification bench
  rp2040-probe   Run the CPU-level ARM Cortex-M0+ (`rp2040js`) hardware probe
  firmware       Safe CIRCUITPY firmware utilities (`backup` | `install`)

examples:
  keybowctl studio --emu --http-port 4173
  keybowctl emu run examples/rainbow_wave.py --duration-ms 500 --screenshot out.png
  keybowctl diff record --target emu --out emu.trace.json
  keybowctl optical calibrate --synthetic --out cal.json
  keybowctl optical run --synthetic --calibration cal.json --out-dir .optical-hil-runs/smoke
  keybowctl firmware backup --dry-run

Run `keybowctl <command> --help` for detailed options on each subcommand.
"""

DIFF_HELP = """usage: keybowctl diff <subcommand> [args...]

Differential simulator-vs-real-board verification harness.

subcommands:
  record     Execute canonical test vectors against `--target emu` or `--target serial`
  compare    Compare baseline vs candidate traces against tolerances and emit calibration patch

examples:
  keybowctl diff record --target emu --out emu.trace.json
  keybowctl diff compare diff_harness/fixtures/sample_emu_baseline.trace.json diff_harness/fixtures/sample_real_synthetic_fixture.trace.json
"""

FIRMWARE_HELP = """usage: keybowctl firmware <subcommand> [args...]

Safe CIRCUITPY firmware backup and installation helpers (always preserves CIRCUITPY + REPL).

subcommands:
  backup     Back up /Volumes/CIRCUITPY to a timestamped folder and .tar.gz archive
  install    Back up CIRCUITPY, verify adafruit_is31fl3731, and install boot.py + code.py

examples:
  keybowctl firmware backup --dry-run
  keybowctl firmware install --target /Volumes/CIRCUITPY
"""


def _ensure_repo_on_syspath() -> None:
    root_str = str(REPO_ROOT)
    if root_str not in sys.path:
        sys.path.insert(0, root_str)


def _run_subprocess(cmd: list[str], *, cwd: Optional[Path] = None) -> int:
    env = os.environ.copy()
    existing_py = env.get("PYTHONPATH", "")
    root_str = str(REPO_ROOT)
    env["PYTHONPATH"] = f"{root_str}{os.pathsep}{existing_py}" if existing_py else root_str
    proc = subprocess.run(cmd, cwd=str(cwd or REPO_ROOT), env=env, check=False)
    return int(proc.returncode)


def dispatch_emu(
    args: Sequence[str],
    *,
    runner_fn: Callable[..., int] = _run_subprocess,
) -> int:
    _ensure_repo_on_syspath()
    if importlib.util.find_spec("emulator.keybow_emu") is None:
        print(
            "Error: Python CircuitPython emulator (`emulator.keybow_emu`) is not installed in this checkout.\n"
            "Ensure `emulator/keybow_emu/` is present on PYTHONPATH or install the full repository.",
            file=sys.stderr,
        )
        return 2
    return runner_fn([sys.executable, "-m", "emulator.keybow_emu", *args])


def dispatch_studio(
    args: Sequence[str],
    *,
    bridge_main: Optional[Callable[[list[str]], int]] = None,
) -> int:
    _ensure_repo_on_syspath()
    if bridge_main is None:
        from bridge import keybow_bridge

        bridge_main = keybow_bridge.main
    return int(bridge_main(list(args)))


def dispatch_diff(
    args: Sequence[str],
    *,
    record_main: Optional[Callable[[list[str]], int]] = None,
    compare_main: Optional[Callable[[list[str]], int]] = None,
) -> int:
    if not args or args[0] in ("-h", "--help"):
        print(DIFF_HELP, end="")
        return 0

    sub = args[0]
    rest = list(args[1:])
    _ensure_repo_on_syspath()

    if sub == "record":
        if record_main is None:
            from diff_harness import runner as diff_runner

            record_main = diff_runner.main
        return int(record_main(rest))

    if sub == "compare":
        if compare_main is None:
            from diff_harness import compare as diff_compare

            compare_main = diff_compare.main
        return int(compare_main(rest))

    print(f"Error: unknown diff subcommand {sub!r}\n", file=sys.stderr)
    print(DIFF_HELP, file=sys.stderr, end="")
    return 2


def dispatch_optical(
    args: Sequence[str],
    *,
    optical_main: Optional[Callable[[list[str]], int]] = None,
) -> int:
    _ensure_repo_on_syspath()
    if optical_main is None:
        from optical_hil import __main__ as optical_cli

        optical_main = optical_cli.main
    return int(optical_main(list(args)))


def dispatch_rp2040_probe(
    args: Sequence[str],
    *,
    runner_fn: Callable[..., int] = _run_subprocess,
) -> int:
    probe_script = REPO_ROOT / "emulator" / "rp2040-cpu" / "run-probe.mjs"
    if not probe_script.is_file():
        print(
            f"Error: RP2040 CPU probe script not found at {probe_script}",
            file=sys.stderr,
        )
        return 2
    node_bin = shutil.which("node")
    if not node_bin:
        print("Error: Node.js (`node`) is required to run `keybowctl rp2040-probe`.", file=sys.stderr)
        return 2
    rp2040_modules = REPO_ROOT / "emulator" / "rp2040-cpu" / "node_modules" / "rp2040js"
    if not rp2040_modules.exists():
        print(
            "Error: rp2040js is not installed yet for the ARM Cortex-M0+ CPU probe.\n"
            "Install it once with:\n"
            "  (cd emulator/rp2040-cpu && npm install)",
            file=sys.stderr,
        )
        return 2
    return runner_fn([node_bin, str(probe_script), *args])


def dispatch_firmware(
    args: Sequence[str],
    *,
    runner_fn: Callable[..., int] = _run_subprocess,
) -> int:
    if not args or args[0] in ("-h", "--help"):
        print(FIRMWARE_HELP, end="")
        return 0

    sub = args[0]
    rest = list(args[1:])
    script_map = {
        "backup": REPO_ROOT / "scripts" / "backup-circuitpy.sh",
        "install": REPO_ROOT / "scripts" / "install-firmware.sh",
    }
    script_path = script_map.get(sub)
    if script_path is None:
        print(f"Error: unknown firmware subcommand {sub!r}\n", file=sys.stderr)
        print(FIRMWARE_HELP, file=sys.stderr, end="")
        return 2
    if not script_path.is_file():
        print(f"Error: firmware script not found at {script_path}", file=sys.stderr)
        return 2
    return runner_fn(["bash", str(script_path), *rest])


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if not args or args[0] in ("-h", "--help"):
        print(TOP_HELP, end="")
        return 0
    if args[0] in ("-V", "--version"):
        print(f"keybowctl {__version__}")
        return 0

    cmd = args[0]
    rest = args[1:]

    if cmd == "emu":
        return dispatch_emu(rest)
    if cmd == "studio":
        return dispatch_studio(rest)
    if cmd == "diff":
        return dispatch_diff(rest)
    if cmd == "optical":
        return dispatch_optical(rest)
    if cmd == "rp2040-probe":
        return dispatch_rp2040_probe(rest)
    if cmd == "firmware":
        return dispatch_firmware(rest)

    print(f"Error: unknown command {cmd!r}\n", file=sys.stderr)
    print(TOP_HELP, file=sys.stderr, end="")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
