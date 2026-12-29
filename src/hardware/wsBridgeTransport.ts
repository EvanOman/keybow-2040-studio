import {
  createDeviceInfo,
  encodeHwFrameHex,
  type HostMessage,
  KEYBOW_2040_USB,
  type KeybowTransport,
  parseDeviceMessage,
} from '../shared/protocol';
import {
  clampByte,
  type ConnectionSnapshot,
  type ConnectionState,
  type LEDFrame,
  type RGB,
  type TransportKind,
} from '../shared/types';

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
}

export interface WsBridgeTransportOptions {
  /** WebSocket endpoint URL (defaults to ws://127.0.0.1:4173/ws/device or same-origin). */
  url?: string;
  /** Enable automatic reconnect on WebSocket close (default: true). */
  autoReconnect?: boolean;
  /** Initial reconnect delay in ms (default: 400). */
  reconnectInitialMs?: number;
  /** Max reconnect delay in ms (default: 3000). */
  reconnectMaxMs?: number;
  /** Optional custom WebSocket factory for tests. */
  createWebSocket?: (url: string) => WebSocketLike;
}

interface PendingPing {
  startedAt: number;
  resolve: (rtt: number | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WS_OPEN = 1;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function resolveDefaultBridgeWsUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname;
    if (host === '127.0.0.1' || host === 'localhost') {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/ws/device`;
    }
  }
  return 'ws://127.0.0.1:4173/ws/device';
}

export class WsBridgeTransport implements KeybowTransport {
  readonly kind: TransportKind = 'bridge-ws';

  private readonly url: string;
  private readonly autoReconnect: boolean;
  private readonly reconnectInitialMs: number;
  private readonly reconnectMaxMs: number;
  private readonly createWebSocket: (url: string) => WebSocketLike;

  private ws: WebSocketLike | null = null;
  private manuallyDisconnected = false;
  private reconnectDelayMs: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private nextPingId = 1;
  private pendingPings = new Map<number, PendingPing>();

  private keyListeners = new Set<(hw: number, pressed: boolean, ms: number) => void>();
  private statusListeners = new Set<(s: ConnectionSnapshot) => void>();

  private snapshot: ConnectionSnapshot = {
    state: 'disconnected',
    transport: 'bridge-ws',
    device: null,
    lastError: null,
    rttMs: null,
    isSimulated: false,
  };

  constructor(options: WsBridgeTransportOptions = {}) {
    this.url = options.url ?? resolveDefaultBridgeWsUrl();
    this.autoReconnect = options.autoReconnect ?? true;
    this.reconnectInitialMs = options.reconnectInitialMs ?? 400;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 3000;
    this.reconnectDelayMs = this.reconnectInitialMs;
    this.createWebSocket =
      options.createWebSocket ?? ((u) => new WebSocket(u) as unknown as WebSocketLike);
  }

  async connect(): Promise<void> {
    this.manuallyDisconnected = false;
    this.clearReconnectTimer();
    this.closeSocketOnly();
    this.reconnectDelayMs = this.reconnectInitialMs;

    this.updateSnapshot({ state: 'connecting', lastError: null });

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocketLike;
      try {
        ws = this.createWebSocket(this.url);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to open bridge WebSocket.';
        this.updateSnapshot({ state: 'error', lastError: msg });
        reject(err);
        return;
      }

      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.reconnectDelayMs = this.reconnectInitialMs;
        this.sendRawJson({ t: 'hello', v: KEYBOW_2040_USB.PROTOCOL_VERSION });
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        if (typeof ev.data === 'string') {
          this.handleIncomingText(ev.data);
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        if (!settled) {
          settled = true;
          const msg = `Could not reach local Mac Bridge at ${this.url}. Launch scripts/start-mac.command first.`;
          this.updateSnapshot({ state: 'error', device: null, lastError: msg });
          reject(new Error(msg));
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.failPendingPings();

        if (!settled) {
          settled = true;
          const msg = `Bridge WebSocket closed (${this.url}).`;
          this.updateSnapshot({ state: 'disconnected', device: null, lastError: msg });
          reject(new Error(msg));
          return;
        }

        if (this.manuallyDisconnected) {
          this.updateSnapshot({
            state: 'disconnected',
            device: null,
            rttMs: null,
            lastError: null,
          });
          return;
        }

        this.updateSnapshot({
          state: this.autoReconnect ? 'reconnecting' : 'disconnected',
          device: null,
          rttMs: null,
          lastError: this.autoReconnect
            ? 'Local Mac Bridge disconnected; reconnecting...'
            : 'Local Mac Bridge disconnected.',
        });
        if (this.autoReconnect) {
          this.scheduleReconnect();
        }
      };
    });
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectMaxMs, Math.round(delay * 1.7));
    this.reconnectTimer = setTimeout(() => {
      if (this.manuallyDisconnected) return;
      void this.connect().catch(() => {
        if (!this.manuallyDisconnected && this.autoReconnect) {
          this.scheduleReconnect();
        }
      });
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocketOnly(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private failPendingPings(): void {
    for (const [, pending] of this.pendingPings) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingPings.clear();
  }

  private handleIncomingText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;

    // First handle bridge_status control envelope sent by bridge/keybow_bridge.py
    try {
      const raw = JSON.parse(trimmed) as Record<string, unknown>;
      if (raw && typeof raw === 'object' && raw.t === 'bridge_status') {
        this.applyBridgeStatus(raw);
        return;
      }
    } catch {
      return;
    }

    const msg = parseDeviceMessage(trimmed);
    if (!msg) return;

    switch (msg.t) {
      case 'hello': {
        const device = createDeviceInfo({
          board: msg.board,
          keys: msg.keys,
          fw: msg.fw,
          caps: msg.caps,
          transport: 'bridge-ws',
          portLabel: this.snapshot.device?.portLabel ?? 'Local Mac Bridge',
        });
        this.updateSnapshot({
          state: 'connected',
          device,
          lastError: null,
        });
        break;
      }
      case 'pong': {
        const pending = this.pendingPings.get(msg.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingPings.delete(msg.id);
          const rtt = Math.max(1, Math.round(nowMs() - pending.startedAt));
          this.updateSnapshot({ rttMs: rtt });
          pending.resolve(rtt);
        }
        break;
      }
      case 'key': {
        const pressed = msg.down === 1;
        for (const cb of this.keyListeners) {
          cb(msg.k, pressed, msg.ms);
        }
        break;
      }
      case 'err': {
        this.updateSnapshot({ lastError: msg.msg });
        break;
      }
      case 'state':
        break;
    }
  }

  private applyBridgeStatus(raw: Record<string, unknown>): void {
    const connected = Boolean(raw.connected);
    const isSimulated = Boolean(raw.isSimulated);
    const rawState = typeof raw.state === 'string' ? raw.state : connected ? 'connected' : 'disconnected';
    const validStates: ConnectionState[] = [
      'disconnected',
      'connecting',
      'connected',
      'reconnecting',
      'error',
    ];
    const state: ConnectionState = validStates.includes(rawState as ConnectionState)
      ? (rawState as ConnectionState)
      : connected
        ? 'connected'
        : 'disconnected';

    const portLabel = typeof raw.port === 'string' ? raw.port : undefined;
    const rawDevice =
      raw.device && typeof raw.device === 'object'
        ? (raw.device as Record<string, unknown>)
        : null;

    const device = connected && rawDevice
      ? createDeviceInfo({
          board: typeof rawDevice.board === 'string' ? rawDevice.board : 'keybow2040',
          keys: typeof rawDevice.keys === 'number' ? rawDevice.keys : 16,
          fw: typeof rawDevice.fw === 'string' ? rawDevice.fw : '1.0.0',
          caps: Array.isArray(rawDevice.caps)
            ? rawDevice.caps.filter((c): c is string => typeof c === 'string')
            : ['rgb', 'batch'],
          transport: 'bridge-ws',
          portLabel: portLabel ?? 'Local Mac Bridge',
        })
      : null;

    this.updateSnapshot({
      state,
      device,
      isSimulated,
      lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
      rttMs: connected ? this.snapshot.rttMs : null,
    });
  }

  private sendRawJson(msg: HostMessage): boolean {
    if (!this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  async disconnect(): Promise<void> {
    this.manuallyDisconnected = true;
    this.clearReconnectTimer();
    this.failPendingPings();
    this.closeSocketOnly();
    this.updateSnapshot({
      state: 'disconnected',
      device: null,
      rttMs: null,
      lastError: null,
    });
  }

  async sendFrame(hwFrame: LEDFrame): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    this.sendRawJson({ t: 'frame', hex: encodeHwFrameHex(hwFrame) });
  }

  async sendLed(hwIndex: number, rgb: RGB): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    if (hwIndex < 0 || hwIndex > 15) return;
    this.sendRawJson({
      t: 'led',
      k: Math.trunc(hwIndex),
      r: clampByte(rgb[0]),
      g: clampByte(rgb[1]),
      b: clampByte(rgb[2]),
    });
  }

  async sendBrightness(percent: number): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    this.sendRawJson({ t: 'bright', v: Math.max(0, Math.min(100, Math.round(percent))) });
  }

  async sendIdleMode(mode: 'rainbow' | 'sparkle' | 'breathe' | 'off'): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    this.sendRawJson({ t: 'idle', mode });
  }

  async ping(): Promise<number | null> {
    if (!this.ws || this.ws.readyState !== WS_OPEN) return null;
    const id = this.nextPingId++;
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPings.delete(id);
        resolve(null);
      }, 1500);
      this.pendingPings.set(id, { startedAt: nowMs(), resolve, timer });
      if (!this.sendRawJson({ t: 'ping', id })) {
        clearTimeout(timer);
        this.pendingPings.delete(id);
        resolve(null);
      }
    });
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
    this.snapshot = { ...this.snapshot, ...patch };
    for (const cb of this.statusListeners) {
      cb(this.snapshot);
    }
  }
}
