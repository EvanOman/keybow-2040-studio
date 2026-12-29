# Keybow 2040 Hardware Reference & Verification Truthfulness

## 1. Verified Hardware Specifications

Keybow Wonder Studio targets the **Pimoroni Keybow 2040 (SKU: PIM565)**:

| Property | Verified Value | Source |
| :--- | :--- | :--- |
| MCU | Raspberry Pi RP2040 (Dual-Core ARM Cortex-M0+) | Pimoroni PIM565 datasheet |
| USB VID / PID | `0x16D0` / `0x08C6` | Adafruit CircuitPython `ports/raspberrypi/boards/pimoroni_keybow2040/mpconfigboard.mk` |
| Switches | 16× mechanical switches, active-low (`board.SW0` .. `board.SW15`, internal pull-up) | `pimoroni/pmk-circuitpython` (`pmk/platform/keybow2040.py`) |
| RGB LED Driver | I2C IS31FL3731 Charlieplexed matrix (`adafruit_is31fl3731.keybow2040.Keybow2040`) | `adafruit/Adafruit_CircuitPython_IS31FL3731` |
| LED Index Mapping | `display.pixelrgb(hw_index % 4, hw_index // 4, r, g, b)` | `pimoroni/pmk-circuitpython` (`pmk/platform/display/keybow2040.py`) |
| USB Connector | USB-C (supports USB-CDC serial, mass storage `CIRCUITPY`, and `BOOTSEL` UF2 bootloader) | RP2040 / CircuitPython |
| Debounce Interval | 15 ms (`keypad.Keys(..., interval=0.015)`) | `firmware/keybow-studio-bridge/code.py` |

## 2. Physical Pinout & Coordinate Rotation Math

Holding the Keybow 2040 with the **USB-C port pointing UP (`rotation = 0°`)**, the physical switch indices `SW0..SW15` are wired in column-major order from bottom-left:

```text
          [ USB-C ]
  +------+------+------+------+
  | SW3  | SW7  | SW11 | SW15 |  UI row 0 (UI 0,  1,  2,  3)
  +------+------+------+------+
  | SW2  | SW6  | SW10 | SW14 |  UI row 1 (UI 4,  5,  6,  7)
  +------+------+------+------+
  | SW1  | SW5  | SW9  | SW13 |  UI row 2 (UI 8,  9, 10, 11)
  +------+------+------+------+
  | SW0  | SW4  | SW8  | SW12 |  UI row 3 (UI 12, 13, 14, 15)
  +------+------+------+------+
```

Keybow Wonder Studio keeps all UI grids, games, and Magic Blocks in **UI row-major order (`0..15`, where `0` is top-left and `15` is bottom-right)**, while the firmware always speaks **raw hardware index (`0..15` = `SW0..SW15`)**.

Rotation (`0°`, `90°`, `180°`, `270°`) is a verified bijective transform in `src/shared/protocol.ts`:

1. Base `0°` mapping:
   - `col0 = floor(hwIndex / 4)`
   - `row0 = 3 - (hwIndex % 4)`
2. Clockwise coordinate rotation `rotateCoord(row0, col0, rotation)`:
   - `0°`: `(row0, col0)`
   - `90°`: `(col0, 3 - row0)`
   - `180°`: `(3 - row0, 3 - col0)`
   - `270°`: `(3 - col0, row0)`
3. Final UI index: `uiIndex = row * 4 + col`.

### One-Click Top-Left Auto-Align

Because the four physical corner switches (`SW3`, `SW0`, `SW12`, `SW15`) rotate into the top-left position uniquely for each orientation, pressing whichever physical corner sits at **top-left on your desk** uniquely determines the rotation:

| Physical Key Pressed at Top-Left | Detected Rotation | USB-C Cable Edge |
| :--- | :--- | :--- |
| `SW3` | `0°` | Top |
| `SW0` | `90°` | Right |
| `SW12` | `180°` | Bottom |
| `SW15` | `270°` | Left |

## 3. Why `usb_cdc.data` NDJSON Beat HID and MIDI

