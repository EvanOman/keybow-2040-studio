/**
 * Register-accurate IS31FL3731 I2C RGB LED matrix driver peripheral (0x74)
 * wired for the Pimoroni Keybow 2040 (PIM565) and rp2040js RPI2C controller.
 *
 * Register map verified against the Lumissil IS31FL3731 datasheet and
 * Adafruit_CircuitPython_IS31FL3731 (adafruit_is31fl3731/__init__.py & keybow2040.py).
 */

import { GPIOPinState, I2CMode } from 'rp2040js';

const RP2040_FUNCSEL_SIO = 5;

export const IS31FL3731_DEFAULT_ADDR = 0x74;
export const IS31_BANK_ADDRESS = 0xfd;
export const IS31_CONFIG_BANK = 0x0b;
export const IS31_NUM_FRAMES = 8;

// Picture frame registers (banks 0x00..0x07)
export const IS31_ENABLE_OFFSET = 0x00; // 18 bytes: 0x00..0x11 (144 LED enable bits)
export const IS31_BLINK_OFFSET = 0x12; // 18 bytes: 0x12..0x23 (144 LED blink bits)
export const IS31_PWM_OFFSET = 0x24; // 144 bytes: 0x24..0xB3 (144 LED 8-bit PWM values)
export const IS31_FRAME_REG_SIZE = 0xb4;

// Function / Config bank registers (bank 0x0B)
export const IS31_REG_MODE = 0x00;
export const IS31_REG_FRAME = 0x01;
export const IS31_REG_AUTOPLAY1 = 0x02;
export const IS31_REG_AUTOPLAY2 = 0x03;
export const IS31_REG_DISPLAY_OPTION = 0x05;
export const IS31_REG_AUDIO_SYNC = 0x06;
export const IS31_REG_FRAME_STATE = 0x07;
export const IS31_REG_BREATH1 = 0x08;
export const IS31_REG_BREATH2 = 0x09;
export const IS31_REG_SHUTDOWN = 0x0a;
export const IS31_REG_AGC = 0x0b;
export const IS31_REG_ADC = 0x0c;
export const IS31_CONFIG_REG_SIZE = 0x0d;

/**
 * Verified Pimoroni Keybow 2040 charlieplex LED address table from
 * adafruit_is31fl3731/keybow2040.py (Keybow2040.pixel_addr).
 *
 * Each entry is [redAddr, greenAddr, blueAddr] in 0..143.
 * Note: adafruit_is31fl3731.keybow2040.Keybow2040.pixelrgb(x, y, r, g, b)
 * computes lookupIdx = 4 * (3 - x) + y, and PMK/Keybow firmware calls
 * pixelrgb(hwIndex % 4, Math.floor(hwIndex / 4), r, g, b).
 */
export const KEYBOW2040_PIXEL_LOOKUP = Object.freeze([
  Object.freeze([120, 88, 104]), // idx 0
  Object.freeze([136, 40, 72]), // idx 1
  Object.freeze([112, 80, 96]), // idx 2
  Object.freeze([128, 32, 64]), // idx 3
  Object.freeze([121, 89, 105]), // idx 4
  Object.freeze([137, 41, 73]), // idx 5
  Object.freeze([113, 81, 97]), // idx 6
  Object.freeze([129, 33, 65]), // idx 7
  Object.freeze([122, 90, 106]), // idx 8
  Object.freeze([138, 25, 74]), // idx 9
  Object.freeze([114, 82, 98]), // idx 10
  Object.freeze([130, 17, 66]), // idx 11
  Object.freeze([123, 91, 107]), // idx 12
  Object.freeze([139, 26, 75]), // idx 13
  Object.freeze([115, 83, 99]), // idx 14
  Object.freeze([131, 18, 67]), // idx 15
]);

/**
 * Convert Keybow 2040 raw hardware key index (0..15 for SW0..SW15)
 * to its IS31FL3731 [redAddr, greenAddr, blueAddr] charlieplex LED indices.
 *
 * Matches: display.pixelrgb(hwIndex % 4, hwIndex // 4, r, g, b)
 * where pixelrgb maps (x, y) -> lookupIdx = 4 * (3 - x) + y.
 */
