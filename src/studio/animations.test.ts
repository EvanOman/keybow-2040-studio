import { describe, expect, it } from 'vitest';
import { makeBlankFrame, type RGB } from '../shared/types';
import {
  PIXEL_STAMPS,
  renderStudioFrame,
  STUDIO_ANIMATIONS,
  type StampId,
  type StudioAnimationId,
  type StudioAnimationState,
  type StudioRipple,
} from './animations';

function isValidRgbTuple(rgb: RGB): boolean {
  return (
    rgb.length === 3 &&
    rgb.every((ch) => Number.isInteger(ch) && ch >= 0 && ch <= 255)
  );
}

function rgbEnergy(rgb: RGB): number {
  return rgb[0] + rgb[1] + rgb[2];
}

describe('Light Lab Animations & Pixel Stamps', () => {
  const allModes: StudioAnimationId[] = [
    'paint',
    'rainbow',
    'ripple',
    'fireflies',
    'breathe',
    'chase',
    'disco',
    'piano',
  ];

  it('exposes metadata for all 8 studio animation modes', () => {
    const ids = STUDIO_ANIMATIONS.map((a) => a.id);
    for (const mode of allModes) {
      expect(ids).toContain(mode);
    }
    expect(STUDIO_ANIMATIONS).toHaveLength(8);
  });

  it('renders valid 16-LED clamped RGB frames deterministically for all 8 modes', () => {
    const painted = PIXEL_STAMPS.heart.frame;

    for (const mode of allModes) {
      const state: StudioAnimationState = {
        mode,
        paintedFrame: painted,
        activeColor: [56, 226, 196],
        speed: 1.0,
        pressedKeys: new Set([5]),
      };
      const frameA = renderStudioFrame(state, 1234);
      const frameB = renderStudioFrame(state, 1234);

      expect(frameA).toHaveLength(16);
      expect(frameA).toEqual(frameB);
      for (const rgb of frameA) {
        expect(isValidRgbTuple(rgb)).toBe(true);
      }
    }
  });

  it('advances time-based animations across timestamps', () => {
    const animatedModes: StudioAnimationId[] = [
      'rainbow',
      'fireflies',
      'breathe',
      'chase',
      'disco',
    ];
    for (const mode of animatedModes) {
      const state: StudioAnimationState = {
        mode,
        paintedFrame: makeBlankFrame(),
        activeColor: [255, 92, 168],
        speed: 1.2,
      };
      const f0 = renderStudioFrame(state, 0);
      const f1 = renderStudioFrame(state, 650);
      expect(f0).not.toEqual(f1);
    }
  });

  it('propagates concentric ripple waves outward from origin and decays over time', () => {
    const state: StudioAnimationState = {
      mode: 'ripple',
      paintedFrame: makeBlankFrame(),
      activeColor: [255, 60, 120],
      speed: 1.0,
    };

    const ripples: StudioRipple[] = [
      { id: 1, originIndex: 0, startTimeMs: 1000, color: [255, 0, 0] },
    ];

    // Right at t=1000 (radius ~ 0), origin key 0 should be much brighter than far corner key 15
    const atStart = renderStudioFrame(state, 1000, ripples);
    expect(atStart[0]![0]).toBeGreaterThan(200);
    expect(atStart[15]![0]).toBeLessThan(60);

    // Later at t=1450 (radius ~ 2.43 keys), mid/far keys light up while origin cools down
    const midWave = renderStudioFrame(state, 1450, ripples);
    expect(midWave[10]![0]).toBeGreaterThan(midWave[0]![0]);

    // Well after lifetime (t=3000), ripple has fully expired back to calm baseline
    const expired = renderStudioFrame(state, 3000, ripples);
    const baseline = renderStudioFrame(state, 3000, []);
    expect(expired).toEqual(baseline);
  });

  it('lights piano keys brightly on press and decays smoothly via pianoGlows', () => {
    const baseState: StudioAnimationState = {
      mode: 'piano',
      paintedFrame: makeBlankFrame(),
      activeColor: [56, 226, 196],
      speed: 1.0,
      pianoGlows: new Map([[3, { startTimeMs: 1000, color: [255, 200, 50] }]]),
    };

    const fresh = renderStudioFrame(baseState, 1050);
    const faded = renderStudioFrame(baseState, 1800);
    expect(rgbEnergy(fresh[3]!)).toBeGreaterThan(rgbEnergy(faded[3]!));
  });

  it('provides all 6 valid, non-blank 4x4 pixel stamps', () => {
    const requiredStamps: StampId[] = ['heart', 'star', 'rocket', 'smiley', 'crown', 'rainbow'];
    for (const id of requiredStamps) {
      const stamp = PIXEL_STAMPS[id];
      expect(stamp).toBeDefined();
      expect(stamp.frame).toHaveLength(16);
      const litCount = stamp.frame.filter((c) => rgbEnergy(c) > 0).length;
      expect(litCount).toBeGreaterThanOrEqual(6);
      for (const rgb of stamp.frame) {
        expect(isValidRgbTuple(rgb)).toBe(true);
      }
    }
  });
});
