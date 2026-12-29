/**
 * Genuine ARM Cortex-M0+ (ARMv6-M Thumb) bare-metal self-test firmware for the
 * Pimoroni Keybow 2040, executed directly on rp2040js's Cortex-M0+ CPU core.
 *
 * Unlike high-level API mocks, this builds real ARMv6-M Thumb machine code,
 * packages it as a valid RP2040 UF2 image (family 0xE48BFF56 @ 0x10000000),
 * loads it into RP2040 XIP flash, and runs real CPU instructions that:
 *   1. Unreset IO_BANK0, PADS_BANK0, I2C0, and UART0 via RESETS (0x4000C000)
 *   2. Initialize UART0 (0x40034000) and emit boot telemetry
 *   3. Configure GP4/GP5 as I2C0 and GP6..GP21 (SW15..SW0) as SIO pull-up inputs
 *   4. Read active-low switch states directly from SIO.GPIO_IN (0xD0000004)
 *   5. Store the 16-bit pressed key bitmask to SRAM (0x20000000) & log hex over UART0
 *   6. Initialize RP2040 I2C0 (0x40044000) targeting IS31FL3731 @ 0x74
 *   7. Write full IS31FL3731 init sequence (bank 0x0B -> mode -> frame 0 -> wake ->
 *      bank 0x00 -> enable 144 LEDs) and per-key RGB PWM values over real I2C0
 *   8. Halt cleanly via BKPT #0
 */

import { ConsoleLogger, LogLevel, RP2040 } from 'rp2040js';
import {
  IS31FL3731_DEFAULT_ADDR,
  IS31FL3731Peripheral,
  hwIndexToCharlieplexRGB,
} from './is31fl3731-i2c.mjs';
import {
  RP2040_FLASH_BASE,
  encodeUF2,
  installMinimalFlashBootStub,
  loadUF2IntoRP2040,
} from './uf2-loader.mjs';

// Keybow 2040 verified GPIO wiring (ports/raspberrypi/boards/pimoroni_keybow2040/pins.c)
export const KEYBOW_GPIO_SDA = 4;
export const KEYBOW_GPIO_SCL = 5;
export const KEYBOW_GPIO_USER_SW = 23;
export function hwIndexToGpio(hwIndex) {
  if (hwIndex < 0 || hwIndex > 15) {
    throw new RangeError(`Keybow hwIndex out of range: ${hwIndex}`);
  }
  return 21 - hwIndex; // SW0 = GP21 .. SW15 = GP6
}

/**
 * Expected deterministic RGB color written by the ARM self-test for a pressed key.
 * Each key k in 0..15 produces a unique non-zero RGB triple to verify both switch
 * decoding and charlieplex address mapping.
 */
export function expectedSelfTestKeyColor(hwIndex, pressed) {
  if (!pressed) return [0, 0, 0];
  const g = (hwIndex * 16) & 0xff;
  const b = (255 - g) & 0xff;
  return [0xff, g, b];
}

/**
 * Minimal, self-contained ARMv6-M Thumb-1/Thumb-2(BL) assembler.
 * Produces auditable machine code with disassembly annotations.
 */
class ThumbAssembler {
  constructor(baseAddr = RP2040_FLASH_BASE) {
    this.baseAddr = baseAddr >>> 0;
    this.bytes = [];
    this.labels = new Map();
    this.fixups = [];
    this.listing = [];
  }

  get pc() {
    return (this.baseAddr + this.bytes.length) >>> 0;
  }

  label(name) {
    this.labels.set(name, this.pc);
    this.listing.push({ addr: this.pc, asm: `${name}:` });
  }

  align4() {
    while (this.bytes.length % 4 !== 0) {
      this.bytes.push(0x00);
    }
  }

  emit16(hw, asm) {
    const addr = this.pc;
    this.bytes.push(hw & 0xff, (hw >>> 8) & 0xff);
    if (asm) {
      this.listing.push({ addr, hex: hw.toString(16).padStart(4, '0'), asm });
    }
  }

  emit32(word, asm) {
    const addr = this.pc;
    this.bytes.push(
      word & 0xff,
      (word >>> 8) & 0xff,
      (word >>> 16) & 0xff,
      (word >>> 24) & 0xff,
    );
    if (asm) {
      this.listing.push({ addr, hex: (word >>> 0).toString(16).padStart(8, '0'), asm });
    }
  }

