# Keybow 2040 Standalone CircuitPython Examples

Every script in this folder is **real, unmodified CircuitPython** that runs directly on a physical **Pimoroni Keybow 2040** (`CIRCUITPY/code.py`) **and** inside the register-accurate `keybow_emu` hardware emulator.

## Included Scripts

| Script | Description | Hardware Interfaces Used |
| :--- | :--- | :--- |
| `rainbow_wave.py` | Smooth diagonal rainbow animation with crisp white key-press flash and orthogonal neighbor ripple | `pmk`, `digitalio` (SW0–SW15), `IS31FL3731` @ `0x74` |
| `pomodoro_timer.py` | 16-LED visual desk sandglass (`SW0` start/pause, `SW3` reset, `SW12` work/break/demo mode) | `pmk`, `digitalio`, `IS31FL3731` @ `0x74` |
| `macro_deck.py` | Color-coded USB HID shortcut keypad (editing, window management, navigation) with flash confirmation | `pmk`, `usb_hid`, `adafruit_hid.keyboard`, `Keycode`, `IS31FL3731` |
| `reaction_standalone.py` | Standalone reflex light game — hit the glowing gold target key to build an 8-hit rainbow streak | `pmk`, `digitalio`, `IS31FL3731` @ `0x74` |

## Preview Locally with `keybow_emu` (No Hardware Required)

Run any script headlessly in deterministic virtual time and render a PNG screenshot, SVG, or JSON hardware trace:

```bash
# Render a PNG + SVG preview of rainbow_wave.py after 300ms
python3 -m emulator.keybow_emu run examples/rainbow_wave.py \
  --duration-ms 300 \
  --screenshot /tmp/rainbow.png \
  --svg /tmp/rainbow.svg

# Preview with interactive 24-bit ANSI terminal view (keys: 1234 / qwer / asdf / zxcv)
python3 -m emulator.keybow_emu run examples/reaction_standalone.py --tui

# Rotate virtual board 90 degrees (USB-C on right)
python3 -m emulator.keybow_emu run examples/pomodoro_timer.py \
  --duration-ms 250 \
  --rotation 90 \
  --screenshot /tmp/pomodoro_rot90.png
```

### Run the Wonder Studio Firmware over a Virtual POSIX PTY

```bash
python3 -m emulator.keybow_emu run firmware/keybow-studio-bridge/code.py \
  --boot firmware/keybow-studio-bridge/boot.py \
  --pty
```

The emulator immediately flushes `KEYBOW_EMU_PTY=/dev/pts/<N>` so serial bridges, terminal tools, or differential test harnesses can talk to the actual firmware over a genuine POSIX PTY.

## Deploy to a Real Pimoroni Keybow 2040

1. Install **CircuitPython** for the Pimoroni Keybow 2040 (`pimoroni_keybow2040`).
2. Copy the required libraries into `CIRCUITPY/lib/`:
   - `adafruit_bus_device/`
   - `adafruit_is31fl3731/`
   - `pmk/`
   - `adafruit_hid/` (required for `macro_deck.py`)
3. Copy any example script to `CIRCUITPY/code.py` (back up your existing `code.py` first!).
4. Safely eject `CIRCUITPY` — the Keybow 2040 resets automatically and runs the script immediately.
