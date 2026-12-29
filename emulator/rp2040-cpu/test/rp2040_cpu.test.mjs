/**
 * Automated verification suite (node:test) for the RP2040 CPU-level Keybow 2040
 * emulation harness (IS31FL3731 peripheral, UF2 loader, and genuine ARM Cortex-M0+
 * Thumb self-test firmware executing on rp2040js).
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IS31_BANK_ADDRESS,
  IS31_CONFIG_BANK,
  IS31_ENABLE_OFFSET,
  IS31_PWM_OFFSET,
  IS31_REG_FRAME,
  IS31_REG_SHUTDOWN,
  IS31FL3731_DEFAULT_ADDR,
  IS31FL3731Peripheral,
  hwIndexToCharlieplexRGB,
} from '../is31fl3731-i2c.mjs';
import {
  buildKeybowArmSelfTestImage,
  expectedSelfTestKeyColor,
  runKeybowArmSelfTest,
} from '../keybow-arm-selftest.mjs';
import {
  RP2040_FAMILY_ID,
  RP2040_FLASH_BASE,
  encodeUF2,
  parseUF2,
} from '../uf2-loader.mjs';

test('IS31FL3731 register fidelity: shutdown, enable gating, frame switching, charlieplex mapping', () => {
  const chip = new IS31FL3731Peripheral(IS31FL3731_DEFAULT_ADDR);

  // Power-on default: shutdown=true -> all LEDs must decode to [0, 0, 0]
  assert.equal(chip.isShutdown, true);
  assert.deepEqual(chip.decodeKeybowLedsHw()[0], [0, 0, 0]);

  // Select Frame 0, enable all 144 LEDs, write SW0 (hwIndex=0) RGB = (200, 100, 50)
  const [r0, g0, b0] = hwIndexToCharlieplexRGB(0);
  assert.deepEqual([r0, g0, b0], [123, 91, 107]); // verified adafruit_is31fl3731.keybow2040 mapping
  const [r15, g15, b15] = hwIndexToCharlieplexRGB(15);
  assert.deepEqual([r15, g15, b15], [128, 32, 64]);

  chip.writeBytes([IS31_BANK_ADDRESS, 0x00]);
  chip.writeBytes([IS31_ENABLE_OFFSET, ...new Array(18).fill(0xff)]);
  chip.writeBytes([IS31_PWM_OFFSET + r0, 200]);
  chip.writeBytes([IS31_PWM_OFFSET + g0, 100]);
  chip.writeBytes([IS31_PWM_OFFSET + b0, 50]);

  // Still in software shutdown (0x0A == 0) -> must still decode dark!
  assert.deepEqual(chip.decodeKeybowLedsHw()[0], [0, 0, 0]);

  // Exit shutdown via config bank 0x0B register 0x0A = 1
  chip.writeBytes([IS31_BANK_ADDRESS, IS31_CONFIG_BANK]);
  chip.writeBytes([IS31_REG_SHUTDOWN, 0x01]);
  assert.equal(chip.isShutdown, false);
  assert.deepEqual(chip.decodeKeybowLedsHw()[0], [200, 100, 50]);

  // Disable only the green channel enable bit for SW0 -> green must drop to 0 while R & B remain
  chip.writeBytes([IS31_BANK_ADDRESS, 0x00]);
  const gEnableByte = IS31_ENABLE_OFFSET + (g0 >> 3);
  const gEnableMask = 0xff & ~(1 << (g0 & 7));
  chip.writeBytes([gEnableByte, gEnableMask]);
  assert.deepEqual(chip.decodeKeybowLedsHw()[0], [200, 0, 50]);

  // Write different color into Frame 1 and switch display frame register (0x0B / 0x01)
  chip.writeBytes([IS31_BANK_ADDRESS, 0x01]);
  chip.writeBytes([IS31_ENABLE_OFFSET, ...new Array(18).fill(0xff)]);
  chip.writeBytes([IS31_PWM_OFFSET + r15, 11]);
  chip.writeBytes([IS31_PWM_OFFSET + g15, 22]);
  chip.writeBytes([IS31_PWM_OFFSET + b15, 33]);

  // Still displaying Frame 0
  assert.deepEqual(chip.decodeKeybowLedsHw()[15], [0, 0, 0]);

  // Switch active display frame to Frame 1
  chip.writeBytes([IS31_BANK_ADDRESS, IS31_CONFIG_BANK]);
  chip.writeBytes([IS31_REG_FRAME, 0x01]);
  assert.equal(chip.displayFrame, 1);
  assert.deepEqual(chip.decodeKeybowLedsHw()[15], [11, 22, 33]);
  assert.deepEqual(chip.decodeKeybowLedsHw()[0], [0, 0, 0]);
});

test('UF2 parser & encoder round-trip preserves RP2040 blocks and rejects invalid magic', () => {
  const payload = new Uint8Array(600);
  for (let i = 0; i < payload.length; i++) {
    payload[i] = (i * 37 + 13) & 0xff;
  }

  const encoded = encodeUF2(payload, RP2040_FLASH_BASE, RP2040_FAMILY_ID);
  assert.equal(encoded.byteLength, 3 * 512);

  const parsed = parseUF2(encoded);
  assert.equal(parsed.totalBlocks, 3);
  assert.equal(parsed.rp2040Blocks, 3);
  assert.equal(parsed.totalPayloadBytes, 600);
  assert.equal(parsed.minAddr, RP2040_FLASH_BASE);
  assert.equal(parsed.maxAddr, RP2040_FLASH_BASE + 600);
  assert.deepEqual(parsed.familyIds, ['0xe48bff56']);

  // Reconstruct payload from parsed blocks and verify exact byte equality
  const reconstructed = new Uint8Array(600);
  for (const blk of parsed.blocks) {
    reconstructed.set(blk.payload, blk.targetAddr - RP2040_FLASH_BASE);
  }
  assert.deepEqual(reconstructed, payload);

  // Corrupt magic end -> must throw
  const bad = encoded.slice();
  bad[508] = 0x00;
  assert.throws(() => parseUF2(bad), /Invalid UF2 magic/);
});

test('Genuine ARM Cortex-M0+ Thumb self-test executes on rp2040js, reads SW0+SW15, drives I2C0->IS31FL3731 and UART0', () => {
  const img = buildKeybowArmSelfTestImage();
  assert.ok(img.binary.length > 200, 'Assembled ARM Thumb binary should be non-trivial');

  const result = runKeybowArmSelfTest({ pressedKeys: [0, 15] });

  assert.equal(result.passed, true, `Self-test failed: ${JSON.stringify(result.warnings)} ${JSON.stringify(result.errors)}`);
  assert.equal(result.halted, true);
  assert.equal(result.breakCode, 0);
  assert.ok(result.instructionsExecuted > 500, `Expected >500 CPU instructions, got ${result.instructionsExecuted}`);
  assert.equal(result.sramPressedMask, '0x8001');
  assert.equal(result.gpio4FuncSel, 3); // I2C0 SDA
  assert.equal(result.gpio5FuncSel, 3); // I2C0 SCL
  assert.equal(result.uartOutput, 'KEYBOW-ARM-OK\nSW=8001\nI2C-DONE\n');
  assert.ok(result.i2cTransactions >= 50, `Expected >=50 I2C0 transactions, got ${result.i2cTransactions}`);
  assert.equal(result.is31Snapshot.shutdown, false);
  assert.equal(result.is31Snapshot.enabledLedCount, 144);
  assert.equal(result.allLedsMatch, true);

  // Spot-check exact RGB values decoded from IS31FL3731 PWM registers
  assert.deepEqual(result.decodedLedsHw[0], expectedSelfTestKeyColor(0, true));
  assert.deepEqual(result.decodedLedsHw[15], expectedSelfTestKeyColor(15, true));
  assert.deepEqual(result.decodedLedsHw[7], [0, 0, 0]);
});

test('ARM Cortex-M0+ Thumb self-test reflects changing GPIO switch inputs across runs', () => {
  const resNone = runKeybowArmSelfTest({ pressedKeys: [] });
  assert.equal(resNone.passed, true);
  assert.equal(resNone.sramPressedMask, '0x0000');
  assert.equal(resNone.uartOutput, 'KEYBOW-ARM-OK\nSW=0000\nI2C-DONE\n');
  assert.deepEqual(resNone.decodedLedsHw[0], [0, 0, 0]);

  const resMid = runKeybowArmSelfTest({ pressedKeys: [3, 8, 12] });
  assert.equal(resMid.passed, true);
  assert.equal(resMid.sramPressedMask, '0x1108');
  assert.equal(resMid.uartOutput, 'KEYBOW-ARM-OK\nSW=1108\nI2C-DONE\n');
  assert.deepEqual(resMid.decodedLedsHw[3], expectedSelfTestKeyColor(3, true));
  assert.deepEqual(resMid.decodedLedsHw[8], expectedSelfTestKeyColor(8, true));
  assert.deepEqual(resMid.decodedLedsHw[12], expectedSelfTestKeyColor(12, true));
  assert.deepEqual(resMid.decodedLedsHw[0], [0, 0, 0]);
});
