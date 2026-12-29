import {
  createDeviceInfo,
  decodeHwFrameHex,
  encodeHwFrameHex,
  type HostMessage,
  type KeybowTransport,
  parseDeviceMessage,
  serializeHostMessage,
} from '../shared/protocol';
import {
  clampByte,
  type ConnectionSnapshot,
  type LEDFrame,
  makeBlankFrame,
  type RGB,
  type TransportKind,
} from '../shared/types';

export interface KeySequenceStep {
  hwIndex: number;
  /** How long the simulated key stays pressed (ms). */
  durationMs: number;
  /** Optional delay after release before next step (ms). */
  delayAfterMs?: number;
}

export interface ChaosMockTransportOptions {
  /** Simulated wire round-trip latency in ms (default: 4). */
  latencyMs?: number;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? Math.round(performance.now()) : Date.now();
}

/**
 * Fault-injecting mock Keybow 2040 transport for QA, unplug/replug recovery testing,
 * malformed-frame resilience verification, and automated key-sequence playback.
 * Always marked `isSimulated: true`.
 */
export class ChaosMockTransport implements KeybowTransport {
  readonly kind: TransportKind = 'chaos-mock';

  private latencyMs: number;
  private hwLeds: LEDFrame = makeBlankFrame();
  private brightnessPct = 100;
  private idleMode: 'rainbow' | 'sparkle' | 'breathe' | 'off' = 'rainbow';
  private malformedCount = 0;
  private droppedWrites = 0;
  private sequenceToken = 0;

  private keyListeners = new Set<(hw: number, pressed: boolean, ms: number) => void>();
  private statusListeners = new Set<(s: ConnectionSnapshot) => void>();

  private snapshot: ConnectionSnapshot = {
    state: 'disconnected',
    transport: 'chaos-mock',
    device: null,
    lastError: null,
    rttMs: null,
    isSimulated: true,
  };

