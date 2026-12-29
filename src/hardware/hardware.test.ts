import { describe, expect, it } from 'vitest';
import { makeBlankFrame } from '../shared/types';
import { ChaosMockTransport } from './chaosMockTransport';
import { WebSerialTransport, type SerialLike, type SerialPortLike } from './webSerialTransport';
import { WsBridgeTransport, type WebSocketLike } from './wsBridgeTransport';

class FakeWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  sent: string[] = [];
  closed = false;

  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;

  open(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }

  receive(obj: unknown): void {
    this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3; // CLOSED
    this.closed = true;
  }

  simulateServerDrop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('ChaosMockTransport (simulated fault injection & protocol round-trip)', () => {
  it('round-trips LEDs, full frames, ping RTT, and key events', async () => {
    const mock = new ChaosMockTransport({ latencyMs: 1 });
    await mock.connect();
    expect(mock.getSnapshot().state).toBe('connected');
    expect(mock.getSnapshot().isSimulated).toBe(true);

    await mock.sendLed(3, [255, 64, 16]);
    expect(mock.getHwLeds()[3]).toEqual([255, 64, 16]);

    const frame = makeBlankFrame();
    frame[0] = [10, 20, 30];
    frame[15] = [200, 150, 100];
    await mock.sendFrame(frame);
    expect(mock.getHwLeds()[0]).toEqual([10, 20, 30]);
    expect(mock.getHwLeds()[15]).toEqual([200, 150, 100]);

    await mock.sendBrightness(55);
    expect(mock.getBrightnessPct()).toBe(55);

    await mock.sendIdleMode('sparkle');
    expect(mock.getIdleMode()).toBe('sparkle');

    const rtt = await mock.ping();
    expect(rtt).not.toBeNull();
    expect(rtt!).toBeGreaterThanOrEqual(1);

    const events: Array<{ hw: number; pressed: boolean }> = [];
    const off = mock.onKey((hw, pressed) => events.push({ hw, pressed }));
    mock.injectKey(7, true);
    mock.injectKey(7, false);
    off();

    expect(events).toEqual([
      { hw: 7, pressed: true },
      { hw: 7, pressed: false },
    ]);
  });

  it('recovers cleanly from simulated unplug/replug and ignores malformed device frames', async () => {
    const mock = new ChaosMockTransport({ latencyMs: 1 });
    await mock.connect();

    // Malformed lines must not throw and should increment counter
    expect(mock.injectRawDeviceLine('{{{not-json')).toBe(false);
    expect(mock.injectRawDeviceLine('{"t":"key","k":99,"down":1}')).toBe(false);
    expect(mock.getMalformedCount()).toBe(2);

    // Simulate unplug
    mock.simulateUnplug();
    expect(mock.getSnapshot().state).toBe('reconnecting');
    await mock.sendLed(2, [255, 0, 0]);
    expect(mock.getDroppedWriteCount()).toBeGreaterThanOrEqual(1);
    expect(await mock.ping()).toBeNull();

    // Simulate replug
    await mock.simulateReplug();
    expect(mock.getSnapshot().state).toBe('connected');
    await mock.sendLed(2, [0, 255, 0]);
    expect(mock.getHwLeds()[2]).toEqual([0, 255, 0]);

    // Automated key sequence playback
    const seqEvents: Array<[number, boolean]> = [];
    mock.onKey((hw, down) => seqEvents.push([hw, down]));
    await mock.playKeySequence([
      { hwIndex: 3, durationMs: 2, delayAfterMs: 1 },
      { hwIndex: 12, durationMs: 2 },
    ]);
    expect(seqEvents).toEqual([
      [3, true],
      [3, false],
      [12, true],
      [12, false],
    ]);
  });
});

