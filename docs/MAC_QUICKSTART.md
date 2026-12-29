# Apple Silicon MacBook Air Quickstart

Get **Keybow Wonder Studio** running with your **Pimoroni Keybow 2040** in under 3 minutes — zero `sudo`, zero `pip install`, zero drivers, and 100% offline.

## Step 1: Unpack the Portable Mac Kit

Copy `keybow-wonder-studio-mac-kit.zip` (or `.tar.gz`) onto your MacBook Air and double-click it to unpack the `keybow-wonder-studio-mac-kit` folder anywhere (for example, `~/Desktop/keybow-wonder-studio-mac-kit`).

## Step 2: Plug In Your Keybow 2040 (Check Your Cable!)

> **Important: Use a USB-C DATA cable!**
> Many USB-C charging cables only have power wires. If `/Volumes/CIRCUITPY` does not appear in Finder within 5 seconds of plugging in, swap to a known data-capable USB-C cable (such as a phone sync or SSD cable).

Once plugged in, you should see a drive named **`CIRCUITPY`** in Finder.

## Step 3: Back Up `CIRCUITPY` & Check `adafruit_is31fl3731`

Open **Terminal** in the `keybow-wonder-studio-mac-kit` folder and check whether the Adafruit IS31FL3731 LED library is already on your board:

```bash
ls /Volumes/CIRCUITPY/lib/
```

- If you see `adafruit_is31fl3731` (folder or `.mpy`), you are ready for Step 4!
- If it is missing:
  1. Check your board's CircuitPython version in `/Volumes/CIRCUITPY/boot_out.txt` (e.g. `9.x` or `10.x`).
  2. Download the matching **Adafruit CircuitPython Library Bundle** from <https://circuitpython.org/libraries>.
  3. Copy `lib/adafruit_is31fl3731` from the bundle into `/Volumes/CIRCUITPY/lib/adafruit_is31fl3731`.

## Step 4: Install Keybow Wonder Studio Firmware (Safe + Auto-Backup)

Preview first (optional dry run):

```bash
./scripts/install-firmware.sh --dry-run
```

Then install:

```bash
./scripts/install-firmware.sh
```

This script **automatically backs up `/Volumes/CIRCUITPY`** into `backups/circuitpy-backup-<timestamp>/` before copying `boot.py` and `code.py`.

**Unplug and replug your Keybow 2040 once** (or tap the small **RESET** button on the board) so `boot.py` activates the high-speed USB-CDC data port. You should immediately see a soft rainbow animation glowing on the 16 keys!

## Step 5: Launch Keybow Wonder Studio

Double-click **`scripts/start-mac.command`** in Finder (or run `./scripts/start-mac.command` in Terminal).

> **macOS Gatekeeper tip:** If macOS asks before opening a downloaded `.command` file the first time, right-click `scripts/start-mac.command` -> **Open** -> **Open**, or run `chmod +x scripts/start-mac.command && ./scripts/start-mac.command` in Terminal.

What happens automatically:
1. Starts the zero-dependency Python 3 local bridge at `http://127.0.0.1:4173`.
2. Auto-detects your Keybow 2040 serial data port (`/dev/cu.usbmodem*` matching `0x16D0:0x08C6`).
3. Opens Keybow Wonder Studio in **Google Chrome** (if installed) or **Safari / your default browser**.

Keep the small Terminal window open while you play, and close it (or press `Ctrl+C`) when you are done.

## Browser Choice: Safari vs Chrome / Edge / Arc

| Browser | Local Mac Bridge (`start-mac.command`) | Direct USB-C (Web Serial) | Notes |
| :--- | :--- | :--- | :--- |
| **Safari** | Works out of the box! | Not supported by Safari | Use **Local Mac Bridge** in the Connection Drawer (auto-connects via `ws://127.0.0.1:4173/ws/device`). |
| **Chrome / Edge / Arc** | Works out of the box! | Works out of the box! | Pick either **Local Mac Bridge** (zero pickers, auto-reconnects) or **Connect via USB-C Direct** (select the **second** Keybow 2040 port when prompted). |

## Step 6: Align Your Pad in One Click

Place the Keybow 2040 in whatever orientation feels best on your desk (USB cable on top, left, right, or bottom):
1. Click the **Connection** pill in the top bar to open the **Keybow 2040 Drawer**.
2. Click **"Press Top-Left Key to Auto-Align"**.
3. Press whichever physical corner key is currently at the **top-left** on your desk.
4. All 16 lights, games, and Magic Blocks instantly rotate to match!

## Troubleshooting & Recovery

### "Local Mac Bridge says no Keybow detected"
1. Verify you unplugged and replugged the Keybow once after installing `boot.py`.
2. Check which serial ports macOS sees: `ls /dev/cu.usbmodem*`.
   - With `boot.py` active, you should see **two** ports (e.g. `/dev/cu.usbmodem14201` for REPL and `/dev/cu.usbmodem14203` for Wonder Studio data).
   - You can explicitly pin a port if needed: `KEYBOW_SERIAL_PORT=/dev/cu.usbmodem14203 ./scripts/start-mac.command`.
3. Close any other program holding the serial port (such as Mu Editor, Thonny, `screen`, or `tio`).

### Safe Mode (Disable Data Port Without Losing `CIRCUITPY`)
Hold down **`SW0`** (the bottom-left key when the USB-C port is at the top) while plugging in the USB-C cable. `boot.py` will skip enabling `usb_cdc.data` and boot cleanly with only the REPL console and `CIRCUITPY` drive.

### Full `BOOTSEL` Recovery
If `CIRCUITPY` ever fails to mount:
1. Hold the tiny **BOOTSEL** button on the PCB, tap **RESET**, and release **BOOTSEL**.
2. Drag the Pimoroni Keybow 2040 CircuitPython `.uf2` from <https://circuitpython.org/board/pimoroni_keybow2040/> onto the `RPI-RP2` drive.
3. Restore your files from `backups/circuitpy-backup-<timestamp>/` or re-run `./scripts/install-firmware.sh`.
