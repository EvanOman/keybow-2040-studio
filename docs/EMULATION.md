# Keybow 2040 Two-Tier Emulation Architecture

Keybow Wonder Studio provides a **two-tier emulation stack** for the **Pimoroni Keybow 2040 (PIM565)** so developers, contributors, and automated CI agents can develop, test, and inspect firmware, LED animations, and Studio workflows without physical hardware attached.

---

## 1. Architecture Overview

| Tier | Implementation | What Executes | Best For |
| :--- | :--- | :--- | :--- |
| **Tier A — CPU-Level Silicon Probe** | `emulator/rp2040-cpu/` (`rp2040js`, Node.js, MIT) | Real ARM Cortex-M0+ Thumb instructions, RP2040 GPIO (`GPIO6..GPIO21`), and virtual IS31FL3731 I2C peripheral at `0x74` | Low-level bring-up, register/bus verification, bare-metal RP2040 firmware probes, and documenting exact CircuitPython UF2 boot gaps |
| **Tier B — Register-Accurate Python CircuitPython Emulator** | `emulator/keybow_emu/` (pure Python stdlib, optional `Pillow` for PNG) | **Unchanged** CircuitPython `boot.py` and `code.py` scripts running against virtual `board`, `digitalio`, `keypad`, `busio`, `usb_cdc`, `usb_hid`, `storage`, and a register-accurate `IS31FL3731Chip` (`0x74`) | Day-to-day firmware iteration, PTY-attached Web Studio (`keybowctl studio --emu`), deterministic scenario traces, headless PNG/SVG/ANSI rendering, and differential calibration |

---

## 2. Tier B: Register-Accurate Python Emulator (`emulator/keybow_emu`)

Tier B executes unmodified CircuitPython scripts (`boot.py`, `code.py`, and standalone `pmk` / `adafruit_is31fl3731` demos) by modeling the Keybow 2040 board hardware beneath the CircuitPython driver layer:

- **IS31FL3731 LED Matrix IC (`0x74`):** Models the 8 picture frames (`0x00..0x07`), function bank (`0x0B`), command register (`0xFD`), LED Enable bits (`0x00..0x11`), Blink registers (`0x12..0x23`), PWM registers (`0x24..0xB3`), Mode (`0x00`), Display Frame (`0x01`), and Shutdown (`0x0A`). If an LED's enable bit is `0` or Shutdown is `0`, `decode_keybow_leds()` outputs `(0, 0, 0)`.
- **RP2040 Switch Matrix (`SW0..SW15`):** Active-low switches wired to `GPIO21..GPIO6` with internal pull-ups (`Pull.UP`), `USER_SW` on `GPIO23`, and configurable hardware debounce (`debounce_s`, default `0.015` s matching `keypad.Keys`).
- **Safe `boot.py` Verification:** Executes real `boot.py` before `code.py`, recording whether `CIRCUITPY` USB storage stayed mounted, whether `console` and `data` USB-CDC ports were enabled, and whether the `SW0` safe-mode bypass triggered.
- **Live POSIX PTY Endpoint (`--pty`):** Exposes `usb_cdc.data` on a real POSIX pseudo-terminal and prints `KEYBOW_EMU_PTY=<path>` immediately on stdout so `bridge/keybow_bridge.py --emu` and `diff_harness` attach automatically.
- **Calibration Profiles (`--calibration cal.json`):** Accepts measured `latency_ms`, `jitter_ms`, and `debounce_s` parameters produced by `keybowctl diff compare` to bring simulated timing closer to physical silicon.

### Quick Commands (Tier B)

```bash
# Run the web studio against the live CircuitPython firmware emulator on a PTY
python3 -m keybowctl studio --emu --http-port 4173

# Run a CircuitPython script headlessly and render PNG/SVG/trace outputs
python3 -m keybowctl emu run firmware/keybow-studio-bridge/code.py \
  --boot firmware/keybow-studio-bridge/boot.py \
  --duration-ms 1500 \
  --screenshot out/keybow.png \
  --svg out/keybow.svg \
  --trace out/emu-run.json

# Run with an interactive ANSI terminal preview
python3 -m keybowctl emu run firmware/keybow-studio-bridge/code.py \
  --boot firmware/keybow-studio-bridge/boot.py \
  --tui
```