  emitBytes(arr, comment = '') {
    const addr = this.pc;
    for (const b of arr) {
      this.bytes.push(b & 0xff);
    }
    if (comment) {
      this.listing.push({ addr, asm: `.byte [${arr.length}] ; ${comment}` });
    }
  }

  emitStringZ(str) {
    const data = Array.from(Buffer.from(`${str}\0`, 'ascii'));
    this.emitBytes(data, JSON.stringify(str));
  }

  // --- Thumb-1 instructions ---
  nop() {
    this.emit16(0x46c0, 'NOP');
  }
  movsImm(rd, imm8) {
    this.emit16(0x2000 | ((rd & 7) << 8) | (imm8 & 0xff), `MOVS R${rd}, #0x${(imm8 & 0xff).toString(16)}`);
  }
  addsImm8(rd, imm8) {
    this.emit16(0x3000 | ((rd & 7) << 8) | (imm8 & 0xff), `ADDS R${rd}, #${imm8 & 0xff}`);
  }
  subsImm8(rd, imm8) {
    this.emit16(0x3800 | ((rd & 7) << 8) | (imm8 & 0xff), `SUBS R${rd}, #${imm8 & 0xff}`);
  }
  cmpImm(rn, imm8) {
    this.emit16(0x2800 | ((rn & 7) << 8) | (imm8 & 0xff), `CMP R${rn}, #${imm8 & 0xff}`);
  }
  addsReg(rd, rn, rm) {
    this.emit16(0x1800 | ((rm & 7) << 6) | ((rn & 7) << 3) | (rd & 7), `ADDS R${rd}, R${rn}, R${rm}`);
  }
  subsReg(rd, rn, rm) {
    this.emit16(0x1a00 | ((rm & 7) << 6) | ((rn & 7) << 3) | (rd & 7), `SUBS R${rd}, R${rn}, R${rm}`);
  }
  lslsImm(rd, rm, imm5) {
    this.emit16(0x0000 | ((imm5 & 0x1f) << 6) | ((rm & 7) << 3) | (rd & 7), `LSLS R${rd}, R${rm}, #${imm5}`);
  }
  lsrsImm(rd, rm, imm5) {
    this.emit16(0x0800 | ((imm5 & 0x1f) << 6) | ((rm & 7) << 3) | (rd & 7), `LSRS R${rd}, R${rm}, #${imm5}`);
  }
  lslsReg(rdn, rm) {
    this.emit16(0x4080 | ((rm & 7) << 3) | (rdn & 7), `LSLS R${rdn}, R${rm}`);
  }
  lsrsReg(rdn, rm) {
    this.emit16(0x40c0 | ((rm & 7) << 3) | (rdn & 7), `LSRS R${rdn}, R${rm}`);
  }
  andsReg(rdn, rm) {
    this.emit16(0x4000 | ((rm & 7) << 3) | (rdn & 7), `ANDS R${rdn}, R${rm}`);
  }
  orrsReg(rdn, rm) {
    this.emit16(0x4300 | ((rm & 7) << 3) | (rdn & 7), `ORRS R${rdn}, R${rm}`);
  }
  tstReg(rn, rm) {
    this.emit16(0x4200 | ((rm & 7) << 3) | (rn & 7), `TST R${rn}, R${rm}`);
  }
  movReg(rd, rm) {
    const d = (rd >> 3) & 1;
    this.emit16(0x4600 | (d << 7) | ((rm & 0xf) << 3) | (rd & 7), `MOV R${rd}, R${rm}`);
  }
  ldrImm(rt, rn, byteOffset = 0) {
    if (byteOffset % 4 !== 0 || byteOffset > 124) {
      throw new Error(`Invalid LDR word offset: ${byteOffset}`);
    }
    this.emit16(0x6800 | (((byteOffset >> 2) & 0x1f) << 6) | ((rn & 7) << 3) | (rt & 7), `LDR R${rt}, [R${rn}, #0x${byteOffset.toString(16)}]`);
  }
  strImm(rt, rn, byteOffset = 0) {
    if (byteOffset % 4 !== 0 || byteOffset > 124) {
      throw new Error(`Invalid STR word offset: ${byteOffset}`);
    }
    this.emit16(0x6000 | (((byteOffset >> 2) & 0x1f) << 6) | ((rn & 7) << 3) | (rt & 7), `STR R${rt}, [R${rn}, #0x${byteOffset.toString(16)}]`);
  }
  strReg(rt, rn, rm) {
    this.emit16(0x5000 | ((rm & 7) << 6) | ((rn & 7) << 3) | (rt & 7), `STR R${rt}, [R${rn}, R${rm}]`);
  }
  ldrbImm(rt, rn, byteOffset = 0) {
    this.emit16(0x7800 | ((byteOffset & 0x1f) << 6) | ((rn & 7) << 3) | (rt & 7), `LDRB R${rt}, [R${rn}, #${byteOffset}]`);
  }
  ldrbReg(rt, rn, rm) {
    this.emit16(0x5c00 | ((rm & 7) << 6) | ((rn & 7) << 3) | (rt & 7), `LDRB R${rt}, [R${rn}, R${rm}]`);
  }
  ldrLit(rt, labelName) {
    const pos = this.bytes.length;
    const addr = this.pc;
    this.emit16(0x4800 | ((rt & 7) << 8), `LDR R${rt}, =${labelName}`);
    this.fixups.push({ type: 'ldr_lit', pos, addr, rt, labelName });
  }
  adr(rd, labelName) {
    const pos = this.bytes.length;
    const addr = this.pc;
    this.emit16(0xa000 | ((rd & 7) << 8), `ADR R${rd}, ${labelName}`);
    this.fixups.push({ type: 'adr', pos, addr, rd, labelName });
  }
  bCond(condName, labelName) {
    const condMap = {
      EQ: 0, NE: 1, CS: 2, CC: 3, MI: 4, PL: 5,
      VS: 6, VC: 7, HI: 8, LS: 9, GE: 10, LT: 11, GT: 12, LE: 13,
    };
    const cond = condMap[condName];
    if (cond === undefined) throw new Error(`Unknown condition ${condName}`);
    const pos = this.bytes.length;
    const addr = this.pc;
    this.emit16(0xd000 | (cond << 8), `B${condName} ${labelName}`);
    this.fixups.push({ type: 'b_cond', pos, addr, cond, labelName });
  }
  b(labelName) {
    const pos = this.bytes.length;
    const addr = this.pc;
    this.emit16(0xe000, `B ${labelName}`);
    this.fixups.push({ type: 'b', pos, addr, labelName });
  }
  bl(labelName) {
    const pos = this.bytes.length;
    const addr = this.pc;
    this.emit16(0xf000, `BL ${labelName} (hi)`);
    this.emit16(0xd000, `BL ${labelName} (lo)`);
    this.fixups.push({ type: 'bl', pos, addr, labelName });
  }
  push(regMask, includeLr = false) {
    this.emit16(0xb400 | (includeLr ? 0x100 : 0) | (regMask & 0xff), `PUSH {mask=0x${regMask.toString(16)}${includeLr ? ', LR' : ''}}`);
  }
  pop(regMask, includePc = false) {
    this.emit16(0xbc00 | (includePc ? 0x100 : 0) | (regMask & 0xff), `POP {mask=0x${regMask.toString(16)}${includePc ? ', PC' : ''}}`);
  }
  bx(rm) {
    this.emit16(0x4700 | ((rm & 0xf) << 3), `BX R${rm}`);
  }
  bkpt(imm8 = 0) {
    this.emit16(0xbe00 | (imm8 & 0xff), `BKPT #0x${imm8.toString(16)}`);
  }
  wordLabel(labelName, thumbBit = false) {
    const pos = this.bytes.length;
    this.emit32(0, `.word ${labelName}${thumbBit ? '|1' : ''}`);
    this.fixups.push({ type: 'word', pos, labelName, thumbBit });
  }

