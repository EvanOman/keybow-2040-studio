import { clampByte, hslToRgb, type LEDFrame, makeBlankFrame, type RGB } from '../shared/types';

export type StudioAnimationId =
  | 'paint'
  | 'rainbow'
  | 'ripple'
  | 'fireflies'
  | 'breathe'
  | 'chase'
  | 'disco'
  | 'piano';

export type StampId = 'heart' | 'star' | 'rocket' | 'smiley' | 'crown' | 'rainbow';

export interface StudioRipple {
  id: number;
  originIndex: number;
  startTimeMs: number;
  color: RGB;
}

export interface PianoGlow {
  startTimeMs: number;
  color: RGB;
}

export interface StudioAnimationState {
  mode: StudioAnimationId;
  paintedFrame: LEDFrame;
  activeColor: RGB;
  /** Speed multiplier (0.25 .. 2.5, default 1.0) */
  speed: number;
  pressedKeys?: ReadonlySet<number>;
  pianoGlows?: ReadonlyMap<number, PianoGlow>;
}

export interface StudioSwatch {
  id: string;
  name: string;
  rgb: RGB;
  isEraser?: boolean;
}

export const STUDIO_SWATCHES: readonly StudioSwatch[] = [
  { id: 'pink', name: 'Bubblegum', rgb: [255, 72, 168] },
  { id: 'red', name: 'Cherry', rgb: [255, 58, 72] },
  { id: 'orange', name: 'Tangerine', rgb: [255, 146, 36] },
  { id: 'yellow', name: 'Sunshine', rgb: [255, 214, 52] },
  { id: 'green', name: 'Slime', rgb: [56, 232, 114] },
  { id: 'cyan', name: 'Aqua', rgb: [40, 228, 206] },
  { id: 'blue', name: 'Sky', rgb: [64, 152, 255] },
  { id: 'purple', name: 'Cosmic', rgb: [164, 96, 255] },
  { id: 'white', name: 'Starlight', rgb: [255, 250, 245] },
  { id: 'off', name: 'Eraser', rgb: [0, 0, 0], isEraser: true },
] as const;

export interface StudioAnimationMeta {
  id: StudioAnimationId;
  label: string;
  icon: string;
  accent: string;
}

export const STUDIO_ANIMATIONS: readonly StudioAnimationMeta[] = [
  { id: 'paint', label: 'Paint', icon: '🎨', accent: '#ff5ca8' },
  { id: 'ripple', label: 'Ripple', icon: '💧', accent: '#38e2c4' },
  { id: 'piano', label: 'Piano', icon: '🎹', accent: '#ffd24c' },
  { id: 'rainbow', label: 'Rainbow', icon: '🌈', accent: '#ff8a4c' },
  { id: 'fireflies', label: 'Fireflies', icon: '✨', accent: '#a8ff60' },
  { id: 'breathe', label: 'Breathe', icon: '🫧', accent: '#9d7bff' },
  { id: 'chase', label: 'Chase', icon: '☄️', accent: '#56c2ff' },
  { id: 'disco', label: 'Disco', icon: '🪩', accent: '#ff4fd8' },
] as const;

const OFF: RGB = [0, 0, 0];
const R: RGB = [255, 48, 86];
const P: RGB = [255, 92, 178];
const O: RGB = [255, 146, 36];
const Y: RGB = [255, 218, 52];
const G: RGB = [56, 232, 114];
const C: RGB = [44, 228, 212];
const B: RGB = [66, 148, 255];
const V: RGB = [166, 94, 255];
const W: RGB = [255, 250, 240];
const GOLD: RGB = [255, 196, 36];

export interface PixelStamp {
  id: StampId;
  label: string;
  icon: string;
  frame: LEDFrame;
}

export const PIXEL_STAMPS: Record<StampId, PixelStamp> = {
  heart: {
    id: 'heart',
    label: 'Heart',
    icon: '❤️',
    frame: [
      R, OFF, OFF, R,
      R, R, R, R,
      P, R, R, P,
      OFF, R, R, OFF,
    ],
  },
  star: {
    id: 'star',
    label: 'Star',
    icon: '⭐',
    frame: [
      OFF, Y, Y, OFF,
      Y, W, W, Y,
      OFF, Y, Y, OFF,
      O, OFF, OFF, O,
    ],
  },
  rocket: {
    id: 'rocket',
    label: 'Rocket',
    icon: '🚀',
    frame: [
      OFF, W, W, OFF,
      OFF, C, C, OFF,
      R, W, W, R,
      O, Y, Y, O,
    ],
  },
  smiley: {
    id: 'smiley',
    label: 'Smiley',
    icon: '😊',
    frame: [
      C, OFF, OFF, C,
      P, OFF, OFF, P,
      Y, OFF, OFF, Y,
      OFF, Y, Y, OFF,
    ],
  },
  crown: {
    id: 'crown',
    label: 'Crown',
    icon: '👑',
    frame: [
      GOLD, OFF, OFF, GOLD,
      GOLD, Y, Y, GOLD,
      GOLD, R, C, GOLD,
      GOLD, GOLD, GOLD, GOLD,
    ],
  },
  rainbow: {
    id: 'rainbow',
    label: 'Rainbow',
    icon: '🌈',
    frame: [
      R, O, Y, G,
      O, Y, G, C,
      Y, G, C, B,
      G, C, B, V,
    ],
  },
};

