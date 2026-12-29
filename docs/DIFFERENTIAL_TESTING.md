# Differential Testing & Sim-to-Real Calibration Guide

When you plug in a real **Pimoroni Keybow 2040 (PIM565)**, the differential harness (`diff_harness/`) runs the **exact same deterministic JSON test vectors** against both the Python CircuitPython emulator and your physical board over USB-CDC serial, compares them against versioned tolerances, and generates a `calibration_patch.json` to close the sim-to-real gap.

---

## 1. The Four Verification Layers (Optical Honesty)

Every trace (`schemaVersion: 1`, `traceFormat: "keybow-diff-trace/v1"`) and every comparison report separates four layers so serial communication is never confused with physical light output:

1. **`commandAck`:** The device accepted and replied to NDJSON commands (`hello`, `ping`, `led`, `all`, `frame`, `bright`, `idle`, `diag`).
2. **`mcuStateReadback`:** Firmware replied to `{"t":"diag"}` with its internal brightness, idle mode, pressed-key bitmask, and deterministic FNV-1a 32-bit hash of the 48-byte scaled RGB buffer. Firmware **always** sets `"opticalVerified": false`.
3. **`emulatorRegisterDecode`:** Available on `--target emu` only — independently decodes the virtual IS31FL3731 I2C PWM/Enable/Shutdown registers at `0x74` and checks their hash against the expected frame.
4. **`observedOpticalBehavior`:** Defaults to `"status": "unmeasured", "opticalVerified": false`. Only becomes `"pass"` or `"fail"` when you explicitly record a human visual or camera check (`--optical-check pass|fail --optical-notes "..."`).

The schema validator **rejects** any trace that claims `opticalVerified: true` while `observedOpticalBehavior.status == "unmeasured"` or from an MCU `diag` response.

---

## 2. Canonical Test Vectors (`diff_harness/vectors/`)

| Vector | What It Tests | Emulator (`--target emu`) | Physical Board (`--target serial`) |
| :--- | :--- | :--- | :--- |
| `01_handshake_and_timing.json` | `hello` descriptor parity + 20× `ping`/`pong` RTT (`min`/`p50`/`p95`/`max`) and consecutive jitter | Automated | Automated |
| `02_led_protocol_and_readback.json` | `led`, `all`, `frame` (96-hex), `bright` (100% & 50%), `idle` + exact FNV-1a `diag` buffer hash parity & `opticalVerified: false` | Automated + IS31FL3731 decode | Automated (`diag` readback) |
| `03_orientation_and_keys.json` | Corner switches (`SW3`, `SW0`, `SW12`, `SW15`) top-left rotation alignment + full 16-key sweep (`SW0..SW15`), press/release ordering, and bounce detection | Automated (`set_key`) | Guided prompts when `--interactive` is set (otherwise `WARN` skipped) |
| `04_resilience_and_reconnect.json` | Malformed JSON error recovery, 30-frame burst backpressure + final `diag` hash, and serial close/reopen reconnect latency | Automated | Automated |

---

## 3. Step-by-Step macOS Workflow (Apple Silicon MacBook Air)

### Step 1: Back Up & Install Safe Studio Firmware

Always back up `/Volumes/CIRCUITPY` before installing firmware:

```bash
python3 -m keybowctl firmware backup
python3 -m keybowctl firmware install
```

Unplug and replug the Keybow 2040 **once** using a USB-C **data** cable so `boot.py` enables the dedicated `usb_cdc.data` port (while keeping `CIRCUITPY` and the REPL console mounted; hold `SW0` on boot at any time for safe mode).

### Step 2: Find Your Keybow 2040 Serial Data Port

List available USB-CDC callout ports:

```bash
ls -l /dev/cu.usbmodem*
```

On macOS with dual USB-CDC enabled (`console=True, data=True`), CircuitPython typically exposes two ports (for example `/dev/cu.usbmodem14201` for REPL console and `/dev/cu.usbmodem14203` for Studio data). You can omit `--port` to let `keybowctl` auto-detect the data port via `hello` handshake, or pass `--port /dev/cu.usbmodem14203` explicitly.

### Step 3: Record the Emulator Baseline Trace

```bash
python3 -m keybowctl diff record \
  --target emu \
  --out artifacts/emu.trace.json
```

