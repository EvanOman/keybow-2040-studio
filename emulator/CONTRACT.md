# Keybow 2040 Emulator & Tooling Shared Contract (Frozen v1)

This contract aligns `py-hw-emulator`, `rp2040-cpu-emu`, and `diff-cli-kit` so all modules integrate without conflicts.

## 1. Python Package Layout (Runnable directly from repo root via `PYTHONPATH=.` or `pip install -e .`)
- `emulator/keybow_emu/` (importable as `emulator.keybow_emu` AND via `pyproject.toml` package mapping as `keybow_emu`)
  - `emulator/keybow_emu/is31fl3731_ic.py`:
    - `class IS31FL3731Chip`: register-accurate I2C device at `address=0x74` (8 picture frames `0x00..0x07`, function bank `0x0B`, command register `0xFD`, Enable `0x00..0x11`, Blink `0x12..0x23`, PWM `0x24..0xB3`, Mode `0x00`, Display Frame `0x01`, Shutdown `0x0A`).
    - `write(data: bytes) -> None`
    - `write_then_readinto(out_buf: bytes, in_buf: bytearray) -> None`
    - `decode_keybow_leds(frame: int | None = None) -> list[tuple[int, int, int]]` (length 16 in HW index `0..15`, returns `(0, 0, 0)` for any LED that is disabled in Enable bits OR when Shutdown register `0x0A == 0`!).
    - `get_register_snapshot() -> dict` (active bank, display frame, shutdown, mode, raw pwm/enable counts).
  - `emulator/keybow_emu/machine.py`:
    - `class Keybow2040Machine`: full virtual board combining `VirtualClock`, `RP2040GPIO` (`SW0..SW15` = GPIO21..GPIO6 active-low Pull.UP, `USER_SW` = GPIO23, `SDA` = GPIO4, `SCL` = GPIO5), `VirtualI2CBus` (with `IS31FL3731Chip` at `0x74`), `VirtualUSBCDC` (`console` + `data` with optional POSIX PTY endpoint), `VirtualUSBHID` (captures Keyboard reports/keycodes), and `VirtualStorage` (`boot.py` mount/lockout tracking).
    - `Keybow2040Machine(realtime: bool = False, debounce_s: float = 0.015, seed: int = 0, pty_enabled: bool = False, calibration: dict | None = None)`
    - `pty_slave_path: str | None` (populated when `pty_enabled=True`)
    - `set_key(hw_index: int, pressed: bool) -> None`
    - `get_leds_hw() -> list[tuple[int, int, int]]` (decoded directly from `IS31FL3731Chip` registers!)
    - `get_leds_ui(rotation: int = 0) -> list[tuple[int, int, int]]`
    - `get_hid_events() -> list[dict]`
    - `get_state_snapshot() -> dict` (clock_ms, boot_state, usb_cdc_config, keys_pressed, leds_hw, is31_registers, i2c_tx_count, hid_events_count)
    - `load_and_run_boot(boot_py_path: str | Path) -> dict` (executes real unchanged `boot.py` and returns boot config: `console_enabled`, `data_enabled`, `usb_drive_enabled`, `safe_mode_triggered`)
    - `start_script(code_py_path: str | Path) -> None` / `step_ms(ms: float) -> None` / `stop() -> None`
    - `run_script_scenario(code_py_path: str | Path, scenario: dict, boot_py_path: str | Path | None = None) -> dict` (deterministic headless execution returning trace dict + final snapshot)
  - `emulator/keybow_emu/render.py`:
    - `render_png(leds_hw: list[tuple[int, int, int]], pressed_hw: set[int], out_path: str | Path, rotation: int = 0, title: str = "Keybow 2040 Emulator", subtitle: str = "") -> Path`
    - `render_svg(leds_hw: list[tuple[int, int, int]], pressed_hw: set[int], rotation: int = 0, title: str = "Keybow 2040 Emulator") -> str`
    - `render_ansi(leds_hw: list[tuple[int, int, int]], pressed_hw: set[int], rotation: int = 0) -> str`
  - `emulator/keybow_emu/__main__.py`:
    - `python3 -m emulator.keybow_emu run <script.py> [--boot boot.py] [--pty] [--tui] [--screenshot out.png] [--svg out.svg] [--trace out.json] [--scenario scenario.json] [--duration-ms N] [--rotation 0|90|180|270] [--calibration cal.json]`
    - When `--pty` is passed, prints a single machine-parseable line `KEYBOW_EMU_PTY=<path>` to stdout immediately once ready (and flushes!), so `bridge/keybow_bridge.py --emu` and `diff_harness` can attach deterministically!

## 2. RP2040 CPU-Level Emulation Probe (`emulator/rp2040-cpu/`)
- Standalone Node/TypeScript module using `rp2040js` (MIT) with real `IS31FL3731` I2C peripheral (`0x74`) and `GPIO6..21` switch wiring.
- Runnable via: `node emulator/rp2040-cpu/run-probe.mjs [--uf2 <path>] [--report-json <path>] [--steps <N>]`
- Outputs explicit JSON & human report separating:
  - What ARM Cortex-M0+ instructions and peripherals actually executed (`instructionsExecuted`, `i2cTransactions`, `decodedLedsHw`, `usbRegsTouched`, `uartOutput`)
  - Explicit fidelity boundary & observed gaps when booting CircuitPython UF2 vs minimal RP2040 ARM Thumb firmware!

## 3. Firmware Optional Diagnostic Query (`firmware/keybow-studio-bridge/code.py`)
- Non-breaking additive host command: `{"t":"diag"}`
- Device reply: `{"t":"diag","v":1,"fw":"1.0.0","bright":100,"idle":"rainbow","mask":0,"frameHash":"<8-hex>","opticalVerified":false}`
- Explicitly sets `"opticalVerified": false` so differential tooling never confuses firmware command/register readback with physical optical LED output.

## 4. Public OSS Hygiene Rule
- Keep all code, comments, examples, and documentation portable and welcoming for public open-source contributors (no hardcoded local home directories, personal hostnames, or private identifiers).