export function hwIndexToCharlieplexRGB(hwIndex) {
  if (hwIndex < 0 || hwIndex > 15) {
    throw new RangeError(`Keybow hwIndex out of range: ${hwIndex}`);
  }
  const x = hwIndex % 4;
  const y = Math.floor(hwIndex / 4);
  const lookupIdx = 4 * (3 - x) + y;
  return KEYBOW2040_PIXEL_LOOKUP[lookupIdx];
}

export class IS31FL3731Peripheral {
  constructor(address = IS31FL3731_DEFAULT_ADDR) {
    this.address = address & 0x7f;
    this.frames = Array.from({ length: IS31_NUM_FRAMES }, () => new Uint8Array(IS31_FRAME_REG_SIZE));
    this.configRegs = new Uint8Array(IS31_CONFIG_REG_SIZE);
    this.activeBank = 0x00;

    // Active I2C bus transaction state
    this._selected = false;
    this._regPtr = 0x00;
    this._expectRegAddr = true;
    this._currentTx = null;

    // Telemetry
    this.transactions = [];
    this.bitbangProbes = [];
    this.writeByteCount = 0;
    this.readByteCount = 0;
    this.nackAddresses = [];
  }

  reset() {
    for (const frame of this.frames) {
      frame.fill(0);
    }
    this.configRegs.fill(0);
    this.activeBank = 0x00;
    this._selected = false;
    this._regPtr = 0x00;
    this._expectRegAddr = true;
    this._currentTx = null;
    this.transactions = [];
    this.bitbangProbes = [];
    this.writeByteCount = 0;
    this.readByteCount = 0;
    this.nackAddresses = [];
  }

  /**
   * Direct register-level write helper (matches I2C write frame: [regAddr, ...data]).
   */
  writeBytes(bytes) {
    if (!bytes || bytes.length === 0) return;
    let reg = bytes[0] & 0xff;
    this._regPtr = reg;
    for (let i = 1; i < bytes.length; i++) {
      this._writeRegister(reg, bytes[i] & 0xff);
      reg = (reg + 1) & 0xff;
      this._regPtr = reg;
    }
  }

  /**
   * Direct register-level read helper (reads `length` bytes starting at `regAddr`).
   */
  readBytes(regAddr, length = 1) {
    const out = new Uint8Array(length);
    let reg = regAddr & 0xff;
    this._regPtr = reg;
    for (let i = 0; i < length; i++) {
      out[i] = this._readRegister(reg);
      reg = (reg + 1) & 0xff;
      this._regPtr = reg;
    }
    return out;
  }

  _writeRegister(reg, value) {
    this.writeByteCount++;
    if (reg === IS31_BANK_ADDRESS) {
      this.activeBank = value & 0xff;
      return;
    }
    if (this.activeBank === IS31_CONFIG_BANK) {
      if (reg < IS31_CONFIG_REG_SIZE) {
        this.configRegs[reg] = value & 0xff;
      }
      return;
    }
    if (this.activeBank >= 0 && this.activeBank < IS31_NUM_FRAMES) {
      if (reg < IS31_FRAME_REG_SIZE) {
        this.frames[this.activeBank][reg] = value & 0xff;
      }
    }
  }

  _readRegister(reg) {
    this.readByteCount++;
    if (reg === IS31_BANK_ADDRESS) {
      return this.activeBank & 0xff;
    }
    if (this.activeBank === IS31_CONFIG_BANK) {
      return reg < IS31_CONFIG_REG_SIZE ? this.configRegs[reg] : 0;
    }
    if (this.activeBank >= 0 && this.activeBank < IS31_NUM_FRAMES) {
      return reg < IS31_FRAME_REG_SIZE ? this.frames[this.activeBank][reg] : 0;
    }
    return 0;
  }

