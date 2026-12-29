# Keybow 2040 Studio & Hardware Emulator

[![CI](https://github.com/EvanOman/keybow-2040-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/EvanOman/keybow-2040-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

An open-source, physical-first **interactive light studio**, **kid-friendly Scratch-style block programmer**, **6-game arcade companion**, **register-accurate CircuitPython hardware emulator**, **ARM Cortex-M0+ RP2040 CPU probe**, and **closed-loop differential & webcam optical HIL verification toolkit** for the **Pimoroni Keybow 2040 (PIM565)**.

Designed so a **5–6 year old and parent** can plug in a Keybow 2040 over USB-C and play within a minute — and so **developers and coding agents** can write, visually inspect, test, and calibrate real CircuitPython firmware before and after physical hardware is connected.

![Keybow Wonder Studio Front Door](docs/screenshots/studio-front-door.png)

---

## Highlights

| Module | What It Does | Entry Point |
| :--- | :--- | :--- |
| **🎨 Light Lab & Front Door** | Per-key & flood RGB painting, brightness/speed sliders, 8 live animations (including Ripple Pop & Glow-Pad Piano), 6 pixel stamps, favorites, and animated **Beep the Glow-Bot** companion. | `keybowctl studio` or `npm run dev` |
| **🎮 6 Original Arcade Games** | **Lightning Zap** (ms reaction), **Boop the Frogs!** (green vs red Whack-A-Mole), **Glow-Echo** (musical Simon Says), **Rocket Fuel Co-op** (1–2P tandem keys), **Critter Hide & Seek** (hot & cold), and **Beat Monster Jam** (4×4 groove & 8-step loop toy). 100% procedural Web Audio SFX. | `Play Games` on Front Door |
| **🧩 Magic Blocks** | Kid-friendly Scratch-style interlocking block programmer with visual 4×4 key pickers, events, loops, waits, conditionals, score counter, JSON import/export, and **CircuitPython `code.py` export**. | `Magic Blocks` on Front Door |
| **🔌 Safe Firmware & Zero-Dep Bridge** | Non-blocking `boot.py` + `code.py` (`usb_cdc.data` NDJSON protocol, keeps `CIRCUITPY` & REPL mounted, `SW0` safe-mode bypass) + zero-dependency Python 3 local bridge supporting **both Chrome (Web Serial) and Safari (WebSocket)**. | `firmware/keybow-studio-bridge/`, `scripts/start-mac.command` |
| **🖥️ Python Hardware Emulator (`keybow_emu`)** | Executes **unchanged** deployable `.py` scripts (`boot.py`, `code.py`, `examples/*.py`) against a register-accurate **IS31FL3731 @ `0x74`** (8 frames, shutdown/enable gating, Keybow charlieplex map), RP2040 GPIO (`SW0..SW15`), `keypad`, `usb_cdc` POSIX PTY, `usb_hid` capture, and PNG/SVG/24-bit ANSI visual renderers. | `keybowctl emu run <script.py>` |
| **⚙️ RP2040 CPU Probe (`rp2040js`)** | Genuine ARM Cortex-M0+ instruction-level emulation via `rp2040js` (MIT) + virtual IS31FL3731 I2C0/GP4–GP5 peripheral, executing real ARMv6-M Thumb self-tests and probing upstream CircuitPython `pimoroni_keybow2040` `.uf2` images. | `keybowctl rp2040-probe` |
| **📏 Differential Sim-vs-Real Harness** | Runs identical versioned test vectors (`keybow-diff-trace/v1`) against `--target emu` and `--target serial`, comparing protocol, timing/jitter, orientation, and `diag` readback with tolerances & calibration patches. | `keybowctl diff record` / `compare` |
| **📷 Webcam Optical HIL Bench** | Privacy-first local webcam verification (`--allow-camera`, on-device 4×4 Keybow ROI crop only, no audio/room imagery): homography & FPS/photometric calibration, enumerated command coverage, held-out generalization vectors, visual contact sheets, and anti-false-pass (`UNKNOWN`/`SKIPPED`) guards. | `keybowctl optical calibrate` / `run` |

---

## Visual Previews

<table>
  <tr>
    <td align="center" width="56%">
      <img src="docs/screenshots/magic-blocks.png" alt="Magic Blocks visual programming workspace" /><br/>
      <sub><b>Magic Blocks</b> — visual 4×4 key pickers, interlocking blocks, live runner, and CircuitPython export</sub>
    </td>
    <td align="center" width="44%">
      <img src="docs/screenshots/emu-rainbow-wave.png" alt="Keybow 2040 Python emulator PNG render of examples/rainbow_wave.py" /><br/>
      <sub><b>Python Hardware Emulator</b> — live PNG decoded straight from virtual IS31FL3731 registers running <code>examples/rainbow_wave.py</code></sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/optical-hil-contact-sheet.png" alt="Optical HIL side-by-side contact sheet comparing expected emulator LEDs, cropped ROI, and per-key diffs" width="92%" /><br/>
  <sub><b>Optical HIL Contact Sheet</b> — side-by-side expected 4×4 emulator state, ROI-cropped camera view, and per-key diff verdicts (shown on synthetic fixture)</sub>
</p>

---

## Quick Start

### Option A — Play & Develop Immediately (No Physical Board Needed)

Requires **Node.js ≥ 20** and **Python ≥ 3.10** (zero required third-party Python packages; optional `Pillow` for PNG renders and `opencv-python-headless` + `numpy` for live webcam HIL).

```bash
git clone https://github.com/EvanOman/keybow-2040-studio.git
cd keybow-2040-studio

# 1. Build the Studio web app
npm install
npm run build

# 2. Launch Keybow Wonder Studio wired directly to the live CircuitPython firmware emulator!
python3 -m keybowctl studio --emu --http-port 4173
# Open http://127.0.0.1:4173/?bridge=1
```

Or run any standalone CircuitPython example directly in the register-accurate emulator and render a PNG preview:

```bash
python3 -m keybowctl emu run examples/rainbow_wave.py --duration-ms 500 --screenshot rainbow.png
python3 -m keybowctl emu run examples/pomodoro_timer.py --tui
python3 -m keybowctl emu run examples/macro_deck.py --duration-ms 400 --trace hid_trace.json
```

Optional ARM Cortex-M0+ CPU probe (one-time install of MIT `rp2040js` inside `emulator/rp2040-cpu`):

```bash
(cd emulator/rp2040-cpu && npm install)
python3 -m keybowctl rp2040-probe
```

### Option B — Plug in a Physical Pimoroni Keybow 2040 on macOS (Apple Silicon)

See [docs/MAC_QUICKSTART.md](docs/MAC_QUICKSTART.md) for the full step-by-step walkthrough (including USB-C data cable checks, `adafruit_is31fl3731` library installation, Safari vs Chrome notes, and BOOTSEL recovery):

```bash
# 1. Always back up CIRCUITPY first, then install safe dual-CDC bridge firmware
python3 -m keybowctl firmware backup
python3 -m keybowctl firmware install

# 2. Start the local bridge + Studio (works in Safari AND Chrome; or double-click scripts/start-mac.command)
./scripts/start-mac.command
```

You can also install the Python CLI editable with optional rendering / webcam extras:

```bash
pip install -e ".[render]"    # adds Pillow for PNG renders & contact sheets
pip install -e ".[optical]"   # adds OpenCV + NumPy + Pillow for live macOS webcam HIL
```

---

## Hardware Emulation Fidelity: Verified Reality vs. Gaps

We strictly separate **CPU-level emulation**, **register-accurate Python virtual hardware**, and **physical hardware verification**:

| Verification Layer | Status | What Is Actually Executed & Proven | Known Gaps / Limits |
| :--- | :--- | :--- | :--- |
| **Tier A · RP2040 ARM Cortex-M0+ (`emulator/rp2040-cpu/`)** | **Verified (CPU-Level)** | Executes real ARMv6-M Thumb machine code on `rp2040js` driving SIO GPIO (`GP6..GP21`), I2C0 (`0x40044000` → IS31FL3731 `@ 0x74`), and UART0. Also boots upstream **Adafruit CircuitPython 9.2.9 & 10.3.2 `pimoroni_keybow2040` `.uf2`** images to interactive USB-CDC REPL with 0 HardFaults; real `board.I2C().scan()` returns `['0x74']`, `i2c.writeto(0x74, ...)` lights `SW0` via 7 HW I2C0 writes, and `digitalio` reads `SW0` on `GP21`. | `rp2040js` does not emulate QSPI flash erase/program (`CIRCUITPY` requires a pre-built FAT12 image at flash `0x100000`) and stock `USBCDC` exposes 1 CDC port rather than dual-CDC (`console` + `data`). See [emulator/rp2040-cpu/README.md](emulator/rp2040-cpu/README.md). |
| **Tier B · Python CircuitPython Virtual Board (`emulator/keybow_emu/`)** | **Verified (Register-Accurate Device Level)** | Executes **unchanged** `boot.py`, `code.py`, and `examples/*.py` through genuine `IS31FL3731` register semantics (8 picture frames, `0xFD` bank select, `0x0A` shutdown gating, `0x00..0x11` LED enable gating, verified Keybow 2040 charlieplex lookup), `SW0..SW15` active-low GPIO + `keypad` debounce, real POSIX PTY (`usb_cdc.data`), and `usb_hid` capture. | Runs on host CPython rather than RP2040 silicon; timing/RAM limits and physical IS31FL3731 LED optical gamma are approximated until calibrated against real hardware. See [docs/EMULATION.md](docs/EMULATION.md). |
| **Tier C · Physical Keybow 2040 + Live Mac Webcam** | **Awaiting Physical Hardware** | Differential harness (`diff_harness/`) and privacy-first optical HIL bench (`optical_hil/`) are tested end-to-end against simulated PTYs and fault-injected synthetic camera fixtures (including dead-LED, rotated-board, color-swap, and sub-FPS `UNKNOWN`/`SKIPPED` guards). | Physical USB-C `0x16D0:0x08C6` enumeration, real switch bounce, real optical color/brightness response, and live macOS AVFoundation camera calibration must be run once a physical Keybow 2040 is connected. Never confuses command ACK with optical output. |

---

## Closed-Loop Real-Hardware Calibration Workflow

Once you plug a real Keybow 2040 into your Mac (and optionally aim a webcam at the board):

```bash
# 1. Record differential USB protocol & timing traces on emulator vs physical board
python3 -m keybowctl diff record --target emu --out emu.trace.json
python3 -m keybowctl diff record --target serial --port /dev/cu.usbmodemXXXX --interactive --out real.trace.json
python3 -m keybowctl diff compare emu.trace.json real.trace.json \
  --out-json diff_report.json --out-md diff_report.md --out-calibration calibration_patch.json

# 2. Run privacy-first webcam optical HIL calibration & verification (explicit --allow-camera required)
python3 -m keybowctl optical calibrate --camera 0 --allow-camera --port /dev/cu.usbmodemXXXX --out .optical-hil-runs/cal.json
python3 -m keybowctl optical run --camera 0 --allow-camera --port /dev/cu.usbmodemXXXX \
  --calibration .optical-hil-runs/cal.json --suite all --out-dir .optical-hil-runs/run1
```

See [docs/DIFFERENTIAL_TESTING.md](docs/DIFFERENTIAL_TESTING.md) and [docs/OPTICAL_HIL.md](docs/OPTICAL_HIL.md) for full calibration, tolerance, and held-out generalization instructions.

---

## Repository Structure

```text
keybow-2040-studio/
├── src/                      # React + TypeScript Studio UI (Light Lab, 6 Arcade Games, Magic Blocks, Web Audio, Web Serial/WS)
├── firmware/                 # Safe CircuitPython boot.py + code.py for Pimoroni Keybow 2040
├── bridge/                   # Zero-dependency Python 3 HTTP + RFC6455 WebSocket + POSIX serial bridge (--emu supported)
├── emulator/
│   ├── keybow_emu/           # Register-accurate Python CircuitPython Keybow 2040 virtual hardware + PNG/SVG/ANSI renderers
│   └── rp2040-cpu/           # Node/rp2040js ARM Cortex-M0+ CPU-level emulation harness & CircuitPython UF2 probe
├── examples/                 # Standalone runnable CircuitPython utilities & games (rainbow, pomodoro, HID macro deck, reaction)
├── diff_harness/             # Simulator-vs-real-board versioned trace recorder, vectors & tolerance comparator
├── optical_hil/              # Privacy-first webcam optical HIL calibration, coverage matrix, analyzer & contact sheets
├── keybowctl/                # Unified Python CLI (`emu`, `studio`, `diff`, `optical`, `rp2040-probe`, `firmware`)
├── scripts/                  # macOS launcher (`start-mac.command`), safe CIRCUITPY backup/install, Mac kit packager
└── docs/                     # HARDWARE, MAC_QUICKSTART, ARCHITECTURE, EMULATION, DIFFERENTIAL_TESTING, OPTICAL_HIL, CONTRIBUTING
```

---

## Running All Automated Tests & CI Checks

GitHub Actions (`.github/workflows/ci.yml`) runs all simulated/emulated unit, integration, browser E2E, ARM CPU probe, and public-hygiene checks across **Linux and macOS** without requiring physical USB hardware or a live webcam. Physical USB-C differential runs and live webcam optical HIL calibration remain separate local workbench steps.

```bash
# TypeScript typecheck, Vitest unit tests, and production Vite build
npm run typecheck && npm test && npm run build

# ARM Cortex-M0+ RP2040 CPU emulation tests & probe
(cd emulator/rp2040-cpu && npm ci && npm test)
python3 -m keybowctl rp2040-probe

# Python unit suites (emulator, bridge PTY, diff harness, optical HIL, CLI)
python3 -m unittest discover -s emulator/keybow_emu/tests -v
python3 -m unittest discover -s bridge/tests -v
python3 -m unittest discover -s diff_harness/tests -v
python3 -m unittest discover -s optical_hil/tests -v
python3 -m unittest discover -s keybowctl/tests -v

# Full-stack Python E2E integration tests (unchanged firmware + live bridge --emu + diff + synthetic optical HIL)
python3 -m unittest discover -s tests/integration -v

# Real headless Chromium E2E test (Studio UI <-> WebSocket bridge <-> emulated CircuitPython firmware)
npm run test:e2e

# Public repository hygiene, license, secret & git-metadata check
bash scripts/prep-public-check.sh
```

---

## Contributing & License

Contributions (new games, Light Lab animations, Magic Blocks, CircuitPython examples, differential vectors, and physical hardware calibration profiles) are welcome — see [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md).

- **License:** MIT — see [LICENSE](LICENSE).
- **Third-Party Credits & Licenses:** Zero copyrighted audio, images, or fonts. All sound effects are procedurally synthesized via Web Audio API. Hardware pinouts and register references derive from public Pimoroni (`pmk-circuitpython`, MIT), Adafruit (`Adafruit_CircuitPython_IS31FL3731` & CircuitPython, MIT), and Wokwi (`rp2040js`, MIT) documentation and code. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete dependency license table.
