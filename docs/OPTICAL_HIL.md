# Keybow 2040 Optical Hardware-in-the-Loop (HIL) Verification Guide

`optical_hil` is a privacy-first, closed-loop optical verification harness for **Keybow Wonder Studio** on the **Pimoroni Keybow 2040 (PIM565)**. It lets developers and coding agents pair non-destructive USB-CDC serial interrogation with a webcam looking at the physical 4×4 RGB keypad — closing the loop from firmware commands to real emitted photons.

---

## 1. Architecture: Three Independent Truth Channels

Software protocol replies alone cannot prove that physical LEDs lit up with the right colors, brightness, or orientation. `optical_hil` explicitly separates and cross-checks three independent channels on every step:

```text
                       +----------------------------+
                       |   Deterministic Vector     |
                       |  (standard / holdout)      |
                       +-------------+--------------+
                                     |
                   +-----------------+-----------------+
                   |                                   |
                   v                                   v
      +--------------------------+        +--------------------------+
      | Channel 1: USB-CDC DUT   |        | Channel 2: Reference     |
      | Non-destructive NDJSON   |        | Emulator Model           |
      | hello/ping/diag/led/all  |        | Expected 16x HW RGB +    |
      | (diag.opticalVerified=F) |        | brightness/gamma curve   |
      +------------+-------------+        +------------+-------------+
                   |                                   |
                   | Physical IS31FL3731 LEDs          |
                   v                                   |
      +--------------------------+                     |
      | Channel 3: Camera ROI    |                     |
      | On-device 4x4 ROI crop   |                     |
      | Multi-frame trimmed med. |                     |
      | Photometric calibration  |                     |
      +------------+-------------+                     |
                   |                                   |
                   +-----------------+-----------------+
                                     v
                     +-------------------------------+
                     | Strict 3-Channel Analyzer     |
                     | PASS | FAIL | WARN |          |
                     | UNKNOWN | SKIPPED             |
                     | + Root-Cause Diagnosis Engine |
                     +---------------+---------------+
                                     |
                                     v
          optical_report.json | optical_report.md | contact_sheet.png
```

### Non-Negotiable Anti-False-Pass Invariants

1. **USB ACK ≠ Optical Proof:** If the board returns valid USB replies and `diag` frame hashes, yet a physical LED remains dark (or swapped, or rotated), the verdict is **`FAIL`** — never `PASS`.
2. **Firmware `diag` Honesty:** Firmware diagnostic replies explicitly report `"opticalVerified": false`.
3. **Never Assume FPS:** Calibration always measures real effective FPS, `p50`/`p95` frame intervals, jitter, and dropped frames before computing `minSafeStepMs >= max(4 * frame_interval_ms, 250)`.
4. **Sub-FPS Guard:** Any optical step shorter than `minSafeStepMs` (such as fast flicker or sub-frame PWM) is marked **`SKIPPED`**, never falsely passed.
5. **Unverified Hardware = `UNKNOWN`:** A missing camera, unplugged Keybow 2040, invalid calibration, or clipped/saturated sensor emits **`UNKNOWN`**, never `PASS`.
6. **Non-Destructive USB Only:** The harness sends only read/display NDJSON commands and error-resilience checks. It never writes to flash, mounts `CIRCUITPY` for edits, or flashes UF2 firmware.

---

## 2. Privacy-First Camera Design

Because a laptop or USB webcam sits on a real desk in a real home or office, `optical_hil` enforces strict privacy defaults:

- **Explicit Consent Flag Required:** `OpenCVCameraSource` raises `PermissionError` before touching OpenCV or macOS AVFoundation unless `--allow-camera` is explicitly passed.
- **On-Device Geometric Crop Only (`save_full_frame=False`):** Immediately after the 4 corner LED beacons locate the Keybow 2040 rectangle, the camera driver crops every frame in-memory strictly to the Keybow 4×4 bounding box. Room background, desk contents, and faces are discarded before analysis or contact-sheet rendering.
- **Zero Audio Capture:** Only video frames are read; microphone streams are never opened.
- **Intentional Capture & Clean Release:** Camera handles open only during active `calibrate` or `run` commands and are guaranteed released on exit or exception.
- **Local Artifacts Only:** Nothing is uploaded automatically. Keep run directories out of Git (recommended `.gitignore` entry: `.optical-hil-runs/`). Never commit real desk photos or calibration captures from personal environments.

---

## 3. Quick Start: Offline Synthetic Loop (Zero Extra Installs)

`optical_hil` imports with zero third-party dependencies (using Python 3 stdlib + Pillow for PNG contact sheets, with an automatic SVG fallback). You can exercise the full closed loop immediately using the built-in realistic synthetic camera fixture:

