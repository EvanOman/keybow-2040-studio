# Keybow Wonder Studio — Architecture & Open-Source Contributor Guide

Keybow Wonder Studio is a modular, offline-first creative studio, Scratch-style visual programmer (**Magic Blocks**), and multi-game arcade for the **Pimoroni Keybow 2040 (PIM565)**.

## 1. System Architecture

```mermaid
flowchart LR
  subgraph Browser["Web Studio (React + TypeScript + Web Audio)"]
    UI["Front Door / Light Studio / Magic Blocks / Arcade"]
    Coord["Rotation & Brightness Transform\n(src/shared/protocol.ts)"]
    T_Sim["VirtualKeybowTransport\n(Offline Simulator)"]
    T_Chaos["ChaosMockTransport\n(QA Fault Injection)"]
    T_WS["WsBridgeTransport\n(Safari + Chrome)"]
    T_Ser["WebSerialTransport\n(Chrome / Edge / Arc)"]
    UI --> Coord
    Coord --> T_Sim
    Coord --> T_Chaos
    Coord --> T_WS
    Coord --> T_Ser
  end

  subgraph Bridge["Local Python Bridge (Zero External Deps)"]
    HTTP["HTTP Static Server\n127.0.0.1:4173"]
    WS["RFC 6455 WebSocket\n/ws/device"]
    SM["SerialDeviceManager\n(termios + auto-detect + backoff)"]
    WS <--> SM
  end

  subgraph Device["Pimoroni Keybow 2040 (RP2040 / CircuitPython)"]
    CDC["usb_cdc.data\n(NDJSON v1)"]
    FW["firmware/keybow-studio-bridge/code.py\n(Non-blocking loop, 15ms keypad.Keys)"]
    LED["IS31FL3731 4x4 RGB Matrix"]
    SW["SW0..SW15 Mechanical Switches"]
    CDC <--> FW
    FW --> LED
    SW --> FW
  end

  T_WS <-->|"ws://127.0.0.1:4173/ws/device"| WS
  SM <-->|"USB-CDC Serial (115200 8N1)"| CDC
  T_Ser <-->|"navigator.serial (0x16D0:0x08C6)"| CDC
```

### Frozen Shared Contracts (`src/shared/`)

Every feature lane builds against four stable contract modules:
- `src/shared/types.ts` — Core types (`RGB`, `LEDFrame`, `KeyEvent`, `RotationDegrees`, `ConnectionSnapshot`, `MascotMood`) and versioned `safeLoadStorage` / `safeSaveStorage`.
- `src/shared/protocol.ts` — Hardware constants (`0x16D0:0x08C6`), bijective rotation math, NDJSON serializers/parsers, `KeybowTransport` interface, and `VirtualKeybowTransport`.
- `src/shared/audioTypes.ts` — `SoundCue` and `SoundEngineAPI` (synthesized Web Audio, zero copyrighted files).
- `src/shared/gameTypes.ts` — `MiniGameDefinition`, `MiniGameProps`, and `GameRuntimeAPI`.

## 2. NDJSON Wire Protocol v1

All lines are UTF-8 JSON objects terminated with `\n`. Hardware key indices `k` are always physical `SW0..SW15` (`0..15`); coordinate rotation is applied on the host.

### Host -> Device

| Message | Example | Effect |
| :--- | :--- | :--- |
| `hello` | `{"t":"hello","v":1}` | Requests device `hello` + current switch bitmask `state`. |
| `ping` | `{"t":"ping","id":7}` | Requests `pong` with matching `id` and device `ms` ticks. |
| `led` | `{"t":"led","k":3,"r":255,"g":0,"b":128}` | Sets one LED in HW index order and enters host-controlled mode. |
| `all` | `{"t":"all","r":0,"g":255,"b":100}` | Sets all 16 LEDs uniformly and enters host-controlled mode. |
| `frame` | `{"t":"frame","hex":"<96 uppercase hex chars>"}` | Atomic 16-LED RGB frame (`RRGGBB` × 16 for `SW0..SW15`). |
| `bright` | `{"t":"bright","v":75}` | Sets global brightness (`0..100`) and re-flushes active LEDs. |
| `idle` | `{"t":"idle","mode":"rainbow"}` | Switches to standalone animation (`rainbow`, `sparkle`, `breathe`, `off`). |
| `diag` | `{"t":"diag"}` | Non-destructive diagnostic readback of brightness, idle mode, key mask, and RGB buffer hash. |

### Device -> Host