| Transport | Pros | Why Chosen / Rejected |
| :--- | :--- | :--- |
| **USB HID** | Native keyboard macros | **Rejected for Studio:** Standard HID keyboards are host-input only; pushing 16×24-bit RGB frames requires custom HID feature/output reports, brittle WebHID permissions, and extra macOS entitlements. |
| **USB MIDI** | Supported by CircuitPython | **Rejected for Studio:** Packing 48 bytes of RGB into 7-bit SysEx is awkward, Safari does not support Web MIDI, and MIDI device routing confuses casual desktop setup. |
| **USB-CDC Data (`usb_cdc.data`) + NDJSON** | Bidirectional, zero macOS/Linux drivers, works with Chrome Web Serial **and** zero-dep Python stdlib bridge (so Safari works too!), human-inspectable, leaves `CIRCUITPY` + REPL console untouched | **Winner:** Full 16-LED frame (`{"t":"frame","hex":"<96 chars>"}\n`) is 115 bytes — ultra-low latency over USB full-speed CDC, trivially testable over POSIX PTYs, and impossible to brick when paired with `SW0` safe mode. |

## 4. Safe `CIRCUITPY` Firmware Policy

- `firmware/keybow-studio-bridge/boot.py` **never** calls `storage.disable_usb_drive()`.
- `usb_cdc.enable(console=True, data=True)` keeps the standard REPL console alive alongside the studio data channel.
- Holding **`SW0`** (bottom-left key with USB-C up) while plugging in or resetting bypasses `data=True` (`usb_cdc.enable(console=True, data=False)`).
- `scripts/install-firmware.sh` always backs up `/Volumes/CIRCUITPY` first via `scripts/backup-circuitpy.sh`.

## 5. Hardware Truthfulness: Verified Simulated vs Unverified Physical Hardware

No physical Pimoroni Keybow 2040 board was attached during automated CI testing. Every claim below separates what has been **verified in simulation** from what requires **live physical USB verification on macOS**:

| Capability | Status | Evidence |
| :--- | :--- | :--- |
| Firmware Python syntax, zero `time.sleep()`, `SW0` safe-mode guard, `pixelrgb(k % 4, k // 4)` | **Verified (Static + AST)** | `bridge/tests/test_bridge_pty.py::test_firmware_syntax_safety_and_non_blocking` |
| NDJSON wire protocol (`hello`, `ping`/`pong`, `led`, `all`, `frame`, `bright`, `idle`, `key`, `state`) | **Verified (Simulated PTY + Vitest)** | `bridge/tests/test_bridge_pty.py`, `src/shared/protocol.test.ts`, `src/hardware/hardware.test.ts` |
| Local Python bridge HTTP static cache headers, `/api/status`, RFC 6455 `/ws/device` | **Verified (Simulated PTY)** | `bridge/tests/test_bridge_pty.py` |
| Corrupt JSON recovery & simulated USB unplug/replug reconnect | **Verified (Simulated PTY + ChaosMock)** | `bridge/tests/test_bridge_pty.py`, `src/hardware/hardware.test.ts` |
| Web Serial NDJSON stream framing & disconnect cleanup | **Verified (Mocked Stream)** | `src/hardware/hardware.test.ts` |
| Coordinate rotation bijectivity (`0°/90°/180°/270°`) & top-left calibration | **Verified (Unit Tests)** | `src/shared/protocol.test.ts` |
| Live RP2040 CircuitPython execution, physical IS31FL3731 LED brightness/color rendering, physical `SW0..SW15` debounce | **Unverified Physical Hardware** | Pending plug-in on a physical Keybow 2040 (see [DIFFERENTIAL_TESTING.md](DIFFERENTIAL_TESTING.md) and [OPTICAL_HIL.md](OPTICAL_HIL.md) for closed-loop verification) |
| macOS `ioreg` dual-CDC `/dev/cu.usbmodem*` enumeration & Chrome Web Serial picker on real macOS | **Unverified Physical Hardware** | Pending plug-in on macOS (fallback `--port` override and unfiltered picker included) |