  finalize() {
    const out = new Uint8Array(this.bytes);
    const view = new DataView(out.buffer);

    for (const fx of this.fixups) {
      const target = this.labels.get(fx.labelName);
      if (target === undefined) {
        throw new Error(`Undefined label in Thumb assembly: ${fx.labelName}`);
      }
      if (fx.type === 'word') {
        view.setUint32(fx.pos, (target | (fx.thumbBit ? 1 : 0)) >>> 0, true);
      } else if (fx.type === 'ldr_lit' || fx.type === 'adr') {
        const pcAligned = (fx.addr + 4) & ~3;
        const delta = target - pcAligned;
        if (delta < 0 || delta % 4 !== 0 || delta > 1020) {
          throw new Error(`${fx.type} out of range for ${fx.labelName}: delta=${delta}`);
        }
        const base = fx.type === 'ldr_lit' ? (0x4800 | ((fx.rt & 7) << 8)) : (0xa000 | ((fx.rd & 7) << 8));
        view.setUint16(fx.pos, base | ((delta >> 2) & 0xff), true);
      } else if (fx.type === 'b_cond') {
        const delta = target - (fx.addr + 4);
        if (delta < -256 || delta > 254 || (delta & 1) !== 0) {
          throw new Error(`Bcond out of range for ${fx.labelName}: delta=${delta}`);
        }
        view.setUint16(fx.pos, 0xd000 | (fx.cond << 8) | ((delta >> 1) & 0xff), true);
      } else if (fx.type === 'b') {
        const delta = target - (fx.addr + 4);
        if (delta < -2048 || delta > 2046 || (delta & 1) !== 0) {
          throw new Error(`B out of range for ${fx.labelName}: delta=${delta}`);
        }
        view.setUint16(fx.pos, 0xe000 | ((delta >> 1) & 0x7ff), true);
      } else if (fx.type === 'bl') {
        const offset = target - (fx.addr + 4);
        const s = (offset >> 24) & 1;
        const i1 = (offset >> 23) & 1;
        const i2 = (offset >> 22) & 1;
        const j1 = (~(i1 ^ s)) & 1;
        const j2 = (~(i2 ^ s)) & 1;
        const imm10 = (offset >> 12) & 0x3ff;
        const imm11 = (offset >> 1) & 0x7ff;
        const hw1 = 0xf000 | (s << 10) | imm10;
        const hw2 = 0xd000 | (j1 << 13) | (j2 << 11) | imm11;
        view.setUint16(fx.pos, hw1, true);
        view.setUint16(fx.pos + 2, hw2, true);
      }
    }

    return {
      binary: out,
      labels: Object.fromEntries(this.labels.entries()),
      listing: this.listing,
    };
  }
}