```bash
# 1. Inspect the full automated vs. manual command coverage matrix
python3 -m optical_hil coverage

# 2. Run guided synthetic calibration (perspective quad, WB gain, crosstalk, FPS timing)
python3 -m optical_hil calibrate \
  --synthetic \
  --out .optical-hil-runs/synth-cal.json

# 3. Run the complete standard + held-out suites and generate reports + contact sheet
python3 -m optical_hil run \
  --synthetic \
  --calibration .optical-hil-runs/synth-cal.json \
  --suite all \
  --out-dir .optical-hil-runs/synth-report
```

You can also test the anti-false-pass fault detectors directly:

```bash
# Dead LED SW5 (USB ACK succeeds, optical SW5 stays dark => FAIL with SW5 diagnosis)
python3 -m optical_hil run --synthetic --calibration .optical-hil-runs/synth-cal.json \
  --suite standard --fault-dead-led 5 --out-dir .optical-hil-runs/fault-dead-led

# Physical 90-degree rotation mismatch => FAIL + rotation diagnosis
python3 -m optical_hil run --synthetic --calibration .optical-hil-runs/synth-cal.json \
  --suite holdout --fault-rotate 90 --out-dir .optical-hil-runs/fault-rotate

# Red/Green channel swap => FAIL + G/R/B swap diagnosis
python3 -m optical_hil run --synthetic --calibration .optical-hil-runs/synth-cal.json \
  --suite holdout --fault-swap-rg --out-dir .optical-hil-runs/fault-swap
```

---

## 4. Apple Silicon MacBook Air Physical Setup

When you have a physical Pimoroni Keybow 2040 and a MacBook Air (or external USB webcam):

### Optional Dependencies

Install OpenCV + NumPy for real macOS AVFoundation webcam capture:

```bash
pip install -e ".[optical]"
# or directly:
pip install opencv-python-headless numpy pillow
```

### macOS Permissions

Grant camera access to your terminal app (`Terminal`, `iTerm2`, `Ghostty`, or VS Code) under:
**System Settings → Privacy & Security → Camera**.

### Desk Lighting & Camera Placement Tips

1. **Positioning:** Place the Keybow 2040 flat on a matte dark surface (a desk mat works well) with the camera angled 45°–90° overhead so all 16 keycaps are clearly separated without tall keycap occlusion.
2. **Avoid Direct Specular Glare:** Clear DSA keycaps reflect overhead ceiling lamps. Dim bright overhead lights or place a sheet of thin translucent parchment/diffuser paper lightly above the desk lamp to soften reflections.
3. **Avoid Clipping:** Keybow 2040 LEDs are bright! If the calibration report warns about `saturatedKeys` or `sensor_saturation_clipping`, lower room lighting slightly or allow exposure lock (`--camera 0 --allow-camera` attempts manual exposure lock automatically via AVFoundation).
4. **Watch Out for Selfie Mirroring:** Built-in front webcams sometimes mirror horizontally depending on software settings. The 4-corner beacon detector checks chirality automatically and warns if the feed appears mirrored.

### Identifying the Keybow 2040 Data Serial Port on macOS

With Keybow Wonder Studio firmware installed (`boot.py` + `code.py`), macOS enumerates two `/dev/cu.usbmodem*` ports for VID `0x16D0` / PID `0x08C6`:
- Lower suffix (e.g., `/dev/cu.usbmodem14201`) = CircuitPython REPL console
- Higher suffix (e.g., `/dev/cu.usbmodem14203`) = `usb_cdc.data` NDJSON studio channel

Use the higher-suffix `usb_cdc.data` device path for `--port`.

---

## 5. First Real Calibration & Closed-Loop Iteration Workflow

The harness is designed for an evidence-driven closed loop between real hardware, emulator fidelity, and held-out validation:

```text
calibrate -> run standard -> inspect JSON + contact_sheet.png -> diagnose
    -> refine emulator brightness/gamma/color model -> rerun holdout suite
```

### Step 1: Calibrate Against Live Hardware

```bash
python3 -m optical_hil calibrate \
  --camera 0 \
  --allow-camera \
  --port /dev/cu.usbmodem14203 \
  --out .optical-hil-runs/macbook-cal.json
```

