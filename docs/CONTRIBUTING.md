# Contributing to Keybow Wonder Studio

Thanks for helping make **Keybow Wonder Studio** an approachable, rock-solid open-source toolkit for the **Pimoroni Keybow 2040 (PIM565)** — built for kids (age 5–6), parents, educators, and hardware hackers alike!

---

## 1. Repository Layout

```text
firmware/keybow-studio-bridge/   Safe CircuitPython boot.py & non-blocking code.py
bridge/                          Zero-dep Python stdlib HTTP + WebSocket serial bridge
emulator/                        Two-tier emulator (Python CircuitPython + Node rp2040js)
examples/                        Standalone runnable CircuitPython utilities & games
diff_harness/                    Simulator-vs-real-board test vectors, runner & comparator
optical_hil/                     Privacy-first webcam optical HIL calibration & verification bench
keybowctl/                       Unified Python CLI (`python3 -m keybowctl` / `keybowctl`)
scripts/                         Safe CIRCUITPY backup, firmware install, and packaging scripts
src/                             TypeScript + React web studio (Light Lab, Magic Blocks, Arcade)
docs/                            Hardware, emulation, differential, optical HIL, and setup guides
```

---

## 2. Development Setup

### Python Tooling (Zero Required Dependencies)

Requires **Python 3.10+**. No external Python packages are required to run the bridge, emulator, differential harness, or `keybowctl`:

```bash
# Editable install (exposes `keybowctl` console script)
python3 -m pip install -e .

# Optional: install Pillow for PNG screenshot rendering in the emulator
python3 -m pip install -e ".[render]"
```

You can also run everything directly from the repository root without installing:

```bash
python3 -m keybowctl --help
```

### Web Studio Frontend (Node.js 20+)

```bash
npm install
npm run dev
```

---

## 3. Core Design & Safety Principles

1. **Zero-Reading-First & Anti-Workbench UX:** Keep entry screens playful, visual, high-contrast, and uncluttered for young kids (age 5–6). Prefer progressive disclosure over walls of unlabeled controls.
2. **100% Original, Offline-First Assets:** Do not commit copyrighted audio, sprites, or external CDN links. Synthesize sounds via Web Audio API and render icons/characters via original SVG/Canvas or bundled `lucide-react`.
3. **Never Brick `CIRCUITPY`:** Any change to `firmware/keybow-studio-bridge/boot.py` **must** keep the `CIRCUITPY` mass-storage drive mounted, keep `console=True` enabled, and preserve the `SW0` physical safe-mode bypass.
4. **Non-Blocking Firmware:** Never add `time.sleep()` to `firmware/keybow-studio-bridge/code.py` (enforced by AST tests in `bridge/tests/test_bridge_pty.py`).
5. **Hardware & Optical Honesty:** Clearly distinguish simulated verification from physical USB hardware runs, and never treat serial command ACK or MCU `diag` readback as observed optical LED output.

---

## 4. How to Add New Content

### Adding a New Arcade Mini-Game (`src/games/`)

1. Implement the `MiniGameDefinition` interface from `src/shared/gameTypes.ts`.
2. Work exclusively in **UI row-major coordinates (`0..15`)** — the shared protocol handles rotation and `SW0..SW15` hardware mapping automatically.
3. Use `SoundEngineAPI` (`src/shared/audioTypes.ts`) for synthesized feedback.
4. Register the game in the arcade registry and add unit tests covering game rules and win/loss state transitions.

### Adding a Light Lab Animation (`src/studio/`)

1. Implement a pure frame generator taking `(timeMs, state)` and returning a 16-element `LEDFrame` (`RGB` tuples).
2. Keep brightness comfortable and provide a clear pictogram icon + color swatch preview.
3. Verify the animation renders cleanly in both the browser simulator and `keybowctl studio --emu`.

### Adding a Magic Blocks Block (`src/blocks/`)

1. Define a visual block with a clear icon, kid-friendly color category, and bounded parameters.
2. Ensure corrupt or older saved programs migrate or fall back cleanly via `safeLoadStorage` (`src/shared/types.ts`).
3. Add execution tests verifying deterministic LED and sound actions.

### Adding a CircuitPython Example Script

1. Place standalone scripts under `examples/` using standard `pmk`, `adafruit_is31fl3731.keybow2040`, or `adafruit_hid` APIs.
2. Verify it runs cleanly on the Python emulator (`python3 -m keybowctl emu run examples/<script.py> --duration-ms 500 --screenshot preview.png`) and document whether it has also been tested on physical hardware.

### Adding a Differential Test Vector (`diff_harness/vectors/`)

1. Add a new numbered JSON fixture (e.g., `05_my_protocol_check.json`) with `id`, `schemaVersion: 1`, and `kind`.
2. If introducing a new `kind`, add an executor in `diff_harness/runner.py` and matching tolerance check in `diff_harness/compare.py`.
3. Preserve strict optical honesty (`verificationLayers`) and add unit tests in `diff_harness/tests/test_diff_harness.py`.

---

## 5. Running the Full Verification Suite

Before opening a pull request, run all applicable test suites:

```bash
# Python emulator, bridge, firmware AST safety, differential harness, optical HIL & CLI
python3 -m unittest discover -s emulator/keybow_emu/tests -v
python3 -m unittest discover -s bridge/tests -v
python3 -m unittest discover -s diff_harness/tests -v
python3 -m unittest discover -s optical_hil/tests -v
python3 -m unittest discover -s keybowctl/tests -v

# Full-stack Python E2E integration suite (unchanged firmware + live bridge --emu + synthetic optical HIL)
python3 -m unittest discover -s tests/integration -v

# ARM Cortex-M0+ RP2040 CPU emulation tests (one-time npm ci inside emulator/rp2040-cpu)
(cd emulator/rp2040-cpu && npm ci && npm test)
python3 -m keybowctl rp2040-probe

# CLI & sample fixture smoke checks
python3 -m keybowctl --help
python3 -m keybowctl diff compare \
  diff_harness/fixtures/sample_emu_baseline.trace.json \
  diff_harness/fixtures/sample_real_synthetic_fixture.trace.json
python3 -m keybowctl optical coverage

# Web studio TypeScript, unit tests, production build & real headless Chromium E2E
npm run typecheck
npm test
npm run build
npm run test:e2e

# Public repository privacy, license & metadata hygiene check (also enforced in CI)
bash scripts/prep-public-check.sh
```

When opening a PR, please state explicitly which checks ran in simulation/emulation and which (if any) were verified on physical Keybow 2040 hardware.

### GitHub Actions Workflows
- `.github/workflows/ci.yml` runs the fast required Linux suite on every push and PR (Web Studio + RP2040 ARM CPU, Python 3.11 & 3.12 unit + E2E integration, headless Chromium browser E2E against live `bridge --emu`, and `prep-public` hygiene + Mac kit packaging).
- `.github/workflows/macos-ci.yml` runs native Apple Silicon (`macos-15`) verification of Web Studio, RP2040 CPU, Python 3.12, and Mac kit packaging independently so GitHub's hosted macOS runner queue never blocks core CI feedback.
- Physical USB-C Keybow 2040 and live webcam HIL tests are intentionally excluded from hosted CI and run locally via `keybowctl diff` and `keybowctl optical`.