/**
 * Assemble the genuine ARM Cortex-M0+ Keybow 2040 hardware self-test firmware.
 */
export function buildKeybowArmSelfTestImage() {
  const a = new ThumbAssembler(RP2040_FLASH_BASE);

  // ---- Vector Table at 0x10000000 ----
  a.emit32(0x20041000, '.word 0x20041000 ; Initial SP');
  a.wordLabel('reset_handler', true);
  a.wordLabel('fault_handler', true); // NMI
  a.wordLabel('fault_handler', true); // HardFault

  // ---- Reset Handler ----
  a.label('reset_handler');

  // 1. Unreset IO_BANK0 (bit 5), PADS_BANK0 (bit 8), I2C0 (bit 3), UART0 (bit 22)
  // Atomic CLEAR alias of RESETS.RESET is 0x4000F000
  a.ldrLit(0, 'const_resets_clr');
  a.ldrLit(1, 'const_resets_mask');
  a.strImm(1, 0, 0);

  // Wait for RESETS.RESET_DONE (0x4000C008) bits to become 1
  a.ldrLit(0, 'const_resets_base');
  a.label('wait_reset_done');
  a.ldrImm(2, 0, 0x08);
  a.andsReg(2, 1);
  a.cmpImm(2, 0); // note: mask > 255, so check (done & mask) == mask via SUBS
  a.movReg(3, 2);
  a.subsReg(3, 3, 1);
  a.bCond('NE', 'wait_reset_done');

  // 2. Configure UART0 (0x40034000) for 115200 8N1
  a.ldrLit(0, 'const_uart0_base');
  a.movsImm(1, 67);
  a.strImm(1, 0, 0x24); // UARTIBRD
  a.movsImm(1, 52);
  a.strImm(1, 0, 0x28); // UARTFBRD
  a.movsImm(1, 0x70);
  a.strImm(1, 0, 0x2c); // UARTLCR_H (8-bit, FEN)
  a.ldrLit(1, 'const_uart_cr');
  a.strImm(1, 0, 0x30); // UARTCR (UARTEN | TXE | RXE)

  // Print "KEYBOW-ARM-OK\n"
  a.adr(0, 'str_banner');
  a.bl('uart_puts');

  // 3. Configure GP4 (SDA) and GP5 (SCL) to FUNCSEL = 3 (I2C0) in IO_BANK0 (0x40014000)
  // GP4_CTRL = +0x24, GP5_CTRL = +0x2C
  a.ldrLit(0, 'const_io_bank0');
  a.movsImm(1, 3);
  a.strImm(1, 0, 0x24); // GP4 -> I2C0 SDA
  a.strImm(1, 0, 0x2c); // GP5 -> I2C0 SCL

  // 4. Configure GP6..GP21 (SW15..SW0) to FUNCSEL = 5 (SIO) and PADS_BANK0 = 0x4A (IE|PUE|SCHMITT)
  // Loop gpio = 6..21
  a.movsImm(2, 6); // R2 = gpio index
  a.label('gpio_cfg_loop');
  // IO_BANK0 CTRL offset = gpio*8 + 4
  a.lslsImm(3, 2, 3);
  a.addsImm8(3, 4);
  a.movsImm(1, 5); // FUNCSEL_SIO
  a.strReg(1, 0, 3); // *(IO_BANK0 + gpio*8 + 4) = 5

  // PADS_BANK0 offset = gpio*4 + 4
  a.ldrLit(4, 'const_pads_bank0');
  a.lslsImm(3, 2, 2);
  a.addsImm8(3, 4);
  a.movsImm(1, 0x4a); // IE(0x40) | PUE(0x08) | SCHMITT(0x02)
  a.strReg(1, 4, 3);

  a.addsImm8(2, 1);
  a.cmpImm(2, 22);
  a.bCond('LT', 'gpio_cfg_loop');

  // 5. Read SIO.GPIO_IN (0xD0000004) and build 16-bit pressed switch mask in R4
  // SWk is wired to GPIO (21 - k), active-low (0 = pressed, 1 = released).
  a.ldrLit(0, 'const_sio_base');
  a.ldrImm(5, 0, 0x04); // R5 = SIO.GPIO_IN
  a.movsImm(4, 0); // R4 = pressedMask (bit k = 1 if SWk pressed)
  a.movsImm(6, 0); // R6 = k (0..15)
  a.label('sw_scan_loop');
  a.movsImm(1, 21);
  a.subsReg(1, 1, 6); // R1 = 21 - k (GPIO pin number)
  a.movReg(2, 5);
  a.lsrsReg(2, 1); // R2 = GPIO_IN >> (21 - k)
  a.movsImm(3, 1);
  a.tstReg(2, 3); // Test pin bit: Z=1 means pin is LOW (key pressed!)
  a.bCond('NE', 'sw_not_pressed');
  a.movsImm(3, 1);
  a.lslsReg(3, 6); // R3 = 1 << k
  a.orrsReg(4, 3); // pressedMask |= (1 << k)
  a.label('sw_not_pressed');
  a.addsImm8(6, 1);
  a.cmpImm(6, 16);
  a.bCond('LT', 'sw_scan_loop');

  // Store pressedMask to SRAM 0x20000000 and raw GPIO_IN to 0x20000004
  a.ldrLit(0, 'const_sram_base');
  a.strImm(4, 0, 0x00);
  a.strImm(5, 0, 0x04);

  // Print "SW=" + 4 hex digits + "\n" over UART0
  a.adr(0, 'str_sw_prefix');
  a.bl('uart_puts');
  a.movReg(0, 4);
  a.bl('uart_put_hex16');
  a.movsImm(0, 0x0a); // '\n'
  a.bl('uart_putc');

  // 6. Initialize RP2040 I2C0 (0x40044000) targeting IS31FL3731 @ 0x74
  a.ldrLit(5, 'const_i2c0_base');
  a.movsImm(1, 0);
  a.strImm(1, 5, 0x6c); // IC_ENABLE = 0
  a.movsImm(1, 0x65);
  a.strImm(1, 5, 0x00); // IC_CON = MASTER | FAST | RESTART_EN | SLAVE_DISABLE
  a.movsImm(1, IS31FL3731_DEFAULT_ADDR);
  a.strImm(1, 5, 0x04); // IC_TAR = 0x74
  a.movsImm(1, 1);
  a.strImm(1, 5, 0x6c); // IC_ENABLE = 1

  // 7. Send IS31FL3731 initialization sequence over real I2C0!
  // Select Config Bank 0x0B: [0xFD, 0x0B]
  a.movsImm(0, 0xfd);
  a.movsImm(1, 0x0b);
  a.bl('i2c0_write_reg');
  // Picture Mode: [0x00, 0x00]
  a.movsImm(0, 0x00);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');
  // Display Frame 0: [0x01, 0x00]
  a.movsImm(0, 0x01);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');
  // Normal Operation (exit software shutdown): [0x0A, 0x01]
  a.movsImm(0, 0x0a);
  a.movsImm(1, 0x01);
  a.bl('i2c0_write_reg');
  // Select Picture Frame 0: [0xFD, 0x00]
  a.movsImm(0, 0xfd);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');

  // Enable all 144 LEDs in Frame 0: reg 0x00 followed by 18 bytes of 0xFF (last with STOP)
  a.movsImm(0, 0x00);
  a.strImm(0, 5, 0x10); // IC_DATA_CMD = 0x00 (start reg)
  a.movsImm(2, 17); // 17 non-stop 0xFF bytes
  a.movsImm(0, 0xff);
  a.label('is31_en_loop');
  a.strImm(0, 5, 0x10);
  a.subsImm8(2, 1);
  a.bCond('NE', 'is31_en_loop');
  // 18th byte: 0xFF | STOP (0x2FF)
  a.ldrLit(0, 'const_i2c_ff_stop');
  a.strImm(0, 5, 0x10);

  // 8. Drive RGB LEDs for all 16 keys (k = 0..15) using verified charlieplex lookup table!
  // R4 = pressedMask, R5 = I2C0_BASE, R6 = k, R7 = table pointer
  a.adr(7, 'tbl_charlieplex_rgb');
  a.movsImm(6, 0);
  a.label('led_key_loop');
  // Check if key k is pressed: (R4 >> R6) & 1
  a.movReg(0, 4);
  a.lsrsReg(0, 6);
  a.movsImm(1, 1);
  a.tstReg(0, 1);
  a.bCond('EQ', 'led_key_off');

  // Pressed key color: R = 0xFF, G = (k * 16), B = 255 - (k * 16)
  // Write Red channel
  a.ldrbImm(0, 7, 0);
  a.addsImm8(0, 0x24); // PWM_OFFSET + rAddr
  a.movsImm(1, 0xff);
  a.bl('i2c0_write_reg');

  // Write Green channel
  a.ldrbImm(0, 7, 1);
  a.addsImm8(0, 0x24);
  a.lslsImm(1, 6, 4); // G = k * 16
  a.bl('i2c0_write_reg');

  // Write Blue channel
  a.ldrbImm(0, 7, 2);
  a.addsImm8(0, 0x24);
  a.lslsImm(2, 6, 4); // k * 16
  a.movsImm(1, 0xff);
  a.subsReg(1, 1, 2); // B = 255 - k * 16
  a.bl('i2c0_write_reg');
  a.b('led_key_next');

  a.label('led_key_off');
  a.ldrbImm(0, 7, 0);
  a.addsImm8(0, 0x24);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');

  a.ldrbImm(0, 7, 1);
  a.addsImm8(0, 0x24);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');

  a.ldrbImm(0, 7, 2);
  a.addsImm8(0, 0x24);
  a.movsImm(1, 0x00);
  a.bl('i2c0_write_reg');

  a.label('led_key_next');
  a.addsImm8(7, 3); // advance to next key's [r, g, b] addresses
  a.addsImm8(6, 1);
  a.cmpImm(6, 16);
  a.bCond('LT', 'led_key_loop');

  // 9. Print "I2C-DONE\n" and halt cleanly via BKPT #0
  a.adr(0, 'str_done');
  a.bl('uart_puts');
  a.bkpt(0);
  a.b('halt_loop');
  a.label('halt_loop');
  a.b('halt_loop');

  // ---- Fault Handler (BKPT #0xFF) ----
  a.label('fault_handler');
  a.bkpt(0xff);
  a.b('fault_handler');

  // ---- Subroutine: i2c0_write_reg(R0=reg, R1=val) using R5=I2C0_BASE ----
  a.label('i2c0_write_reg');
  a.push(0x0c, false); // save R2, R3
  a.strImm(0, 5, 0x10); // IC_DATA_CMD = reg (no STOP)
  a.ldrLit(2, 'const_i2c_stop');
  a.orrsReg(1, 2); // val | STOP (0x200)
  a.strImm(1, 5, 0x10); // IC_DATA_CMD = val | STOP
  a.pop(0x0c, false);
  a.bx(14); // BX LR

  // ---- Subroutine: uart_putc(R0=byte) ----
  a.label('uart_putc');
  a.push(0x06, false); // save R1, R2
  a.ldrLit(1, 'const_uart0_base');
  a.strImm(0, 1, 0x00); // UARTDR = R0
  a.pop(0x06, false);
  a.bx(14);

  // ---- Subroutine: uart_puts(R0=cstr_ptr) ----
  a.label('uart_puts');
  a.push(0x16, true); // save R1, R2, R4, LR
  a.movReg(4, 0);
  a.label('uart_puts_loop');
  a.ldrbImm(0, 4, 0);
  a.cmpImm(0, 0);
  a.bCond('EQ', 'uart_puts_done');
  a.bl('uart_putc');
  a.addsImm8(4, 1);
  a.b('uart_puts_loop');
  a.label('uart_puts_done');
  a.pop(0x16, true);

  // ---- Subroutine: uart_put_hex16(R0=val16) ----
  a.label('uart_put_hex16');
  a.push(0x70, true); // save R4, R5, R6, LR
  a.movReg(4, 0);
  a.movsImm(5, 12); // shift = 12, 8, 4, 0
  a.adr(6, 'str_hex_digits');
  a.label('hex_loop');
  a.movReg(0, 4);
  a.lsrsReg(0, 5);
  a.movsImm(1, 0x0f);
  a.andsReg(0, 1);
  a.ldrbReg(0, 6, 0);
  a.bl('uart_putc');
  a.cmpImm(5, 0);
  a.bCond('EQ', 'hex_done');
  a.subsImm8(5, 4);
  a.b('hex_loop');
  a.label('hex_done');
  a.pop(0x70, true);

  // ---- Literal Pool & Read-Only Data ----
  a.align4();
  a.label('const_resets_base');
  a.emit32(0x4000c000, '.word 0x4000C000 ; RESETS_BASE');
  a.label('const_resets_clr');
  a.emit32(0x4000f000, '.word 0x4000F000 ; RESETS_BASE + ATOMIC_CLR');
  a.label('const_resets_mask');
  // I2C0(bit3) | IO_BANK0(bit5) | PADS_BANK0(bit8) | UART0(bit22)
  a.emit32((1 << 3) | (1 << 5) | (1 << 8) | (1 << 22), '.word 0x00400128 ; I2C0|IO_BANK0|PADS_BANK0|UART0');
  a.label('const_uart0_base');
  a.emit32(0x40034000, '.word 0x40034000 ; UART0_BASE');
  a.label('const_uart_cr');
  a.emit32(0x00000301, '.word 0x00000301 ; UARTEN|TXE|RXE');
  a.label('const_io_bank0');
  a.emit32(0x40014000, '.word 0x40014000 ; IO_BANK0_BASE');
  a.label('const_pads_bank0');
  a.emit32(0x4001c000, '.word 0x4001C000 ; PADS_BANK0_BASE');
  a.label('const_sio_base');
  a.emit32(0xd0000000, '.word 0xD0000000 ; SIO_BASE');
  a.label('const_sram_base');
  a.emit32(0x20000000, '.word 0x20000000 ; SRAM_BASE');
  a.label('const_i2c0_base');
  a.emit32(0x40044000, '.word 0x40044000 ; I2C0_BASE');
  a.label('const_i2c_stop');
  a.emit32(0x00000200, '.word 0x00000200 ; IC_DATA_CMD STOP bit');
  a.label('const_i2c_ff_stop');
  a.emit32(0x000002ff, '.word 0x000002FF ; 0xFF | STOP');

  a.align4();
  a.label('str_banner');
  a.emitStringZ('KEYBOW-ARM-OK\n');
  a.align4();
  a.label('str_sw_prefix');
  a.emitStringZ('SW=');
  a.align4();
  a.label('str_done');
  a.emitStringZ('I2C-DONE\n');
  a.align4();
  a.label('str_hex_digits');
  a.emitStringZ('0123456789ABCDEF');

  a.align4();
  a.label('tbl_charlieplex_rgb');
  const tableBytes = [];
  for (let hwIdx = 0; hwIdx < 16; hwIdx++) {
    const [r, g, b] = hwIndexToCharlieplexRGB(hwIdx);
    tableBytes.push(r, g, b);
  }
  a.emitBytes(tableBytes, 'Keybow 2040 HW0..HW15 [rAddr, gAddr, bAddr]');

  return a.finalize();
}