---

## 3. Tier A: CPU-Level RP2040 Probe (`emulator/rp2040-cpu`)

Tier A uses `rp2040js` to step real ARM Cortex-M0+ instructions wired to an I2C `IS31FL3731` (`0x74`) peripheral and `GPIO6..21` switch matrix:

```bash
python3 -m keybowctl rp2040-probe --steps 50000 --report-json out/rp2040-probe.json
```

The probe reports both what executed at the instruction/peripheral level (`instructionsExecuted`, `i2cTransactions`, `decodedLedsHw`, `usbRegsTouched`, `uartOutput`) and explicit fidelity boundaries (for example, full TinyUSB host enumeration when attempting to boot a full CircuitPython UF2 image versus minimal ARM Thumb hardware probes).

---

## 4. Fidelity & Optical Honesty Matrix

Simulation is a powerful engineering tool, **not** a substitute for observing physical hardware. Both the emulator and differential harness enforce strict boundaries between four distinct verification layers:

| Layer | Tier A (`rp2040js`) | Tier B (`keybow_emu`) | Physical Keybow 2040 |
| :--- | :--- | :--- | :--- |
| **1. Serial Command ACK** | N/A (bare-metal probe) | Verified over POSIX PTY | Verified over USB-CDC |
| **2. MCU State Readback (`{"t":"diag"}`)** | N/A | Verified (exact 48-byte RGB FNV-1a hash, `opticalVerified: false`) | Verified (exact 48-byte RGB FNV-1a hash, `opticalVerified: false`) |
| **3. IS31FL3731 I2C Register Decode (`0x74`)** | Verified (I2C bus capture) | Verified (PWM + Enable + Shutdown decode) | Unavailable over USB-CDC |
| **4. Observed Optical Behavior (LED brightness, color balance, diffuser bleed)** | **Unmeasured** | **Unmeasured** | **Unmeasured** until a human visual or camera check is explicitly recorded |

### What Emulation Catches vs. What Requires Physical Hardware

- **Caught reliably in emulation:** protocol framing bugs, rotation math errors, off-by-one `pixelrgb(k % 4, k // 4)` indexing, IS31FL3731 bank/shutdown/enable bugs, `boot.py` lockout regressions, `time.sleep()` blocking loops, malformed JSON crashes, and reconnect state leaks.
- **Requires a real Keybow 2040 board:** macOS `ioreg` dual-CDC `/dev/cu.usbmodem*` enumeration quirks, real USB full-speed bulk/CDC latency & jitter, physical Kailh/mechanical switch contact bounce, real IS31FL3731 gamma/perceived brightness & color balance, and USB-C cable power/data reliability.

---

## 5. Headless Agent & CI Workflow

Automated workflows and CI pipelines can validate firmware, bridge, and UI changes end-to-end without physical hardware:

1. **Firmware & PTY Bridge Check:**
   ```bash
   python3 -m unittest discover -s bridge/tests -v
   ```
2. **Visual & Register Snapshot:**
   Run `keybowctl emu run ... --svg out.svg --screenshot out.png --trace out.json` to inspect decoded IS31FL3731 LED output and verify `boot.py` safety flags.
3. **Differential Regression Suite:**
   ```bash
   python3 -m keybowctl diff record --target emu --out out/emu.trace.json
   python3 -m keybowctl diff compare out/emu.trace.json diff_harness/fixtures/sample_real_synthetic_fixture.trace.json
   ```
4. **Full Web Studio Smoke Test:**
   Launch `python3 -m keybowctl studio --emu --http-port 4173`, check `GET /api/status` reports `"connected": true` and `"mode": "circuitpython-emulator"`, and verify the browser UI interacts live over `/ws/device`.
