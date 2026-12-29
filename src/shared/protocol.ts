import {
  clampByte,
  type ConnectionSnapshot,
  type DeviceInfo,
  type LEDFrame,
  makeBlankFrame,
  type RGB,
  type RotationDegrees,
  type TransportKind,
} from './types';

/**
 * Verified from upstream Adafruit CircuitPython board definition:
 * ports/raspberrypi/boards/pimoroni_keybow2040/mpconfigboard.mk
 */
export const KEYBOW_2040_USB = {
  VENDOR_ID: 0x16d0,
  PRODUCT_ID: 0x08c6,
  MANUFACTURER: 'Pimoroni',
  PRODUCT: 'Keybow 2040',
  MODEL_SKU: 'PIM565',
  BAUD_RATE: 115200,
  PROTOCOL_VERSION: 1,
} as const;

/** Keyboard shortcut mapping for 4x4 UI grid (row-major 0..15) */
export const KEYBOARD_MAP: readonly string[] = [
  '1', '2', '3', '4',
  'q', 'w', 'e', 'r',
  'a', 's', 'd', 'f',
  'z', 'x', 'c', 'v',
] as const;

export const KEYBOARD_KEY_TO_UI: Readonly<Record<string, number>> = Object.fromEntries(
  KEYBOARD_MAP.map((k, idx) => [k, idx]),
);

/**
 * Map physical Keybow 2040 hardware index (SW0..SW15) to UI grid index (0..15 row-major).
 * Verified against pimoroni/pmk-circuitpython and adafruit_is31fl3731/keybow2040.py:
 * With USB-C at TOP (rotation=0):
 *   SW3  SW7  SW11 SW15  (row 0)
 *   SW2  SW6  SW10 SW14  (row 1)
 *   SW1  SW5  SW9  SW13  (row 2)
 *   SW0  SW4  SW8  SW12  (row 3)
 */
export function hwIndexToUiIndex(hwIndex: number, rotation: RotationDegrees = 0): number {
  if (hwIndex < 0 || hwIndex > 15) return 0;
  const col0 = Math.floor(hwIndex / 4);
  const row0 = 3 - (hwIndex % 4);
  const [row, col] = rotateCoord(row0, col0, rotation);
  return row * 4 + col;
}

export function uiIndexToHwIndex(uiIndex: number, rotation: RotationDegrees = 0): number {
  if (uiIndex < 0 || uiIndex > 15) return 0;
  const row = Math.floor(uiIndex / 4);
  const col = uiIndex % 4;
  const invRot = ((360 - rotation) % 360) as RotationDegrees;
  const [row0, col0] = rotateCoord(row, col, invRot);
  return col0 * 4 + (3 - row0);
}

function rotateCoord(row: number, col: number, rotation: RotationDegrees): [number, number] {
  switch (rotation) {
    case 0:
      return [row, col];
    case 90:
      return [col, 3 - row];
    case 180:
      return [3 - row, 3 - col];
    case 270:
      return [3 - col, row];
  }
}

/**
 * Auto-detect rotation when the user presses whichever physical corner is at TOP-LEFT on their desk.
 */
export function rotationForTopLeftHwKey(hwIndex: number): RotationDegrees | null {
  switch (hwIndex) {
    case 3:
      return 0; // USB-C at top
    case 0:
      return 90; // USB-C on right
    case 12:
      return 180; // USB-C at bottom
    case 15:
      return 270; // USB-C on left
    default:
      return null;
  }
}

export type HostMessage =
  | { t: 'hello'; v: number }
  | { t: 'ping'; id: number }
  | { t: 'led'; k: number; r: number; g: number; b: number }
  | { t: 'all'; r: number; g: number; b: number }
  | { t: 'frame'; hex: string }
  | { t: 'bright'; v: number }
  | { t: 'idle'; mode: 'rainbow' | 'sparkle' | 'breathe' | 'off' };

export type DeviceMessage =
  | {
      t: 'hello';
      v: number;
      board: string;
      keys: number;
      fw: string;
      caps: string[];
    }
  | { t: 'pong'; id: number; ms: number }
  | { t: 'key'; k: number; down: 0 | 1; ms: number }
  | { t: 'state'; mask: number }
  | { t: 'err'; msg: string };

/**
 * Encode 16 RGB values (in HW index order 0..15) into 96 uppercase hex chars.
 */
export function encodeHwFrameHex(hwFrame: LEDFrame): string {
  let out = '';
  for (let i = 0; i < 16; i++) {
    const rgb = hwFrame[i] ?? ([0, 0, 0] as const);
    out +=
      clampByte(rgb[0]).toString(16).padStart(2, '0') +
      clampByte(rgb[1]).toString(16).padStart(2, '0') +
      clampByte(rgb[2]).toString(16).padStart(2, '0');
  }
  return out.toUpperCase();
}

export function decodeHwFrameHex(hex: string): LEDFrame | null {
  const clean = hex.trim();
  if (!/^[0-9a-fA-F]{96}$/.test(clean)) return null;
  const frame: LEDFrame = [];
  for (let i = 0; i < 16; i++) {
    const base = i * 6;
    frame.push([
      parseInt(clean.slice(base, base + 2), 16),
      parseInt(clean.slice(base + 2, base + 4), 16),
      parseInt(clean.slice(base + 4, base + 6), 16),
    ] as const);
  }
  return frame;
}

/**
 * Convert UI row-major LEDFrame (0..15) into HW index ordered LEDFrame applying rotation and brightness (0..100).
 */
