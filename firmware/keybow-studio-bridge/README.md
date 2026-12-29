# Keybow Wonder Studio — CircuitPython Bridge Firmware

Non-blocking CircuitPython firmware for the **Pimoroni Keybow 2040 (PIM565)** that connects all 16 mechanical switches and 16 per-key RGB LEDs to **Keybow Wonder Studio** over USB-C (`usb_cdc.data`).

## Requirements

1. **Board:** Pimoroni Keybow 2040 (RP2040, USB VID `0x16D0`, PID `0x08C6`)
2. **CircuitPython:** Version **9.x or 10.x** built for Pimoroni Keybow 2040
   - Download `.uf2`: <https://circuitpython.org/board/pimoroni_keybow2040/>
3. **Required Library:** `adafruit_is31fl3731`
   - Download the Adafruit CircuitPython Library Bundle matching your CircuitPython major version: <https://circuitpython.org/libraries>
   - Copy the `lib/adafruit_is31fl3731` folder into `/Volumes/CIRCUITPY/lib/adafruit_is31fl3731`

## Fast Install (macOS)

From the root of the Keybow Wonder Studio folder, plug in your Keybow 2040 with a **USB-C data cable** (not a charge-only cable) and run:

```bash
./scripts/install-firmware.sh
```

What this script does automatically:
1. Runs `./scripts/backup-circuitpy.sh` to archive your existing `/Volumes/CIRCUITPY` drive to a timestamped folder before modifying anything.
2. Verifies `/Volumes/CIRCUITPY/lib/adafruit_is31fl3731` is installed (and shows exact download instructions if missing).
3. Copies `boot.py` and `code.py` to `/Volumes/CIRCUITPY/`.
4. Use `./scripts/install-firmware.sh --dry-run` to preview every step without writing to the board.

## Manual Install

1. Back up the entire `CIRCUITPY` drive to your computer first.
2. Ensure `CIRCUITPY/lib/adafruit_is31fl3731/` exists.
3. Copy `boot.py` and `code.py` from this folder to the root of `CIRCUITPY`.
4. Unplug and replug the Keybow 2040 (or press the tiny **RESET** button on the board) so `boot.py` takes effect and activates the secondary USB-CDC data port.

## Safety & Recovery

### Never Locked Out (`CIRCUITPY` Stays Mounted)
`boot.py` deliberately keeps both the `CIRCUITPY` USB drive and the CircuitPython REPL console (`console=True`) enabled alongside `data=True`.

### Physical Safe-Mode Bypass (`SW0`)
If you ever want to boot with only the standard REPL console (disabling `usb_cdc.data`):
1. Hold down **`SW0`** (the **bottom-left key** when the USB-C port is pointing **UP**).
2. Plug in the USB-C cable (or press **RESET**) while still holding `SW0`.
3. Release `SW0` after 1 second. `boot.py` skips enabling `data=True`, and the pad runs its standalone rainbow show while `CIRCUITPY` remains fully accessible.

### Full BOOTSEL Recovery (Reflashing CircuitPython)
If the board ever stops mounting `CIRCUITPY`:
1. Locate the tiny **BOOTSEL** and **RESET** buttons on the Keybow 2040 PCB (near the USB-C edge).
2. Hold **BOOTSEL**, tap **RESET**, then release **BOOTSEL** (or hold **BOOTSEL** while plugging in the USB-C cable).
3. A drive named **`RPI-RP2`** will appear on your Mac.
4. Drag the Pimoroni Keybow 2040 `.uf2` file from <https://circuitpython.org/board/pimoroni_keybow2040/> onto `RPI-RP2`.
5. The board will reboot cleanly as `CIRCUITPY`. Re-copy `lib/adafruit_is31fl3731` and run `./scripts/install-firmware.sh`.

## Hardware Verification Note

This firmware was developed against the verified Pimoroni Keybow 2040 CircuitPython board definitions (`USB_VID=0x16D0`, `USB_PID=0x08C6`, `SW0..SW15`, `adafruit_is31fl3731.keybow2040.Keybow2040` with `pixelrgb(k % 4, k // 4, r, g, b)`). Physical USB hardware validation happens once a physical Keybow 2040 is plugged in.
