export type RGB = readonly [number, number, number];

export type LEDFrame = RGB[]; // Always length 16 in UI row-major order (0=top-left .. 15=bottom-right)

export type RotationDegrees = 0 | 90 | 180 | 270;

export type StudioMode = 'home' | 'lights' | 'arcade' | 'blocks';

export type TransportKind = 'simulator' | 'webserial' | 'bridge-ws' | 'chaos-mock';

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type MascotMood =
  | 'happy'
  | 'excited'
  | 'cheering'
  | 'oops'
  | 'thinking'
  | 'dancing'
  | 'sleepy';

export interface KeyEvent {
  /** Logical UI index 0..15 (row-major: 0=top-left, 3=top-right, 12=bottom-left, 15=bottom-right) */
  uiIndex: number;
  /** Physical hardware SW index 0..15 */
  hwIndex: number;
  pressed: boolean;
  timestampMs: number;
  source: 'hardware' | 'pointer' | 'keyboard' | 'mock';
}

export interface DeviceInfo {
  board: string;
  keys: number;
  fw: string;
  caps: string[];
  transport: TransportKind;
  portLabel?: string;
}

export interface ConnectionSnapshot {
  state: ConnectionState;
  transport: TransportKind;
  device: DeviceInfo | null;
  lastError: string | null;
  rttMs: number | null;
  isSimulated: boolean;
}

export const STORAGE_SCHEMA_VERSION = 1;

export interface PersistedEnvelope<T> {
  schemaVersion: number;
  updatedAt: number;
  data: T;
}

export function safeLoadStorage<T>(
  key: string,
  fallback: T,
  validator?: (value: unknown) => value is T,
): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedEnvelope<unknown>>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== STORAGE_SCHEMA_VERSION ||
      !('data' in parsed)
    ) {
      return fallback;
    }
    if (validator && !validator(parsed.data)) {
      return fallback;
    }
    return parsed.data as T;
  } catch {
    return fallback;
  }
}

export function safeSaveStorage<T>(key: string, data: T): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const envelope: PersistedEnvelope<T> = {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      updatedAt: Date.now(),
      data,
    };
    window.localStorage.setItem(key, JSON.stringify(envelope));
    return true;
  } catch {
    return false;
  }
}

export function makeBlankFrame(): LEDFrame {
  return Array.from({ length: 16 }, () => [0, 0, 0] as const);
}

export function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToCss(rgb: RGB): string {
  return `rgb(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])})`;
}

export function rgbToHex(rgb: RGB): string {
  return (
    '#' +
    [rgb[0], rgb[1], rgb[2]]
      .map((v) => clampByte(v).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [255, 255, 255];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ] as const;
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    clampByte((r + m) * 255),
    clampByte((g + m) * 255),
    clampByte((b + m) * 255),
  ] as const;
}