export function uiFrameToHwFrame(
  uiFrame: LEDFrame,
  rotation: RotationDegrees = 0,
  brightnessPct = 100,
): LEDFrame {
  const scale = Math.max(0, Math.min(1, brightnessPct / 100));
  const hwFrame = makeBlankFrame();
  for (let ui = 0; ui < 16; ui++) {
    const hw = uiIndexToHwIndex(ui, rotation);
    const rgb = uiFrame[ui] ?? ([0, 0, 0] as const);
    hwFrame[hw] = [
      clampByte(rgb[0] * scale),
      clampByte(rgb[1] * scale),
      clampByte(rgb[2] * scale),
    ] as const;
  }
  return hwFrame;
}

export function serializeHostMessage(msg: HostMessage): string {
  return JSON.stringify(msg) + '\n';
}

export function parseDeviceMessage(line: string): DeviceMessage | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (!obj || typeof obj.t !== 'string') return null;
    switch (obj.t) {
      case 'hello':
        return {
          t: 'hello',
          v: typeof obj.v === 'number' ? obj.v : 1,
          board: typeof obj.board === 'string' ? obj.board : 'keybow2040',
          keys: typeof obj.keys === 'number' ? obj.keys : 16,
          fw: typeof obj.fw === 'string' ? obj.fw : '1.0.0',
          caps: Array.isArray(obj.caps)
            ? obj.caps.filter((c): c is string => typeof c === 'string')
            : ['rgb', 'batch'],
        };
      case 'pong':
        if (typeof obj.id !== 'number') return null;
        return {
          t: 'pong',
          id: obj.id,
          ms: typeof obj.ms === 'number' ? obj.ms : 0,
        };
      case 'key':
        if (typeof obj.k !== 'number' || obj.k < 0 || obj.k > 15) return null;
        return {
          t: 'key',
          k: Math.trunc(obj.k),
          down: obj.down ? 1 : 0,
          ms: typeof obj.ms === 'number' ? obj.ms : 0,
        };
      case 'state':
        if (typeof obj.mask !== 'number') return null;
        return { t: 'state', mask: obj.mask & 0xffff };
      case 'err':
        return { t: 'err', msg: typeof obj.msg === 'string' ? obj.msg : 'Device error' };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export interface KeybowTransport {
  readonly kind: TransportKind;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendFrame(hwFrame: LEDFrame): Promise<void>;
  sendLed(hwIndex: number, rgb: RGB): Promise<void>;
  sendBrightness(percent: number): Promise<void>;
  sendIdleMode(mode: 'rainbow' | 'sparkle' | 'breathe' | 'off'): Promise<void>;
  ping(): Promise<number | null>;
  onKey(cb: (hwIndex: number, pressed: boolean, deviceMs: number) => void): () => void;
  onStatus(cb: (snapshot: ConnectionSnapshot) => void): () => void;
  getSnapshot(): ConnectionSnapshot;
}

/**
 * Built-in virtual simulator transport (always available offline, zero hardware needed).
 */
export class VirtualKeybowTransport implements KeybowTransport {
  readonly kind: TransportKind = 'simulator';
  private keyListeners = new Set<(hw: number, pressed: boolean, ms: number) => void>();
  private statusListeners = new Set<(s: ConnectionSnapshot) => void>();
  private hwLeds: LEDFrame = makeBlankFrame();
  private snapshot: ConnectionSnapshot = {
    state: 'connected',
    transport: 'simulator',
    device: {
      board: 'keybow2040-sim',
      keys: 16,
      fw: 'sim-1.0.0',
      caps: ['rgb', 'batch', 'brightness', 'anim'],
      transport: 'simulator',
      portLabel: 'Interactive Simulator',
    },
    lastError: null,
    rttMs: 1,
    isSimulated: true,
  };

  async connect(): Promise<void> {
    this.snapshot = { ...this.snapshot, state: 'connected', lastError: null };
    this.emitStatus();
  }

  async disconnect(): Promise<void> {
    this.snapshot = { ...this.snapshot, state: 'disconnected' };
    this.emitStatus();
  }

  async sendFrame(hwFrame: LEDFrame): Promise<void> {
    this.hwLeds = hwFrame.slice(0, 16);
  }

  async sendLed(hwIndex: number, rgb: RGB): Promise<void> {
    if (hwIndex >= 0 && hwIndex < 16) {
      this.hwLeds[hwIndex] = rgb;
    }
  }

  async sendBrightness(_percent: number): Promise<void> {
    // Brightness is already reflected in UI/HW frame scaling
  }

  async sendIdleMode(_mode: 'rainbow' | 'sparkle' | 'breathe' | 'off'): Promise<void> {
    // No-op in simulator
  }

  async ping(): Promise<number | null> {
    return 1;
  }

  injectKey(hwIndex: number, pressed: boolean): void {
    const now = typeof performance !== 'undefined' ? Math.round(performance.now()) : Date.now();
    for (const cb of this.keyListeners) {
      cb(hwIndex, pressed, now);
    }
  }

  getHwLeds(): LEDFrame {
    return this.hwLeds;
  }

  onKey(cb: (hwIndex: number, pressed: boolean, deviceMs: number) => void): () => void {
    this.keyListeners.add(cb);
    return () => this.keyListeners.delete(cb);
  }

  onStatus(cb: (snapshot: ConnectionSnapshot) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  getSnapshot(): ConnectionSnapshot {
    return this.snapshot;
  }

  private emitStatus(): void {
    for (const cb of this.statusListeners) cb(this.snapshot);
  }
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export function createDeviceInfo(
  partial: Partial<DeviceInfo> & { transport: TransportKind },
): DeviceInfo {
  return {
    board: partial.board ?? 'keybow2040',
    keys: partial.keys ?? 16,
    fw: partial.fw ?? '1.0.0',
    caps: partial.caps ?? ['rgb', 'batch'],
    transport: partial.transport,
    portLabel: partial.portLabel,
  };
}