  /**
   * Wire this IS31FL3731 chip onto an rp2040js RPI2C controller (e.g. rp2040.i2c[0]).
   */
  attachToI2C(i2cController) {
    i2cController.onStart = (repeatedStart) => {
      if (this._currentTx) {
        this.transactions.push(this._currentTx);
      }
      this._currentTx = {
        repeatedStart: Boolean(repeatedStart),
        address: null,
        mode: null,
        acked: false,
        bankBefore: this.activeBank,
        bytes: [],
      };
      this._selected = false;
      this._expectRegAddr = true;
      i2cController.completeStart();
    };

    i2cController.onConnect = (address, mode) => {
      const addr7 = address & 0x7f;
      const modeName = mode === I2CMode.Read ? 'read' : 'write';
      const ack = addr7 === this.address;
      this._selected = ack;
      this._expectRegAddr = mode !== I2CMode.Read;
      if (this._currentTx) {
        this._currentTx.address = addr7;
        this._currentTx.mode = modeName;
        this._currentTx.acked = ack;
      }
      if (!ack) {
        this.nackAddresses.push(addr7);
      }
      i2cController.completeConnect(ack);
    };

    i2cController.onWriteByte = (value) => {
      if (!this._selected) {
        i2cController.completeWrite(false);
        return;
      }
      const byteVal = value & 0xff;
      if (this._currentTx) {
        this._currentTx.bytes.push(byteVal);
      }
      if (this._expectRegAddr) {
        this._regPtr = byteVal;
        this._expectRegAddr = false;
      } else {
        this._writeRegister(this._regPtr, byteVal);
        this._regPtr = (this._regPtr + 1) & 0xff;
      }
      i2cController.completeWrite(true);
    };

    i2cController.onReadByte = () => {
      if (!this._selected) {
        i2cController.completeRead(0xff);
        return;
      }
      const val = this._readRegister(this._regPtr);
      this._regPtr = (this._regPtr + 1) & 0xff;
      if (this._currentTx) {
        this._currentTx.bytes.push(val);
      }
      i2cController.completeRead(val);
    };

    i2cController.onStop = () => {
      if (this._currentTx) {
        this._currentTx.bankAfter = this.activeBank;
        this.transactions.push(this._currentTx);
        this._currentTx = null;
      }
      this._selected = false;
      this._expectRegAddr = true;
      i2cController.completeStop();
    };
  }

  /**
   * Wire open-drain GPIO bit-bang I2C probe support onto RP2040 SDA/SCL pins (GP4/GP5).
   *
   * Why this is needed on real RP2040 CircuitPython:
   * The RP2040 Synopsys DW_apb_i2c hardware cannot perform 0-byte writes, so
   * CircuitPython's common_hal_busio_i2c_probe() (used by i2c.scan() and
   * adafruit_bus_device.I2CDevice) temporarily switches GP4/GP5 to SIO mode and
   * bit-bangs START + 7-bit addr + W + ACK + STOP.
   */
  attachToGpioBitbang(sdaPin, sclPin) {
    const isLineHigh = (pin) => pin.value !== GPIOPinState.Low;

    // External 4.7k pull-up resistors keep SDA/SCL HIGH when released (open-drain)
    sdaPin.setInputValue(true);
    sclPin.setInputValue(true);

    let inFrame = false;
    let bitIndex = 0;
    let shiftByte = 0;
    let acking = false;
    let lastSdaHigh = true;
    let lastSclHigh = true;

    const releaseSda = () => {
      acking = false;
      sdaPin.setInputValue(true);
    };

    const onPinEdge = () => {
      const sdaHigh = isLineHigh(sdaPin);
      const sclHigh = isLineHigh(sclPin);

      // Only participate in bit-banged transfers when pins are in SIO mode
      if (
        sdaPin.functionSelect !== RP2040_FUNCSEL_SIO ||
        sclPin.functionSelect !== RP2040_FUNCSEL_SIO
      ) {
        if (acking) releaseSda();
        inFrame = false;
        bitIndex = 0;
        lastSdaHigh = sdaHigh;
        lastSclHigh = sclHigh;
        return;
      }

      // Reflect host open-drain low on inputValue so bitbangio reads back its own line state
      if (!sdaHigh) {
        sdaPin.setInputValue(false);
      } else if (!acking) {
        sdaPin.setInputValue(true);
      }
      sclPin.setInputValue(sclHigh);

      // START: SDA falls while SCL is high
      if (sclHigh && lastSclHigh && lastSdaHigh && !sdaHigh) {
        inFrame = true;
        bitIndex = 0;
        shiftByte = 0;
        acking = false;
      }
      // STOP: SDA rises while SCL is high
      else if (sclHigh && lastSclHigh && !lastSdaHigh && sdaHigh) {
        inFrame = false;
        bitIndex = 0;
        if (acking) releaseSda();
      }
      // SCL rising edge while in frame: sample address+RW bits 0..7
      else if (inFrame && !lastSclHigh && sclHigh) {
        if (bitIndex < 8) {
          shiftByte = ((shiftByte << 1) | (sdaHigh ? 1 : 0)) & 0xff;
          bitIndex++;
        } else if (bitIndex === 8) {
          // 9th clock high: master samples our ACK/NACK bit
          bitIndex = 9;
        }
      }
      // SCL falling edge while in frame: drive ACK after 8th bit, release after 9th bit
      else if (inFrame && lastSclHigh && !sclHigh) {
        if (bitIndex === 8) {
          const addr7 = (shiftByte >> 1) & 0x7f;
          const isRead = (shiftByte & 1) !== 0;
          const matched = addr7 === this.address;
          this.bitbangProbes.push({ address: addr7, read: isRead, acked: matched });
          if (matched) {
            acking = true;
            sdaPin.setInputValue(false); // Drive ACK (SDA low)
          }
        } else if (bitIndex === 9) {
          releaseSda();
          bitIndex = 0;
        }
      }

      lastSdaHigh = sdaHigh;
      lastSclHigh = sclHigh;
    };

    sdaPin.addListener(onPinEdge);
    sclPin.addListener(onPinEdge);
  }

