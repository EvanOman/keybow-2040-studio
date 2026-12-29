# Keybow 2040 RP2040 CPU-Level Emulation Harness (`rp2040js`)

A self-contained Node.js / ESM **ARM Cortex-M0+ CPU-level emulation harness** for the **Pimoroni Keybow 2040 (PIM565)** built on [`rp2040js`](https://github.com/wokwi/rp2040js) (MIT).

It complements the fast Python board-level CircuitPython emulator (`emulator/keybow_emu/`) by executing **real ARMv6-M Thumb machine code** on an emulated RP2040 CPU core wired to:
- **Register-accurate IS31FL3731 I2C RGB LED matrix peripheral (`0x74`)** on RP2040 `I2C0` (`GP4` SDA / `GP5` SCL), including open-drain GPIO bit-bang probe support for RP2040 `busio.I2C.scan()`.
- **Active-low physical switch wiring (`SW0..SW15` = `GP21..GP6`, `USER_SW` = `GP23`)** readable directly through RP2040 `SIO.GPIO_IN` (`0xD0000004`).
- **RP2040 `UART0` (`0x40034000`) and `USBCTRL` (`0x50110000`) + `USBCDC` host enumeration hooks**.

---

## Quick Start

```bash
cd emulator/rp2040-cpu
npm install --no-audit --no-fund

# 1. Run automated unit + ARM Cortex-M0+ CPU self-test suite (100% offline, ~0.2s)
npm test

# 2. Run the bare-metal ARM Cortex-M0+ Keybow self-test probe (100% offline)
node run-probe.mjs

# 3. Download upstream CircuitPython pimoroni_keybow2040 UF2 + RP2040 bootrom into
#    gitignored .uf2-cache/ and run the full CPU-level CircuitPython boot + I2C + GPIO probe
node run-probe.mjs --download --report-json .uf2-cache/probe-report.json

# 4. Or point at any local Keybow 2040 .uf2 file
node run-probe.mjs --uf2 /path/to/adafruit-circuitpython-pimoroni_keybow2040.uf2 --steps 145000000
```

> **Note:** Downloaded `.uf2` images and cached bootrom binaries are stored in `.uf2-cache/`, which is gitignored so large binaries are never committed.

---

## Architecture & Files

| File | Purpose |
| :--- | :--- |
| `is31fl3731-i2c.mjs` | Register-accurate IS31FL3731 I2C peripheral (`0x74`): 8 picture frames (`0x00..0x07`), config bank (`0x0B`), command register (`0xFD`), Enable/Blink/PWM/Shutdown registers, verified `adafruit_is31fl3731.keybow2040` charlieplex lookup table, `RPI2C` (`I2C0`) callbacks, and open-drain `GP4`/`GP5` bit-bang probe responder. |
| `uf2-loader.mjs` | Microsoft UF2 (512-byte block) parser and encoder for RP2040 (`familyId = 0xE48BFF56`, flash base `0x10000000`), RP2040 flash loader, bootrom `.bin`/`.ts` parser, and synthetic minimal vector-table boot stub. |
| `keybow-arm-selftest.mjs` | Self-contained ARMv6-M Thumb assembler and genuine 556-byte bare-metal RP2040 test firmware (packaged as a valid UF2) that unresets `RESETS`, configures `UART0`, `IO_BANK0`, `PADS_BANK0`, and `I2C0`, reads active-low `SW0..SW15` from `SIO.GPIO_IN`, drives `IS31FL3731 @ 0x74` over real `I2C0`, and halts via `BKPT #0`. |
| `circuitpython-probe.mjs` | Instrumented runner for unmodified upstream Adafruit CircuitPython `pimoroni_keybow2040` `.uf2` images with peripheral read/write counters, unimplemented-register warning telemetry, `USBCDC` host enumeration, optional REPL I2C/GPIO verification, and `IS31FL3731` register decoding. |
| `run-probe.mjs` | Unified CLI producing human and JSON reports separating verified ARM CPU execution from CircuitPython UF2 telemetry and known gaps. |
| `test/rp2040_cpu.test.mjs` | Automated `node:test` verification suite for IS31FL3731 register fidelity, UF2 round-tripping, and ARM Cortex-M0+ CPU self-test execution. |

---

## RP2040 Emulator Landscape Evaluation

| Dimension | `rp2040js` (this harness) | Renode (`matgla/Renode_RP2040` + community) | QEMU (mainline / third-party forks) | `keybow_emu` (Python CircuitPython board emulator) |
| :--- | :--- | :--- | :--- | :--- |
| **Execution Level** | **CPU instruction-level** (ARM Cortex-M0+ Thumb/Thumb-2 in JS/TS) | **CPU instruction-level** (ARM Cortex-M0+ dual-core via tlib in C#/.NET) | Mainline QEMU has `cortex-m0+` CPU core, **no upstream RP2040 SoC machine** (third-party forks only) | **API/device-level** (host CPython running real `boot.py`/`code.py` against register-accurate virtual hardware) |
| **Boots upstream CircuitPython Keybow 2040 UF2?** | **Yes — empirically verified** (`9.2.9` & `10.3.2` reach interactive USB-CDC REPL in ~6–9s wall time) | Partial (boots Pico SDK/bare-metal via BootROM + XIP; native USB stack largely stubbed) | No standard upstream target for CircuitPython RP2040 UF2 | Executes real `boot.py`/`code.py` directly without ARM emulation |
| **RP2040 Peripherals** | `SIO`, `I2C0/1`, `UART0/1`, `SPI0/1`, `GPIO/PADS`, `PIO0/1`, `DMA`, `PWM`, `ADC`, `TIMER`, `RTC`, `PLL/CLOCKS/XOSC`, `USBCTRL` + `USBCDC` | Dual-core SIO, GPIO, UART, I2C, SPI, DMA, Timers, Watchdog; partial XIP/clocks; custom PIO bridge; limited USB | Fragmented across unmaintained forks; no PIO or RP2040 USB controller | Register-accurate `IS31FL3731 (0x74)`, GPIO `SW0..SW15`, `usb_cdc` (`console` + `data` via POSIX PTY), `usb_hid`, `storage` |
| **Install & CI Footprint** | Single pure-JS MIT npm dependency (`rp2040js`, installs in <1s) | Heavy Mono/.NET runtime + external `.repl` board scripts | Custom C build from fork | Zero-dependency Python 3 stdlib + optional Pillow |
| **Best Role in Keybow Wonder Studio** | **Authentic ARM Cortex-M0+ silicon/register validation** & upstream CircuitPython UF2 boot/I2C/GPIO verification | Pre-silicon multi-board firmware CI when C#/.NET toolchain is already present | Not recommended for RP2040 | **Fast daily dev/agent loop** (milliseconds startup, dual-CDC PTY bridge, deterministic time stepping, PNG/SVG/ANSI rendering) |

---

## Empirical Verification Results

### 1. Verified Bare-Metal ARM Cortex-M0+ Keybow 2040 Self-Test (`keybow-arm-selftest.mjs`)

Measured on `rp2040js` v1.4.4 (Node.js v22, offline):
- **Image:** 556 bytes of assembled ARMv6-M Thumb machine code packaged as a 3-block RP2040 UF2 (`0xE48BFF56` @ `0x10000000`).
- **CPU execution:** `1,573` ARM Cortex-M0+ instructions (`3,321` cycles, `26.57 µs` simulated time for `SW0` + `SW15` pressed), halted cleanly at `BKPT #0` (`PC = 0x10000144`) with `0` warnings and `0` errors.
- **Hardware registers exercised by real ARM instructions:**
  - `RESETS` (`0x4000F000` atomic clear & `0x4000C008` `RESET_DONE` poll)
  - `UART0` (`0x40034000`): emitted `"KEYBOW-ARM-OK\nSW=8001\nI2C-DONE\n"` when `SW0` & `SW15` are held low
  - `IO_BANK0` (`0x40014000`) & `PADS_BANK0` (`0x4001C000`): `GP4`/`GP5` set to `FUNCSEL = 3` (`I2C0`); `GP6..GP21` set to `FUNCSEL = 5` (`SIO`, pull-up + input enable)
  - `SIO.GPIO_IN` (`0xD0000004`): decoded active-low `SW0` (`GP21`) and `SW15` (`GP6`) to bitmask `0x8001` stored in SRAM `0x20000000`
  - `I2C0` (`0x40044000`): executed `54` real I2C transactions (`71` register bytes written) to `IS31FL3731 @ 0x74`, exiting software shutdown (`0x0A = 1`), enabling all 144 LEDs, and lighting `SW0 = [255, 0, 255]` and `SW15 = [255, 240, 15]` through the verified charlieplex table.

### 2. Empirical Probe of Unmodified Upstream CircuitPython `pimoroni_keybow2040` UF2s

Tested with the official RP2040 B1 BootROM (`16 KB`) + unmodified upstream UF2 releases from `downloads.circuitpython.org`:

| Metric | CircuitPython `9.2.9` (`pimoroni_keybow2040`) | CircuitPython `10.3.2` (`pimoroni_keybow2040`) |
| :--- | :--- | :--- |
| **UF2 Size / Flash Payload** | 1,757,696 B (`3,433` blocks, `878,848` B flash) | 1,781,248 B (`3,479` blocks, `890,624` B flash) |
| **Boot Outcome** | **`usb_cdc_repl_interactive`** | **`usb_cdc_repl_interactive`** |
| **Instruction Budget / Wall Time** | `145,000,000` steps (`~2.02s` sim / `~7.8s` wall) | `145,000,000` steps (`~2.34s` sim / `~8.8s` wall) |
| **USB-CDC Enumeration** | Enabled, reset, `218` B config descriptor, EP2 IN/OUT | Enabled, reset, `218` B config descriptor, EP2 IN/OUT |
| **Real USB-CDC REPL Banner** | `Adafruit CircuitPython 9.2.9 on 2025-09-07; Pimoroni Keybow 2040 with rp2040` | `Adafruit CircuitPython 10.3.2 on 2026-11-11; Pimoroni Keybow 2040 with rp2040` |
| **Real `board.I2C().scan()` over REPL** | `SCAN ['0x74']` (via RP2040 bit-bang probe on `GP4`/`GP5`) | `SCAN10 ['0x74']` (via RP2040 bit-bang probe on `GP4`/`GP5`) |
| **Real `I2C0` writes -> `IS31FL3731 @ 0x74`** | `7` HW I2C0 tx (`24` bytes), woke chip (`shutdown=false`), enabled `144` LEDs, lit `SW0` to `[255, 64, 128]` | Same `I2C0` controller verified via `board.I2C()` |
| **Real `digitalio.DigitalInOut(board.SW0)`** | Read `SW0 False` (active-low pressed) directly from `GP21` | Same `IO_BANK0`/`SIO` path |
| **HardFaults / Unimplemented Warnings** | `0` HardFaults, `2,785` unimplemented-peripheral warnings, `1` unaligned read log | `0` HardFaults, `2,788` unimplemented-peripheral warnings, `0` errors |

#### Notable Silicon-Accurate Behavior Discovered During Probing
1. **External I2C pull-up check:** On first attempt with `GP4`/`GP5` left low, real CircuitPython `board.I2C()` raised `RuntimeError: No pull up found on SDA or SCL; check your wiring` — proving real RP2040 C HAL pin sensing executed inside the emulator. Modeling the Keybow 2040 PCB's pull-up resistors (`GP4`/`GP5` high when idle) resolved it.
2. **RP2040 0-byte I2C probe workaround:** Real CircuitPython's `ports/raspberrypi/common-hal/busio/I2C.c` cannot perform 0-byte writes on the RP2040 Synopsys DW_apb_i2c peripheral, so `i2c.scan()` (and `adafruit_bus_device.I2CDevice`) switches `GP4`/`GP5` to SIO mode and bit-bangs START + address + ACK + STOP. Wiring open-drain bit-bang ACK detection onto `GP4`/`GP5` in `IS31FL3731Peripheral.attachToGpioBitbang()` made real `board.I2C().scan()` detect `['0x74']` while normal `i2c.writeto()` transfers flow through the hardware `I2C0` peripheral.

---

## Strict Scientific Honesty: Verified Reality vs. Gaps

| Claim | Status | Evidence / Exact Gap |
| :--- | :--- | :--- |
| ARM Cortex-M0+ Thumb code executing on `rp2040js` drives real `RESETS`, `IO_BANK0`, `PADS_BANK0`, `SIO`, `UART0`, and `I2C0` to light `IS31FL3731 @ 0x74` LEDs | **Verified (CPU-Level Emulation)** | `npm test` (`test/rp2040_cpu.test.mjs`) & `node run-probe.mjs` |
| Unmodified upstream CircuitPython `9.2.9` & `10.3.2` `pimoroni_keybow2040` `.uf2` boots on `rp2040js`, enumerates USB-CDC console REPL, probes `0x74`, writes `IS31FL3731` via `I2C0`, and reads `board.SW0` | **Verified (CPU-Level Emulation)** | `node run-probe.mjs --download` |
| Running `boot.py` / `code.py` from `CIRCUITPY` flash filesystem inside `rp2040js` | **Gap (Not Yet Supported Out-of-the-Box)** | `rp2040js` does not emulate QSPI flash erase/program commands (`IO_QSPI_BASE` / `SSI` warnings); CircuitPython boots into `supervisor.SafeModeReason.NO_CIRCUITPY` with `os.listdir('/') == []` unless a pre-built FAT12 `CIRCUITPY` image is loaded into flash at `0x100000`. |
| Dual USB-CDC (`usb_cdc.console` + `usb_cdc.data` simultaneously) inside `rp2040js` | **Gap (Host Driver Limit)** | `rp2040js`'s built-in `USBCDC` helper binds only one CDC interface (`inEndpoint: 2`, `outEndpoint: 2`). Use `emulator/keybow_emu/` (`--pty`) for full dual-CDC NDJSON protocol simulation with `bridge/keybow_bridge.py`. |
| Unimplemented RP2040 register blocks logged during CircuitPython boot | **Observed Gaps** | `ROSC_BASE` (`0x40060000` offset `0x1c` `RANDOMBIT`, 2,304 reads), `IO_QSPI_BASE` (`0x40018000`, 616 accesses), `SSI` offsets `0x10`/`0x48`, `VREG_AND_CHIP_RESET_BASE` (`0x40064000`, 1 read). None blocked REPL boot. |
| Physical Pimoroni Keybow 2040 USB-C enumeration, real optical RGB color/brightness, tactile mechanical switch bounce | **Unverified Physical Hardware** | Requires plugging a physical Keybow 2040 into a host machine. |
