import { afterEach, describe, expect, it } from 'vitest';
import {
  clampByte,
  hexToRgb,
  hslToRgb,
  makeBlankFrame,
  rgbToCss,
  rgbToHex,
  safeLoadStorage,
  safeSaveStorage,
  STORAGE_SCHEMA_VERSION,
} from './types';
import { VirtualKeybowTransport } from './protocol';

function installMockStorage(initial: Record<string, string> = {}, throwOnAccess = false) {
  const store = new Map<string, string>(Object.entries(initial));
  const mockLocalStorage = {
    getItem(key: string): string | null {
      if (throwOnAccess) throw new Error('Storage denied');
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      if (throwOnAccess) throw new Error('QuotaExceededError');
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: mockLocalStorage },
    configurable: true,
    writable: true,
  });
  return store;
}

describe('safeLoadStorage / safeSaveStorage returning-browser resilience', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  it('round-trips versioned payloads cleanly', () => {
    installMockStorage();
    const saved = safeSaveStorage('test_prefs', { rotation: 90, brightness: 80 });
    expect(saved).toBe(true);

    const loaded = safeLoadStorage('test_prefs', { rotation: 0, brightness: 100 });
    expect(loaded).toEqual({ rotation: 90, brightness: 80 });
  });

  it('falls back safely on corrupt JSON, legacy schema versions, or failed validators', () => {
    const fallback = { count: 7 };
    installMockStorage({
      corrupt: '{not-valid-json',
      legacy: JSON.stringify({ schemaVersion: 0, updatedAt: 1, data: { count: 99 } }),
      future: JSON.stringify({ schemaVersion: STORAGE_SCHEMA_VERSION + 5, updatedAt: 1, data: { count: 99 } }),
      badShape: JSON.stringify({ schemaVersion: STORAGE_SCHEMA_VERSION, updatedAt: 1, data: { count: 'nope' } }),
    });

    const isCountObj = (v: unknown): v is { count: number } =>
      Boolean(v && typeof v === 'object' && typeof (v as { count?: unknown }).count === 'number');

    expect(safeLoadStorage('corrupt', fallback, isCountObj)).toEqual(fallback);
    expect(safeLoadStorage('legacy', fallback, isCountObj)).toEqual(fallback);
    expect(safeLoadStorage('future', fallback, isCountObj)).toEqual(fallback);
    expect(safeLoadStorage('badShape', fallback, isCountObj)).toEqual(fallback);
  });

  it('never throws when localStorage access throws (private browsing / quota)', () => {
    installMockStorage({}, true);
    expect(safeSaveStorage('denied_key', { ok: true })).toBe(false);
    expect(safeLoadStorage('denied_key', { ok: false })).toEqual({ ok: false });
  });
});

describe('Color helpers and VirtualKeybowTransport', () => {
  it('clamps bytes and converts RGB/HEX/HSL deterministically', () => {
    expect(clampByte(-12)).toBe(0);
    expect(clampByte(300)).toBe(255);
    expect(clampByte(Number.NaN)).toBe(0);
    expect(rgbToCss([10, 20, 30])).toBe('rgb(10, 20, 30)');
    expect(rgbToHex([255, 16, 0])).toBe('#ff1000');
    expect(hexToRgb('#ff1000')).toEqual([255, 16, 0]);
    expect(hexToRgb('invalid')).toEqual([255, 255, 255]);
    expect(hslToRgb(0, 1, 0.5)).toEqual([255, 0, 0]);
    expect(hslToRgb(120, 1, 0.5)).toEqual([0, 255, 0]);
    expect(hslToRgb(240, 1, 0.5)).toEqual([0, 0, 255]);
  });

  it('delivers injected key events and LED updates through VirtualKeybowTransport', async () => {
    const transport = new VirtualKeybowTransport();
    const events: Array<{ hw: number; pressed: boolean }> = [];
    const off = transport.onKey((hw, pressed) => events.push({ hw, pressed }));

    await transport.connect();
    expect(transport.getSnapshot().state).toBe('connected');
    expect(transport.getSnapshot().isSimulated).toBe(true);

    const frame = makeBlankFrame();
    frame[3] = [12, 34, 56];
    await transport.sendFrame(frame);
    await transport.sendLed(15, [200, 100, 50]);
    expect(transport.getHwLeds()[3]).toEqual([12, 34, 56]);
    expect(transport.getHwLeds()[15]).toEqual([200, 100, 50]);

    transport.injectKey(3, true);
    transport.injectKey(3, false);
    expect(events).toEqual([
      { hw: 3, pressed: true },
      { hw: 3, pressed: false },
    ]);

    off();
    await transport.disconnect();
    expect(transport.getSnapshot().state).toBe('disconnected');
  });
});
