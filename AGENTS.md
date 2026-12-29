# AGENTS.md — Keybow 2040 Studio Contributor & Coding Agent Guide

## Project Purpose
**Keybow 2040 Studio** is an open-source, physical-first interactive light studio, kid-friendly Scratch-style block programmer, 6-game arcade companion, register-accurate Python CircuitPython emulator, ARM Cortex-M0+ (`rp2040js`) CPU probe, and closed-loop differential + webcam optical HIL verification toolkit for the **Pimoroni Keybow 2040 (PIM565, RP2040, 4×4 per-key RGB IS31FL3731, CircuitPython, USB-C)**.

## Shared Architecture Contracts
- `src/shared/types.ts` — `RGB`, `LEDFrame` (length 16, UI row-major `0..15`), `KeyEvent`, `RotationDegrees`, `MascotMood`, `safeLoadStorage` / `safeSaveStorage` (`schemaVersion: 1`).
- `src/shared/protocol.ts` — Verified Pimoroni Keybow 2040 USB VID `0x16D0` / PID `0x08C6`, bijective `hwIndexToUiIndex` / `uiIndexToHwIndex` coordinate rotation, NDJSON wire protocol, `KeybowTransport`, `VirtualKeybowTransport`.
- `src/shared/audioTypes.ts` — `SoundCue`, `SoundEngineAPI`.
- `src/shared/gameTypes.ts` — `MiniGameDefinition`, `MiniGameProps`, `GameRuntimeAPI`.
- `emulator/CONTRACT.md` — Python virtual hardware (`keybow_emu`), `rp2040js` CPU probe, and `diag` protocol contracts.

## Non-Negotiable Quality & Safety Rules
1. **No-Reading-First & Anti-Workbench (Age 5–6):** Pictograms, vivid contrast, generous tap targets, tight tactile cause-and-effect, and progressive disclosure. Keep entry screens clean and welcoming.
2. **Original Assets Only:** Zero copyrighted audio, sprites, or external CDN fonts. Synthesize all audio via Web Audio API; render all characters/icons with original SVG/Canvas or bundled `lucide-react`. Works 100% offline.
3. **Hardware & Optical Truthfulness:** Never confuse simulated/emulated runs with physical USB hardware runs, and never confuse serial command ACK or MCU `diag` readback with observed optical LED behavior.
4. **Safe `CIRCUITPY` Firmware:** `firmware/keybow-studio-bridge/boot.py` MUST keep `CIRCUITPY` USB drive mounted and `console=True` alongside `data=True`, plus preserve the physical `SW0` safe-mode key bypass. Never add `time.sleep()` to `code.py`.
5. **Privacy-First Optical HIL:** Real webcam capture requires explicit `--allow-camera` consent, strictly crops on-device to the calibrated 4×4 Keybow ROI (never saving room/face imagery or audio), and keeps local runs inside `.optical-hil-runs/` (gitignored).
6. **Returning-Browser Delivery Safety:** Always wrap persisted `localStorage` state with `safeLoadStorage` (`schemaVersion: 1`) and keep Vite content-hashed builds clean.

## Verification Commands
```bash
# Web Studio
npm run typecheck && npm test && npm run build

# ARM Cortex-M0+ CPU Probe (requires one-time npm install in emulator/rp2040-cpu)
(cd emulator/rp2040-cpu && npm test)

# Python Emulator, Bridge, Differential Harness, Optical HIL & CLI
python3 -m unittest discover -s emulator/keybow_emu/tests -v
python3 -m unittest discover -s bridge/tests -v
python3 -m unittest discover -s diff_harness/tests -v
python3 -m unittest discover -s optical_hil/tests -v
python3 -m unittest discover -s keybowctl/tests -v
```