const SPIRAL_PATH: readonly number[] = [
  0, 1, 2, 3,
  7, 11, 15, 14,
  13, 12, 8, 4,
  5, 6, 10, 9,
];

const DISCO_PALETTE: readonly RGB[] = [
  [255, 56, 158],
  [44, 232, 206],
  [255, 214, 48],
  [162, 86, 255],
  [58, 238, 120],
  [255, 118, 46],
];

/** Pentatonic-inspired per-key base colors for Glow Piano mode */
export function getPianoKeyColor(uiIndex: number): RGB {
  const row = Math.floor(uiIndex / 4);
  const col = uiIndex % 4;
  const hue = (row * 72 + col * 18 + 330) % 360;
  return hslToRgb(hue, 0.92, 0.56);
}

function addRgb(a: RGB, b: RGB, weight = 1): RGB {
  return [
    clampByte(a[0] + b[0] * weight),
    clampByte(a[1] + b[1] * weight),
    clampByte(a[2] + b[2] * weight),
  ] as const;
}

function scaleRgb(c: RGB, factor: number): RGB {
  const f = Math.max(0, factor);
  return [clampByte(c[0] * f), clampByte(c[1] * f), clampByte(c[2] * f)] as const;
}

function blendRgb(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return [
    clampByte(a[0] + (b[0] - a[0]) * k),
    clampByte(a[1] + (b[1] - a[1]) * k),
    clampByte(a[2] + (b[2] - a[2]) * k),
  ] as const;
}

function applyRippleOverlay(
  frame: LEDFrame,
  timeMs: number,
  speed: number,
  ripples: readonly StudioRipple[],
): void {
  const maxLifetimeMs = 1500 / Math.max(0.35, speed);
  const waveSpeedKeysPerSec = 5.4 * Math.max(0.35, speed);

  for (const ripple of ripples) {
    const ageMs = timeMs - ripple.startTimeMs;
    if (ageMs < 0 || ageMs > maxLifetimeMs) continue;

    const lifeRatio = 1 - ageMs / maxLifetimeMs;
    const radius = (ageMs / 1000) * waveSpeedKeysPerSec;
    const oRow = Math.floor(ripple.originIndex / 4);
    const oCol = ripple.originIndex % 4;

    for (let i = 0; i < 16; i++) {
      const r = Math.floor(i / 4);
      const c = i % 4;
      const dist = Math.hypot(r - oRow, c - oCol);
      const ringDelta = dist - radius;
      const bandWidth = 0.68;
      const ringStrength = Math.exp(-(ringDelta * ringDelta) / (2 * bandWidth * bandWidth));
      const intensity = ringStrength * lifeRatio * lifeRatio * 1.15;
      if (intensity > 0.02) {
        frame[i] = addRgb(frame[i] ?? OFF, ripple.color, intensity);
      }
    }
  }
}

/**
 * Pure deterministic animation renderer for all 8 Light Lab modes.
 */