What calibration measures automatically:
1. **Effective Camera Timing:** Captures live frames to compute real `effectiveFps`, `intervalP50Ms`, `intervalP95Ms`, `jitterMs`, `droppedFrames`, `exposureLocked`, and `minSafeStepMs`.
2. **4-Corner LED Beacon Homography:** Flashes `SW3`, `SW15`, `SW0`, and `SW12` sequentially against a dark baseline to recover exact perspective quad geometry, physical orientation (`0°/90°/180°/270°`), and mirror chirality.
3. **Immediate Privacy ROI Crop:** Locks the camera driver to the tight 4×4 Keybow crop rectangle before taking any photometric frames.
4. **Photometric Profile:** Samples dark/ambient floor per key, primary `R`/`G`/`B`/`W`/`Mid-50%` gains and saturation headroom, plus single-key neighbor crosstalk ratio.

*(If an unusual lighting angle prevents automatic beacon detection, pass explicit pixel corners with `--corners x0,y0,x1,y1,x2,y2,x3,y3 --rotation 0`.)*

### Step 2: Run the Standard Command Coverage Suite

```bash
python3 -m optical_hil run \
  --camera 0 \
  --allow-camera \
  --port /dev/cu.usbmodem14203 \
  --calibration .optical-hil-runs/macbook-cal.json \
  --suite standard \
  --out-dir .optical-hil-runs/run-standard
```

Inspect:
- `.optical-hil-runs/run-standard/optical_report.json` (structured per-step, per-key metrics, root-cause diagnoses, and `calibrationPatchSuggestions`)
- `.optical-hil-runs/run-standard/optical_report.md` (executive summary & coverage table)
- `.optical-hil-runs/run-standard/contact_sheet.png` (side-by-side **Expected 4×4** | **Observed Cropped ROI** | **Per-Key Diff & Verdict**)

### Step 3: Tune Emulator Model & Verify on Held-Out Generalization Suite

Never tune only on the patterns used to fit calibration! After updating emulator gamma/brightness or firmware color curves based on `calibrationPatchSuggestions`, validate on the unseen `holdout` suite (secondary hues, pastel quadrants, dimmed checkerboard, diagonal gradients):

```bash
python3 -m optical_hil run \
  --camera 0 \
  --allow-camera \
  --port /dev/cu.usbmodem14203 \
  --calibration .optical-hil-runs/macbook-cal.json \
  --suite holdout \
  --emulator-gamma 1.0 \
  --out-dir .optical-hil-runs/run-holdout
```

---

## 6. Physical Limits & Honest Measurement Boundaries

| Physical Phenomenon | MacBook Air Webcam (~30 FPS) Limit | How `optical_hil` Handles It |
| :--- | :--- | :--- |
| **IS31FL3731 LED PWM (~400 Hz+)** | Cannot resolve individual PWM pulses or sub-millisecond timing | Enforces `minSafeStepMs >= 4 * frame_interval_ms`; flags sub-FPS steps `SKIPPED`, never `PASS` |
| **Rolling Shutter** | Top and bottom rows expose at slightly different instants during LED changes | Waits settle delay and discards initial `settleFrames` before sampling trimmed medians |
| **Camera RGB ≠ Electrical Current** | Auto-WB, sensor spectral filters, and keycap diffusion shift absolute RGB | Uses dark-floor subtraction, per-channel gain calibration, Rec.709 relative luminance, and circular HSV hue tolerances |
| **Auto-Exposure Drift** | Some macOS webcams ignore manual exposure APIs | Reads back actual driver property to report honest `exposureLocked` truth and warns when unlocked |
| **Neighbor Keycap Bleed** | Adjacent lit clear keycaps scatter light into dark neighbors | Insets each key sampling ROI by 22% from cell boundaries and measures `crosstalkRatio` during calibration |
| **Physical Mechanical Switches** | A webcam cannot press physical switches or verify USB HID host keystrokes | Separated into explicit `manual_only` checklist items in `python3 -m optical_hil coverage` |

---

## 7. Manual Physical-Input Checklist & Future Extensions

Automated webcam HIL verifies every USB-CDC display/diagnostic command, but physical switch actuation remains a separate manual checklist:
- Press & release each physical key `SW0..SW15` (verify 15 ms hardware debounce and `{"t":"key","k":...,"down":0|1}`).
- Hold 2–4 keys simultaneously and confirm `{"t":"state","mask":...}` bitmask accuracy.
- Hold `SW0` while plugging in USB-C to verify `boot.py` safe-mode bypass (`CIRCUITPY` mounted, `console=True`, `data=False`).
- Verify standalone USB HID macro scripts via OS keyboard event monitoring when running HID firmware.

### Planned Extension Points
- **High-Speed Camera Backend:** Implement `CameraSource` for 120–240 FPS global-shutter USB cameras to tighten `minSafeStepMs` and inspect rapid game animations.
- **Physical Switch Actuator:** Pair a future solenoid/servo jig with `KeybowDeviceTransport` to automate `manual_physical_switches` and `manual_chord_state_mask` end-to-end.