describe('WsBridgeTransport (WebSocket framing, ping RTT, status & auto-reconnect)', () => {
  it('handles bridge_status, hello, frame/led sends, key events, ping/pong, and reconnect', async () => {
    const sockets: FakeWebSocket[] = [];
    const transport = new WsBridgeTransport({
      url: 'ws://127.0.0.1:4173/ws/device',
      autoReconnect: true,
      reconnectInitialMs: 15,
      reconnectMaxMs: 40,
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        queueMicrotask(() => ws.open());
        return ws;
      },
    });

    const receivedKeys: Array<{ hw: number; pressed: boolean; ms: number }> = [];
    transport.onKey((hw, pressed, ms) => receivedKeys.push({ hw, pressed, ms }));

    await transport.connect();
    expect(sockets).toHaveLength(1);
    const ws1 = sockets[0];
    expect(JSON.parse(ws1.sent[0])).toEqual({ t: 'hello', v: 1 });

    // Bridge announces connected hardware
    ws1.receive({
      t: 'bridge_status',
      connected: true,
      state: 'connected',
      port: '/dev/cu.usbmodem14203',
      isSimulated: true,
      device: { board: 'keybow2040', keys: 16, fw: '1.0.0', caps: ['rgb', 'batch'] },
      lastError: null,
    });
    expect(transport.getSnapshot().state).toBe('connected');
    expect(transport.getSnapshot().device?.portLabel).toBe('/dev/cu.usbmodem14203');

    // Send LED + full frame
    await transport.sendLed(4, [10, 20, 30]);
    expect(JSON.parse(ws1.sent[1])).toEqual({ t: 'led', k: 4, r: 10, g: 20, b: 30 });

    const frame = makeBlankFrame();
    frame[0] = [255, 0, 128];
    await transport.sendFrame(frame);
    const frameMsg = JSON.parse(ws1.sent[2]) as { t: string; hex: string };
    expect(frameMsg.t).toBe('frame');
    expect(frameMsg.hex).toHaveLength(96);
    expect(frameMsg.hex.startsWith('FF0080')).toBe(true);

    // Malformed WS data should be safely ignored
    ws1.receive('not valid json');

    // Incoming key event
    ws1.receive({ t: 'key', k: 15, down: 1, ms: 999 });
    expect(receivedKeys).toEqual([{ hw: 15, pressed: true, ms: 999 }]);

    // Ping / Pong RTT
    const pingPromise = transport.ping();
    const sentPing = JSON.parse(ws1.sent[ws1.sent.length - 1]) as { t: string; id: number };
    expect(sentPing.t).toBe('ping');
    ws1.receive({ t: 'pong', id: sentPing.id, ms: 1010 });
    const rtt = await pingPromise;
    expect(rtt).not.toBeNull();

    // Unexpected socket drop triggers reconnecting state and auto-reconnects
    ws1.simulateServerDrop();
    expect(transport.getSnapshot().state).toBe('reconnecting');

    await new Promise((r) => setTimeout(r, 45));
    expect(sockets.length).toBeGreaterThanOrEqual(2);

    await transport.disconnect();
    expect(transport.getSnapshot().state).toBe('disconnected');
  });
});

describe('WebSerialTransport (mocked NDJSON stream framing & unavailable guard)', () => {
  it('reports clear error when Web Serial is unavailable', async () => {
    const transport = new WebSerialTransport({ serial: null });
    await expect(transport.connect()).rejects.toThrow(/unavailable/i);
    expect(transport.getSnapshot().state).toBe('error');
  });

  it('frames split NDJSON chunks and completes hello/key/led lifecycle', async () => {
    const writtenChunks: string[] = [];
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const encoder = new TextEncoder();

    const fakePort: SerialPortLike = {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          const text = new TextDecoder().decode(chunk);
          writtenChunks.push(text);
          if (text.includes('"t":"hello"')) {
            // Split hello JSON across two USB packets to exercise line framing
            const reply =
              '{"t":"hello","v":1,"board":"keybow2040","keys":16,"fw":"1.0.0","caps":["rgb","batch"]}\n';
            streamController?.enqueue(encoder.encode(reply.slice(0, 20)));
            streamController?.enqueue(encoder.encode(reply.slice(20)));
          }
        },
      }),
      async open() {},
      async close() {
        try {
          streamController?.close();
        } catch {
          // Ignore if already closed
        }
      },
    };

    const fakeSerial: SerialLike = {
      async requestPort() {
        return fakePort;
      },
      async getPorts() {
        return [fakePort];
      },
    };

    const transport = new WebSerialTransport({ serial: fakeSerial, handshakeTimeoutMs: 500 });
    const keys: Array<[number, boolean]> = [];
    transport.onKey((hw, down) => keys.push([hw, down]));

    await transport.connect();
    expect(transport.getSnapshot().state).toBe('connected');
    expect(transport.getSnapshot().isSimulated).toBe(false);

    streamController!.enqueue(encoder.encode('{"t":"key","k":0,"down":1,"ms":55}\n'));
    await new Promise((r) => setTimeout(r, 10));
    expect(keys).toEqual([[0, true]]);

    await transport.sendLed(0, [12, 34, 56]);
    expect(writtenChunks.some((c) => c.includes('"t":"led"') && c.includes('"r":12'))).toBe(true);

    await transport.disconnect();
    expect(transport.getSnapshot().state).toBe('disconnected');
  });
});