  get displayFrame() {
    return this.configRegs[IS31_REG_FRAME] & 0x07;
  }

  get mode() {
    return this.configRegs[IS31_REG_MODE];
  }

  get isShutdown() {
    // Bit 0 == 0 means Software Shutdown mode (all LEDs dark); Bit 0 == 1 means Normal operation
    return (this.configRegs[IS31_REG_SHUTDOWN] & 0x01) === 0;
  }

  isLedEnabled(ledAddr, frame = this.displayFrame) {
    const f = this.frames[frame & 0x07];
    const byteIdx = IS31_ENABLE_OFFSET + (ledAddr >> 3);
    const bitMask = 1 << (ledAddr & 0x07);
    return (f[byteIdx] & bitMask) !== 0;
  }

  isLedBlinking(ledAddr, frame = this.displayFrame) {
    const f = this.frames[frame & 0x07];
    const byteIdx = IS31_BLINK_OFFSET + (ledAddr >> 3);
    const bitMask = 1 << (ledAddr & 0x07);
    return (f[byteIdx] & bitMask) !== 0;
  }

  getLedPwm(ledAddr, frame = this.displayFrame) {
    const f = this.frames[frame & 0x07];
    return f[IS31_PWM_OFFSET + ledAddr];
  }

  /**
   * Decode all 16 Keybow 2040 RGB LEDs in raw HW index order (SW0..SW15).
   * Returns [0, 0, 0] for any LED whose enable bit is 0 OR when chip is in shutdown (0x0A bit 0 == 0).
   */
  decodeKeybowLedsHw(frame = null) {
    const targetFrame = frame === null ? this.displayFrame : frame & 0x07;
    const shutdown = this.isShutdown;
    const leds = [];

    for (let hwIdx = 0; hwIdx < 16; hwIdx++) {
      if (shutdown) {
        leds.push([0, 0, 0]);
        continue;
      }
      const [rAddr, gAddr, bAddr] = hwIndexToCharlieplexRGB(hwIdx);
      const r = this.isLedEnabled(rAddr, targetFrame) ? this.getLedPwm(rAddr, targetFrame) : 0;
      const g = this.isLedEnabled(gAddr, targetFrame) ? this.getLedPwm(gAddr, targetFrame) : 0;
      const b = this.isLedEnabled(bAddr, targetFrame) ? this.getLedPwm(bAddr, targetFrame) : 0;
      leds.push([r, g, b]);
    }

    return leds;
  }

  getRegisterSnapshot() {
    const frame = this.displayFrame;
    let enabledCount = 0;
    let nonZeroPwmCount = 0;
    for (let addr = 0; addr < 144; addr++) {
      if (this.isLedEnabled(addr, frame)) enabledCount++;
      if (this.getLedPwm(addr, frame) > 0) nonZeroPwmCount++;
    }
    return {
      address: `0x${this.address.toString(16)}`,
      activeBank: this.activeBank,
      displayFrame: frame,
      mode: this.mode,
      shutdown: this.isShutdown,
      shutdownReg: this.configRegs[IS31_REG_SHUTDOWN],
      enabledLedCount: enabledCount,
      nonZeroPwmCount,
      i2cTransactionCount: this.transactions.length,
      writeByteCount: this.writeByteCount,
      readByteCount: this.readByteCount,
    };
  }
}