export function renderStudioFrame(
  state: StudioAnimationState,
  timeMs: number,
  ripples: readonly StudioRipple[] = [],
): LEDFrame {
  const speed = Math.max(0.25, Math.min(2.5, Number.isFinite(state.speed) ? state.speed : 1));
  const t = Number.isFinite(timeMs) ? timeMs : 0;
  const pressed = state.pressedKeys;
  const frame = makeBlankFrame();

  switch (state.mode) {
    case 'paint': {
      for (let i = 0; i < 16; i++) {
        const base = state.paintedFrame[i] ?? OFF;
        if (pressed?.has(i)) {
          frame[i] = blendRgb(base, W, 0.28);
        } else {
          frame[i] = [clampByte(base[0]), clampByte(base[1]), clampByte(base[2])] as const;
        }
      }
      if (ripples.length > 0) {
        applyRippleOverlay(frame, t, speed, ripples);
      }
      return frame;
    }

    case 'rainbow': {
      for (let i = 0; i < 16; i++) {
        const r = Math.floor(i / 4);
        const c = i % 4;
        const hue = ((r + c) * 32 - t * 0.11 * speed) % 360;
        let color = hslToRgb(hue, 0.96, 0.54);
        if (pressed?.has(i)) {
          color = blendRgb(color, W, 0.55);
        }
        frame[i] = color;
      }
      if (ripples.length > 0) {
        applyRippleOverlay(frame, t, speed, ripples);
      }
      return frame;
    }

    case 'ripple': {
      // Gentle cosmic shimmer baseline so the board invites tapping
      for (let i = 0; i < 16; i++) {
        const r = Math.floor(i / 4);
        const c = i % 4;
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.0022 * speed + r * 0.7 + c * 0.5);
        frame[i] = [
          clampByte(16 + pulse * 18),
          clampByte(12 + pulse * 20),
          clampByte(38 + pulse * 36),
        ] as const;
      }
      applyRippleOverlay(frame, t, speed, ripples);
      if (pressed) {
        pressed.forEach((idx) => {
          if (idx >= 0 && idx < 16) {
            frame[idx] = blendRgb(frame[idx] ?? OFF, W, 0.55);
          }
        });
      }
      return frame;
    }

    case 'fireflies': {
      const fireflyHues = [54, 88, 166, 46, 140];
      for (let i = 0; i < 16; i++) {
        // Deterministic unique phase & cadence per key
        const phase = ((i * 2.399963) % (Math.PI * 2));
        const freq = 0.0014 + ((i * 7) % 5) * 0.00035;
        const wave = Math.sin(t * freq * speed + phase);
        const glow = Math.pow(Math.max(0, wave), 3.2);
        const hue = fireflyHues[i % fireflyHues.length] ?? 54;
        const base = hslToRgb(hue, 0.95, 0.52);
        const forestFloor: RGB = [6, 14, 18];
        frame[i] = addRgb(forestFloor, base, glow);
        if (pressed?.has(i)) {
          frame[i] = blendRgb(frame[i] ?? OFF, Y, 0.7);
        }
      }
      if (ripples.length > 0) {
        applyRippleOverlay(frame, t, speed, ripples);
      }
      return frame;
    }

    case 'breathe': {
      const hasPainted = state.paintedFrame.some((c) => c[0] + c[1] + c[2] > 10);
      const isActiveDark = state.activeColor[0] + state.activeColor[1] + state.activeColor[2] < 15;
      const fallbackColor: RGB = isActiveDark ? [157, 123, 255] : state.activeColor;

      for (let i = 0; i < 16; i++) {
        const r = Math.floor(i / 4);
        const c = i % 4;
        const distCenter = Math.hypot(r - 1.5, c - 1.5);
        const breath = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(t * 0.0026 * speed - distCenter * 0.45));
        const target = hasPainted ? (state.paintedFrame[i] ?? OFF) : fallbackColor;
        frame[i] = scaleRgb(target, breath);
        if (pressed?.has(i)) {
          frame[i] = blendRgb(frame[i] ?? OFF, W, 0.45);
        }
      }
      return frame;
    }

    case 'chase': {
      const headFloat = ((t * 0.0095 * speed) % 16 + 16) % 16;
      const isActiveDark = state.activeColor[0] + state.activeColor[1] + state.activeColor[2] < 15;
      const tailLen = 5.5;

      for (let step = 0; step < 16; step++) {
        const keyIdx = SPIRAL_PATH[step] ?? step;
        let distBehind = headFloat - step;
        if (distBehind < 0) distBehind += 16;

        if (distBehind <= tailLen) {
          const strength = Math.pow(1 - distBehind / tailLen, 1.7);
          const color = isActiveDark
            ? hslToRgb((step * 22 + t * 0.06) % 360, 0.96, 0.56)
            : blendRgb(state.activeColor, W, distBehind < 0.9 ? 0.45 : 0);
          frame[keyIdx] = scaleRgb(color, strength);
        } else {
          frame[keyIdx] = [10, 8, 24];
        }
      }
      if (pressed) {
        pressed.forEach((idx) => {
          if (idx >= 0 && idx < 16) {
            frame[idx] = blendRgb(frame[idx] ?? OFF, W, 0.65);
          }
        });
      }
      return frame;
    }

    case 'disco': {
      const beat = Math.floor((t * speed) / 260);
      for (let i = 0; i < 16; i++) {
        const r = Math.floor(i / 4);
        const c = i % 4;
        const checker = (r + c + beat) % 2 === 0;
        const hash = (i * 17 + beat * 13 + r * 5) % DISCO_PALETTE.length;
        const pal = DISCO_PALETTE[(hash + DISCO_PALETTE.length) % DISCO_PALETTE.length] ?? P;
        frame[i] = checker ? pal : scaleRgb(pal, 0.24);
        if (pressed?.has(i)) {
          frame[i] = W;
        }
      }
      return frame;
    }

    case 'piano': {
      const decayMs = 680;
      for (let i = 0; i < 16; i++) {
        const base = getPianoKeyColor(i);
        let intensity = 0.26;
        let hotWhite = 0;

        if (pressed?.has(i)) {
          intensity = 1;
          hotWhite = 0.42;
        } else {
          const glow = state.pianoGlows?.get(i);
          if (glow) {
            const age = t - glow.startTimeMs;
            if (age >= 0 && age < decayMs) {
              const decay = 1 - age / decayMs;
              intensity = Math.max(intensity, 0.26 + 0.74 * decay * decay);
              hotWhite = 0.35 * decay * decay;
            }
          }
        }
        frame[i] = blendRgb(scaleRgb(base, intensity), W, hotWhite);
      }
      return frame;
    }
  }
}