| Message | Example | Meaning |
| :--- | :--- | :--- |
| `hello` | `{"t":"hello","v":1,"board":"keybow2040","keys":16,"fw":"1.0.0","caps":["rgb","batch","brightness","anim","diag"]}` | Firmware handshake announcement. |
| `pong` | `{"t":"pong","id":7,"ms":12345}` | Reply to `ping`. |
| `key` | `{"t":"key","k":3,"down":1,"ms":12350}` | Debounced key edge (`down: 1` pressed, `0` released). |
| `state` | `{"t":"state","mask":8}` | 16-bit bitmask of currently pressed switches (`bit k == SWk`). |
| `diag` | `{"t":"diag","v":1,"fw":"1.0.0","bright":100,"idle":"rainbow","mask":0,"frameHash":"811C9DC5","opticalVerified":false}` | Firmware state snapshot (explicitly `opticalVerified: false` — never confused with observed optical LED output). |
| `err` | `{"t":"err","msg":"invalid json"}` | Non-fatal diagnostic reply (never crashes firmware loop). |

*(Over `/ws/device`, the local Python bridge also emits `{"t":"bridge_status","connected":true|false,"state":...,"port":...,"device":...,"lastError":...,"isSimulated":...}` so browser transports track USB hotplug seamlessly.)*

## 3. How to Extend Keybow Wonder Studio

### Adding a New Arcade Mini-Game
1. Create a React component accepting `MiniGameProps` (`{ runtime, onExit }`) in `src/games/`.
2. Use `runtime.subscribeKeys(ev => ...)` for physical/virtual key presses, `runtime.setFrame(frame)` / `runtime.setKeyColor(uiIndex, rgb)` for LEDs, `runtime.sound.play(...)` for audio cues, and `runtime.setMascot(mood, bubble)` for visual feedback.
3. Export a `MiniGameDefinition` object and register it in `src/games/index.ts`.

### Adding New Light Studio Presets or Animations
1. Add pure frame generators `(timeMs: number, params) => LEDFrame` in `src/studio/`.
2. Register the preset icon, color badge, and generator so it works identically on the virtual pad and physical Keybow 2040.

### Adding New Magic Blocks Commands
1. Extend the visual block palette and interpreter in `src/blocks/` using icon-first labels and safe bounded execution loops.
2. Keep persisted programs wrapped with `safeLoadStorage` / `safeSaveStorage` (`schemaVersion: 1`) so returning browsers never crash on older saved blocks.

### Adding Another Hardware Transport
Implement `KeybowTransport` from `src/shared/protocol.ts` in `src/hardware/` and export it from `src/hardware/index.ts`.

## 4. Dependency & License Audit

All runtime and development dependencies use permissive open-source licenses. Zero runtime CDN fetches, zero copyrighted media, and zero Python third-party packages are required.

| Component | Package / Runtime | License | Runtime / Dev |
| :--- | :--- | :--- | :--- |
| Web UI | `react`, `react-dom` | MIT | Runtime |
| Icons | `lucide-react` | ISC | Runtime |
| Build & Test | `vite`, `@vitejs/plugin-react`, `vitest`, `typescript` | MIT / Apache-2.0 | Dev only |
| Local Bridge | Python 3 Standard Library (`bridge/keybow_bridge.py`) | PSF-2.0 | Runtime (0 pip deps) |
| Device Firmware | `firmware/keybow-studio-bridge/` (CircuitPython + `adafruit_is31fl3731`) | MIT | On-device |
| Audio & Mascot | Original Web Audio synthesis + original SVG/Canvas art | MIT | Runtime |

## 5. Architecture Decision Record: Blood v0.0.25 vs USB Web App + Stdlib Bridge

During initial scoping, we considered building a native macOS GUI using **Blood (`v0.0.25`)**. We chose the **offline USB-connected Web App + zero-dependency Python 3 stdlib bridge** instead for four concrete engineering reasons:

1. **Zero-Friction Apple Silicon Portability:** Blood `v0.0.25` is an early-stage language/toolchain requiring native macOS GUI bindings, cross-compilation/signing, and per-architecture rebuilds. In contrast, a static Vite bundle + pure-stdlib Python 3 bridge copies as a tiny `.zip`/`.tar.gz` and runs immediately on any Apple Silicon MacBook Air with zero `sudo`, zero Xcode compilation, and zero `pip install`.
2. **Universal Browser Support (Safari + Chrome):** Chrome/Edge/Arc can speak Web Serial directly to the Keybow 2040, while the local RFC 6455 WebSocket bridge makes Safari work identically with auto-reconnect.
3. **Rapid Kid-Friendly Visual Iteration:** Rich Canvas/SVG animations, custom Web Audio synthesizers, and Scratch-style drag/tap blocks iterate and test cleanly with Vitest and headless browser playtests.
4. **Open-Source Extensibility:** Anyone who owns a Keybow 2040 on macOS, Linux, or Windows can fork this repository, add a mini-game in TypeScript, and run `npm test` without installing niche native toolchains.