  constructor(options: ChaosMockTransportOptions = {}) {
    this.latencyMs = Math.max(0, options.latencyMs ?? 4);
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, Math.round(ms));
  }

  getLatencyMs(): number {
    return this.latencyMs;
  }

  getHwLeds(): LEDFrame {
    return this.hwLeds.map((rgb) => [rgb[0], rgb[1], rgb[2]] as const);
  }

  getBrightnessPct(): number {
    return this.brightnessPct;
  }

  getIdleMode(): 'rainbow' | 'sparkle' | 'breathe' | 'off' {
    return this.idleMode;
  }

  getMalformedCount(): number {
    return this.malformedCount;
  }

  getDroppedWriteCount(): number {
    return this.droppedWrites;
  }

  async connect(): Promise<void> {
    this.updateSnapshot({ state: 'connecting', lastError: null });
    await sleep(this.latencyMs);
    this.completeHandshake();
  }

  async disconnect(): Promise<void> {
    this.stopKeySequence();
    this.updateSnapshot({
      state: 'disconnected',
      device: null,
      rttMs: null,
      lastError: null,
    });
  }

  /** Fault injection: simulate physical USB-C cable pull mid-session. */
  simulateUnplug(): void {
    this.stopKeySequence();
    this.updateSnapshot({
      state: 'reconnecting',
      device: null,
      rttMs: null,
      lastError: 'Simulated USB cable unplugged — waiting for replug...',
    });
  }

  /** Fault injection: simulate physical USB-C cable plugged back in. */
  async simulateReplug(): Promise<void> {
    this.updateSnapshot({
      state: 'connecting',
      lastError: 'Simulated USB cable detected — re-handshaking...',
    });
    await sleep(this.latencyMs);
    this.completeHandshake();
  }

  /** Inject raw device wire line (valid or malformed) through the real protocol parser. */
  injectRawDeviceLine(rawLine: string): boolean {
    const parsed = parseDeviceMessage(rawLine);
    if (!parsed) {
      this.malformedCount += 1;
      return false;
    }
    if (parsed.t === 'key') {
      for (const cb of this.keyListeners) {
        cb(parsed.k, parsed.down === 1, parsed.ms);
      }
    } else if (parsed.t === 'err') {
      this.updateSnapshot({ lastError: parsed.msg });
    }
    return true;
  }

  /** Directly emit a simulated hardware key press/release through the NDJSON codec. */
  injectKey(hwIndex: number, pressed: boolean): void {
    if (this.snapshot.state !== 'connected') return;
    if (hwIndex < 0 || hwIndex > 15) return;
    const wire = JSON.stringify({
      t: 'key',
      k: Math.trunc(hwIndex),
      down: pressed ? 1 : 0,
      ms: nowMs(),
    });
    this.injectRawDeviceLine(wire);
  }

  /** Play an automated sequence of key presses/releases for QA verification. */
  async playKeySequence(steps: readonly KeySequenceStep[]): Promise<void> {
    const token = ++this.sequenceToken;
    for (const step of steps) {
      if (token !== this.sequenceToken || this.snapshot.state !== 'connected') {
        return;
      }
      this.injectKey(step.hwIndex, true);
      await sleep(step.durationMs);
      if (token !== this.sequenceToken || this.snapshot.state !== 'connected') {
        return;
      }
      this.injectKey(step.hwIndex, false);
      if (step.delayAfterMs && step.delayAfterMs > 0) {
        await sleep(step.delayAfterMs);
      }
    }
  }

  stopKeySequence(): void {
    this.sequenceToken += 1;
  }

  private completeHandshake(): void {
    const helloWire = JSON.stringify({
      t: 'hello',
      v: 1,
      board: 'keybow2040-chaos-mock',
      keys: 16,
      fw: '1.0.0-chaos',
      caps: ['rgb', 'batch', 'brightness', 'anim'],
    });
    const parsed = parseDeviceMessage(helloWire);
    if (!parsed || parsed.t !== 'hello') return;

    this.updateSnapshot({
      state: 'connected',
      device: createDeviceInfo({
        board: parsed.board,
        keys: parsed.keys,
        fw: parsed.fw,
        caps: parsed.caps,
        transport: 'chaos-mock',
        portLabel: 'Chaos Mock QA Device',
      }),
      rttMs: Math.max(1, this.latencyMs),
      lastError: null,
      isSimulated: true,
    });
  }

  private async processHostMessage(msg: HostMessage): Promise<void> {
    if (this.snapshot.state !== 'connected') {
      this.droppedWrites += 1;
      return;
    }
    // Exercise the real wire serializer so schema mismatches surface immediately
    const wire = serializeHostMessage(msg);
    await sleep(this.latencyMs);
    if (this.snapshot.state !== 'connected') {
      this.droppedWrites += 1;
      return;
    }

    const decoded = JSON.parse(wire) as HostMessage;
    switch (decoded.t) {
      case 'led':
        if (decoded.k >= 0 && decoded.k < 16) {
          this.hwLeds[decoded.k] = [
            clampByte(decoded.r),
            clampByte(decoded.g),
            clampByte(decoded.b),
          ] as const;
        }
        break;
      case 'all':
        this.hwLeds = Array.from(
          { length: 16 },
          () => [clampByte(decoded.r), clampByte(decoded.g), clampByte(decoded.b)] as const,
        );
        break;
      case 'frame': {
        const parsedFrame = decodeHwFrameHex(decoded.hex);
        if (parsedFrame) {
          this.hwLeds = parsedFrame;
        }
        break;
      }
      case 'bright':
        this.brightnessPct = Math.max(0, Math.min(100, Math.round(decoded.v)));
        break;
      case 'idle':
        this.idleMode = decoded.mode;
        break;
      case 'hello':
      case 'ping':
        break;
    }
  }

  async sendFrame(hwFrame: LEDFrame): Promise<void> {
    await this.processHostMessage({ t: 'frame', hex: encodeHwFrameHex(hwFrame) });
  }

  async sendLed(hwIndex: number, rgb: RGB): Promise<void> {
    if (hwIndex < 0 || hwIndex > 15) return;
    await this.processHostMessage({
      t: 'led',
      k: Math.trunc(hwIndex),
      r: clampByte(rgb[0]),
      g: clampByte(rgb[1]),
      b: clampByte(rgb[2]),
    });
  }

  async sendBrightness(percent: number): Promise<void> {
    await this.processHostMessage({ t: 'bright', v: percent });
  }

  async sendIdleMode(mode: 'rainbow' | 'sparkle' | 'breathe' | 'off'): Promise<void> {
    await this.processHostMessage({ t: 'idle', mode });
  }

  async ping(): Promise<number | null> {
    if (this.snapshot.state !== 'connected') return null;
    const started = nowMs();
    await sleep(this.latencyMs);
    if (this.snapshot.state !== 'connected') return null;
    const rtt = Math.max(1, nowMs() - started, this.latencyMs);
    this.updateSnapshot({ rttMs: rtt });
    return rtt;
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

  private updateSnapshot(patch: Partial<ConnectionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch, isSimulated: true };
    for (const cb of this.statusListeners) {
      cb(this.snapshot);
    }
  }
}
