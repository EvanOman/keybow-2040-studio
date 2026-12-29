import {
  createDeviceInfo,
  encodeHwFrameHex,
  type HostMessage,
  isWebSerialSupported,
  KEYBOW_2040_USB,
  type KeybowTransport,
  parseDeviceMessage,
  serializeHostMessage,
} from '../shared/protocol';
import {
  clampByte,
  type ConnectionSnapshot,
  type LEDFrame,
  type RGB,
  type TransportKind,
} from '../shared/types';

/** Minimal Web Serial structural types so strict TS builds without external DOM lib types. */
export interface SerialPortFilterLike {
  usbVendorId?: number;
  usbProductId?: number;
}

export interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): { usbVendorId?: number; usbProductId?: number };
  addEventListener?(type: string, listener: EventListener): void;
  removeEventListener?(type: string, listener: EventListener): void;
}

export interface SerialLike {
  requestPort(options?: { filters?: SerialPortFilterLike[] }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

export interface WebSerialTransportOptions {
  /** Override navigator.serial for deterministic testing. */
  serial?: SerialLike | null;
  /** Handshake timeout in ms waiting for firmware hello response. */
  handshakeTimeoutMs?: number;
  /** Allow unfiltered picker if VID/PID filter fails or user requests fallback. */
  allowUnfilteredFallback?: boolean;
}

interface PendingPing {
  startedAt: number;
  resolve: (rtt: number | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class WebSerialTransport implements KeybowTransport {
  readonly kind: TransportKind = 'webserial';

  private readonly serialOverride?: SerialLike | null;
  private readonly handshakeTimeoutMs: number;
  private readonly allowUnfilteredFallback: boolean;

  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private readLoopActive = false;
  private disconnectListener: EventListener | null = null;

  private nextPingId = 1;
  private pendingPings = new Map<number, PendingPing>();
  private helloResolver: ((ok: boolean) => void) | null = null;

  private keyListeners = new Set<(hw: number, pressed: boolean, ms: number) => void>();
  private statusListeners = new Set<(s: ConnectionSnapshot) => void>();

  private snapshot: ConnectionSnapshot = {
    state: 'disconnected',
    transport: 'webserial',
    device: null,
    lastError: null,
    rttMs: null,
    isSimulated: false,
  };

  constructor(options: WebSerialTransportOptions = {}) {
    this.serialOverride = options.serial;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 2200;
    this.allowUnfilteredFallback = options.allowUnfilteredFallback ?? true;
  }

  private getSerialApi(): SerialLike | null {
    if (this.serialOverride !== undefined) {
      return this.serialOverride;
    }
    if (!isWebSerialSupported()) {
      return null;
    }
    return (navigator as Navigator & { serial?: SerialLike }).serial ?? null;
  }

  async connect(options?: { allowUnfiltered?: boolean }): Promise<void> {
    const serial = this.getSerialApi();
    if (!serial) {
      this.updateSnapshot({
        state: 'error',
        device: null,
        lastError:
          'Web Serial is not supported in this browser. Use Chrome/Edge/Arc or connect via the Local Mac Bridge (works in Safari!).',
      });
      throw new Error('Web Serial API unavailable');
    }

    await this.cleanupPort();
    this.updateSnapshot({ state: 'connecting', lastError: null });

    let port: SerialPortLike;
    try {
      port = await this.selectPort(serial, options?.allowUnfiltered ?? false);
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotFoundError'
          ? 'No USB serial port selected.'
          : err instanceof Error
            ? err.message
            : 'Could not select USB port.';
      this.updateSnapshot({ state: 'disconnected', device: null, lastError: msg });
      throw err;
    }

    try {
      await port.open({ baudRate: KEYBOW_2040_USB.BAUD_RATE });
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Could not open Keybow USB port: ${err.message}`
          : 'Could not open Keybow USB port.';
      this.updateSnapshot({ state: 'error', device: null, lastError: msg });
      throw err;
    }

    this.port = port;
    this.attachDisconnectListener(port);

    if (port.writable) {
      this.writer = port.writable.getWriter();
    }
    this.startReadLoop(port);

    // Perform NDJSON hello handshake to verify we opened the usb_cdc.data port
    const helloOk = await this.awaitHello();
    if (!helloOk) {
      const msg =
        'Port opened, but Keybow Wonder Studio firmware did not reply to hello. Pick the second Keybow 2040 USB data port (not the REPL console) and ensure firmware is installed.';
      await this.cleanupPort();
      this.updateSnapshot({ state: 'error', device: null, lastError: msg });
      throw new Error(msg);
    }
  }

  private async selectPort(serial: SerialLike, forceUnfiltered: boolean): Promise<SerialPortLike> {
    if (forceUnfiltered) {
      return serial.requestPort();
    }
    try {
      return await serial.requestPort({
        filters: [
          {
            usbVendorId: KEYBOW_2040_USB.VENDOR_ID,
            usbProductId: KEYBOW_2040_USB.PRODUCT_ID,
          },
        ],
      });
    } catch (err) {
      const isFilterError =
        err instanceof Error && (err.name === 'TypeError' || err.name === 'NotSupportedError');
      if (isFilterError && this.allowUnfilteredFallback) {
        return serial.requestPort();
      }
      throw err;
    }
  }

  private attachDisconnectListener(port: SerialPortLike): void {
    if (!port.addEventListener) return;
    const listener: EventListener = () => {
      void this.handleUnexpectedDisconnect('Keybow 2040 USB cable was unplugged.');
    };
    this.disconnectListener = listener;
    port.addEventListener('disconnect', listener);
  }

  private async awaitHello(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        this.helloResolver = null;
        clearTimeout(timer);
        resolve(ok);
      };

      const timer = setTimeout(() => done(false), this.handshakeTimeoutMs);
      this.helloResolver = done;

      void this.sendHostMessage({ t: 'hello', v: KEYBOW_2040_USB.PROTOCOL_VERSION }).catch(() => {
        done(false);
      });
    });
  }

  private startReadLoop(port: SerialPortLike): void {
    if (!port.readable) return;
    this.readLoopActive = true;
    const reader = port.readable.getReader();
    this.reader = reader;

    void (async () => {
      const decoder = new TextDecoder();
      let lineBuf = '';
      try {
        while (this.readLoopActive) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          lineBuf += decoder.decode(value, { stream: true });
          let nl = lineBuf.indexOf('\n');
          while (nl !== -1) {
            const line = lineBuf.slice(0, nl).trim();
            lineBuf = lineBuf.slice(nl + 1);
            if (line) {
              this.handleDeviceLine(line);
            }
            nl = lineBuf.indexOf('\n');
          }
          if (lineBuf.length > 8192) {
            lineBuf = '';
          }
        }
      } catch (err) {
        if (this.readLoopActive) {
          const reason =
            err instanceof Error ? err.message : 'USB serial read interrupted.';
          await this.handleUnexpectedDisconnect(`Keybow disconnected: ${reason}`);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore already released lock
        }
      }
    })();
  }

  private handleDeviceLine(line: string): void {
    const msg = parseDeviceMessage(line);
    if (!msg) return;

    switch (msg.t) {
      case 'hello': {
        const info = createDeviceInfo({
          board: msg.board,
          keys: msg.keys,
          fw: msg.fw,
          caps: msg.caps,
          transport: 'webserial',
          portLabel: 'USB-C Direct (Web Serial)',
        });
        this.updateSnapshot({
          state: 'connected',
          device: info,
          lastError: null,
        });
        this.helloResolver?.(true);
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

  private async handleUnexpectedDisconnect(reason: string): Promise<void> {
    await this.cleanupPort();
    this.updateSnapshot({
      state: 'disconnected',
      device: null,
      rttMs: null,
      lastError: reason,
    });
  }

  private async cleanupPort(): Promise<void> {
    this.readLoopActive = false;
    this.helloResolver?.(false);
    this.helloResolver = null;

    for (const [, pending] of this.pendingPings) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingPings.clear();

    const reader = this.reader;
    this.reader = null;
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel failures during disconnect
      }
      try {
        reader.releaseLock();
      } catch {
        // Ignore
      }
    }

    const writer = this.writer;
    this.writer = null;
    if (writer) {
      try {
        writer.releaseLock();
      } catch {
        // Ignore
      }
    }

    const port = this.port;
    this.port = null;
    if (port) {
      if (this.disconnectListener && port.removeEventListener) {
        port.removeEventListener('disconnect', this.disconnectListener);
      }
      this.disconnectListener = null;
      try {
        await port.close();
      } catch {
        // Ignore already-closed port errors
      }
    }
  }

  async disconnect(): Promise<void> {
    await this.cleanupPort();
    this.updateSnapshot({
      state: 'disconnected',
      device: null,
      rttMs: null,
      lastError: null,
    });
  }

  private sendHostMessage(msg: HostMessage): Promise<void> {
    const encoded = new TextEncoder().encode(serializeHostMessage(msg));
    this.writeQueue = this.writeQueue.then(async () => {
      if (!this.writer) return;
      await this.writer.write(encoded);
    });
    return this.writeQueue;
  }

  async sendFrame(hwFrame: LEDFrame): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    await this.sendHostMessage({ t: 'frame', hex: encodeHwFrameHex(hwFrame) });
  }

  async sendLed(hwIndex: number, rgb: RGB): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    if (hwIndex < 0 || hwIndex > 15) return;
    await this.sendHostMessage({
      t: 'led',
      k: Math.trunc(hwIndex),
      r: clampByte(rgb[0]),
      g: clampByte(rgb[1]),
      b: clampByte(rgb[2]),
    });
  }

  async sendBrightness(percent: number): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    await this.sendHostMessage({ t: 'bright', v: clamped });
  }

  async sendIdleMode(mode: 'rainbow' | 'sparkle' | 'breathe' | 'off'): Promise<void> {
    if (this.snapshot.state !== 'connected') return;
    await this.sendHostMessage({ t: 'idle', mode });
  }

  async ping(): Promise<number | null> {
    if (this.snapshot.state !== 'connected') return null;
    const id = this.nextPingId++;
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPings.delete(id);
        resolve(null);
      }, 1500);
      this.pendingPings.set(id, { startedAt: nowMs(), resolve, timer });
      void this.sendHostMessage({ t: 'ping', id }).catch(() => {
        clearTimeout(timer);
        this.pendingPings.delete(id);
        resolve(null);
      });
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