### Step 4: Record the Real Hardware Trace

For a full check including physical key orientation and switch sweep:

```bash
python3 -m keybowctl diff record \
  --target serial \
  --port /dev/cu.usbmodem14203 \
  --interactive \
  --out artifacts/real.trace.json
```

Follow the terminal prompts to press each corner key (`SW3`, `SW0`, `SW12`, `SW15`) and sweep `SW0..SW15`.

If you visually watched the LEDs during Vector 02 (`two_corner_leds`, `gradient_frame_100pct`, `gradient_frame_50pct_brightness`, `solid_all_100pct`, `idle_off_cleanup`) and want to record your optical observation honestly:

```bash
python3 -m keybowctl diff record \
  --target serial \
  --port /dev/cu.usbmodem14203 \
  --interactive \
  --optical-check pass \
  --optical-notes "Visually confirmed corner colors, 50% dim step, and full off on Keybow 2040." \
  --out artifacts/real.trace.json
```

*(Never pass `--optical-check pass` unless you actually inspected the physical LEDs!)*

### Step 5: Compare Traces & Generate a Calibration Patch

```bash
python3 -m keybowctl diff compare \
  artifacts/emu.trace.json \
  artifacts/real.trace.json \
  --out-json artifacts/diff_report.json \
  --out-md artifacts/diff_report.md \
  --out-calibration artifacts/calibration_patch.json
```

Exit codes:
- `0` on `PASS` or `WARN` (pass `--strict-warn` to treat `WARN` as exit code `1`)
- `1` on `FAIL`

### Step 6: Apply the Calibration Patch & Re-Verify

Inspect `artifacts/calibration_patch.json`:

```json
{
  "schemaVersion": 1,
  "latency_ms": 2.49,
  "jitter_ms": 1.07,
  "debounce_s": 0.015
}
```

Re-run the emulator with the measured hardware calibration profile and re-compare:

```bash
python3 -m keybowctl diff record \
  --target emu \
  --calibration artifacts/calibration_patch.json \
  --out artifacts/emu-calibrated.trace.json

python3 -m keybowctl diff compare \
  artifacts/emu-calibrated.trace.json \
  artifacts/real.trace.json \
  --out-md artifacts/diff_report_calibrated.md
```

You can also pass the same calibration file to the live Web Studio emulator:

```bash
python3 -m keybowctl studio --emu --emu-calibration artifacts/calibration_patch.json
```

---

## 4. Offline CI Verification (Sample Fixtures)

Before physical hardware is plugged in, you can verify the comparator pipeline end-to-end using the bundled sample fixtures (note that `sample_real_synthetic_fixture.trace.json` is explicitly tagged as a synthetic CI fixture, not a real-board capture):

```bash
python3 -m keybowctl diff compare \
  diff_harness/fixtures/sample_emu_baseline.trace.json \
  diff_harness/fixtures/sample_real_synthetic_fixture.trace.json
```

---

## 5. Customizing Tolerances (`diff_harness/tolerances.json`)

| Field | Default | Meaning |
| :--- | :--- | :--- |
| `protocolParity` | `"exact"` | `hello` version, board name, key count, and zero missed pings must match exactly |
| `keyIndexParity` | `"exact"` | Corner rotations and all 16 switch indices + press/release order must match exactly |
| `frameHashParity` | `"exact"` | Every LED checkpoint FNV-1a 32-bit `frameHash` must match bit-for-bit |
| `rttP50DeltaMs` | `15.0` | Max allowed `|candidate_p50 - baseline_p50|` in milliseconds |
| `rttP95DeltaMs` | `35.0` | Max allowed `|candidate_p95 - baseline_p95|` in milliseconds |
| `jitterDeltaMs` | `15.0` | Max allowed `|candidate_jitter - baseline_jitter|` in milliseconds |
| `maxDroppedFrames` | `0` | Max allowed dropped frames in the 30-frame burst test |
| `reconnectMaxMs` | `4000.0` | Max allowed serial close/reopen recovery latency in milliseconds |
| `warnRatio` | `0.75` | Numeric deltas reaching `>= 75%` of their threshold emit `WARN` |

Pass `--tolerances path/to/custom_tolerances.json` to override defaults for specialized USB hubs or slow hosts.
