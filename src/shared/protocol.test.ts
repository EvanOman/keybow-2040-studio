import { describe, expect, it } from 'vitest';
import {
  decodeHwFrameHex,
  encodeHwFrameHex,
  hwIndexToUiIndex,
  KEYBOW_2040_USB,
  parseDeviceMessage,
  rotationForTopLeftHwKey,
  serializeHostMessage,
  uiFrameToHwFrame,
  uiIndexToHwIndex,
} from './protocol';
import { makeBlankFrame, type RotationDegrees } from './types';

describe('Keybow 2040 Protocol & Coordinate Mapping', () => {
  it('uses verified Pimoroni Keybow 2040 USB VID/PID', () => {
    expect(KEYBOW_2040_USB.VENDOR_ID).toBe(0x16d0);
    expect(KEYBOW_2040_USB.PRODUCT_ID).toBe(0x08c6);
  });

  it('maps physical SW0..SW15 <-> UI row-major 0..15 bijectively for all rotations', () => {
    const rotations: RotationDegrees[] = [0, 90, 180, 270];
    for (const rot of rotations) {
      const seen = new Set<number>();
      for (let hw = 0; hw < 16; hw++) {
        const ui = hwIndexToUiIndex(hw, rot);
        expect(ui).toBeGreaterThanOrEqual(0);
        expect(ui).toBeLessThanOrEqual(15);
        expect(uiIndexToHwIndex(ui, rot)).toBe(hw);
        seen.add(ui);
      }
      expect(seen.size).toBe(16);
    }
  });

  it('matches physical USB-C top layout at rotation 0 (SW3=top-left, SW0=bottom-left, SW15=top-right)', () => {
    expect(hwIndexToUiIndex(3, 0)).toBe(0);
    expect(hwIndexToUiIndex(15, 0)).toBe(3);
    expect(hwIndexToUiIndex(0, 0)).toBe(12);
    expect(hwIndexToUiIndex(12, 0)).toBe(15);
  });

  it('calibrates rotation from physical top-left corner key press', () => {
    expect(rotationForTopLeftHwKey(3)).toBe(0);
    expect(rotationForTopLeftHwKey(0)).toBe(90);
    expect(rotationForTopLeftHwKey(12)).toBe(180);
    expect(rotationForTopLeftHwKey(15)).toBe(270);
    expect(rotationForTopLeftHwKey(5)).toBeNull();
  });

  it('round-trips 16-key RGB frame hex encoding with brightness scaling', () => {
    const uiFrame = makeBlankFrame();
    uiFrame[0] = [255, 0, 128];
    uiFrame[15] = [10, 200, 40];
    const hwFrame = uiFrameToHwFrame(uiFrame, 0, 50);
    const hex = encodeHwFrameHex(hwFrame);
    expect(hex).toHaveLength(96);
    const decoded = decodeHwFrameHex(hex);
    expect(decoded).not.toBeNull();
    // UI 0 maps to HW 3; UI 15 maps to HW 12 at rotation 0
    expect(decoded![3]).toEqual([128, 0, 64]);
    expect(decoded![12]).toEqual([5, 100, 20]);
  });

  it('serializes host commands and parses device NDJSON replies safely', () => {
    const wire = serializeHostMessage({ t: 'ping', id: 7 });
    expect(wire).toBe('{"t":"ping","id":7}\n');

    expect(parseDeviceMessage('{"t":"key","k":4,"down":1,"ms":1234}\n')).toEqual({
      t: 'key',
      k: 4,
      down: 1,
      ms: 1234,
    });
    expect(parseDeviceMessage('not json')).toBeNull();
    expect(parseDeviceMessage('{"t":"key","k":99,"down":1}')).toBeNull();
  });
});