/**
 * Execute the genuine ARM Cortex-M0+ Keybow 2040 self-test firmware on rp2040js.
 *
 * @param {object} options
 * @param {number[]} [options.pressedKeys=[0, 15]] - HW key indices (0..15) held down during scan
 * @param {number} [options.maxSteps=50000] - Safety instruction cap
 */
export function runKeybowArmSelfTest({ pressedKeys = [0, 15], maxSteps = 50000 } = {}) {
  const assembled = buildKeybowArmSelfTestImage();
  const uf2Bytes = encodeUF2(assembled.binary, RP2040_FLASH_BASE);

  const mcu = new RP2040();
  const warnings = [];
  const errors = [];
  mcu.logger = {
    debug() {},
    info() {},
    warn(cat, msg) {
      warnings.push(`[${cat}] ${msg}`);
    },
    error(cat, msg) {
      errors.push(`[${cat}] ${msg}`);
    },
  };

  // 1. Install minimal bootrom stub (calls reset() internally, so must precede UF2 load)
  installMinimalFlashBootStub(mcu, RP2040_FLASH_BASE);

  // 2. Load our assembled ARM Thumb binary through the real UF2 parser/loader
  const uf2Meta = loadUF2IntoRP2040(mcu, uf2Bytes);

  // 3. Wire IS31FL3731 (0x74) onto RP2040 I2C0
  const is31 = new IS31FL3731Peripheral(IS31FL3731_DEFAULT_ADDR);
  is31.attachToI2C(mcu.i2c[0]);

  // 4. Wire physical active-low switch states on GP21..GP6 (SW0..SW15) + USER_SW (GP23)
  const pressedSet = new Set(pressedKeys);
  for (let hwIdx = 0; hwIdx < 16; hwIdx++) {
    const gpioPin = hwIndexToGpio(hwIdx);
    const isPressed = pressedSet.has(hwIdx);
    // Active-low: pulled HIGH (true) when released, LOW (false) when pressed
    mcu.gpio[gpioPin].setInputValue(!isPressed);
  }
  mcu.gpio[KEYBOW_GPIO_USER_SW].setInputValue(true);

  // 5. Capture UART0 output
  const uartBytes = [];
  mcu.uart[0].onByte = (b) => uartBytes.push(b);

  // 6. Capture BKPT halt
  let halted = false;
  let breakCode = null;
  mcu.onBreak = (code) => {
    halted = true;
    breakCode = code;
  };

  // 7. Execute real ARM Cortex-M0+ instructions
  const cycleNanos = 1e9 / 125_000_000;
  let instructionsExecuted = 0;
  let totalCycles = 0;

  while (!halted && instructionsExecuted < maxSteps) {
    const cycles = mcu.core.executeInstruction();
    mcu.clock.tick(cycles * cycleNanos);
    instructionsExecuted++;
    totalCycles += cycles;
  }

  const uartOutput = Buffer.from(uartBytes).toString('utf8');
  const sramPressedMask = mcu.sramView.getUint32(0x00, true);
  const sramRawGpioIn = mcu.sramView.getUint32(0x04, true);
  const decodedLedsHw = is31.decodeKeybowLedsHw();
  const is31Snapshot = is31.getRegisterSnapshot();

  // Verify every pressed key has expected color and every released key is dark
  let expectedMask = 0;
  for (const k of pressedSet) {
    expectedMask |= 1 << k;
  }
  let allLedsMatch = !is31Snapshot.shutdown;
  for (let hwIdx = 0; hwIdx < 16; hwIdx++) {
    const [er, eg, eb] = expectedSelfTestKeyColor(hwIdx, pressedSet.has(hwIdx));
    const [ar, ag, ab] = decodedLedsHw[hwIdx];
    if (er !== ar || eg !== ag || eb !== ab) {
      allLedsMatch = false;
    }
  }

  const passed =
    halted &&
    breakCode === 0 &&
    instructionsExecuted > 0 &&
    sramPressedMask === expectedMask &&
    allLedsMatch &&
    uartOutput.includes('KEYBOW-ARM-OK') &&
    uartOutput.includes('I2C-DONE') &&
    warnings.length === 0 &&
    errors.length === 0;

  return {
    passed,
    executionLevel: 'arm-cortex-m0-plus-cpu',
    halted,
    breakCode,
    finalPc: `0x${(mcu.core.PC >>> 0).toString(16).padStart(8, '0')}`,
    instructionsExecuted,
    totalCycles,
    simulatedMicros: Number(mcu.clock.micros.toFixed(2)),
    imageBytes: assembled.binary.length,
    uf2Meta,
    pressedKeys: Array.from(pressedSet).sort((a, b) => a - b),
    expectedMask: `0x${expectedMask.toString(16).padStart(4, '0')}`,
    sramPressedMask: `0x${sramPressedMask.toString(16).padStart(4, '0')}`,
    sramRawGpioIn: `0x${sramRawGpioIn.toString(16).padStart(8, '0')}`,
    gpio4FuncSel: mcu.gpio[KEYBOW_GPIO_SDA].functionSelect,
    gpio5FuncSel: mcu.gpio[KEYBOW_GPIO_SCL].functionSelect,
    uartOutput,
    i2cTransactions: is31.transactions.length,
    is31Snapshot,
    decodedLedsHw,
    allLedsMatch,
    warnings,
    errors,
  };
}
