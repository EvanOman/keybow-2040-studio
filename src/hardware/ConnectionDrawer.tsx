import { useEffect, useRef } from 'react';
import {
  Cable,
  CheckCircle2,
  Compass,
  Cpu,
  FlaskConical,
  PlugZap,
  Radio,
  RotateCw,
  Sparkles,
  Unplug,
  Usb,
  X,
} from 'lucide-react';
import { isWebSerialSupported } from '../shared/protocol';
import type { ConnectionSnapshot, RotationDegrees } from '../shared/types';

export interface ConnectionDrawerProps {
  open: boolean;
  onClose: () => void;
  snapshot: ConnectionSnapshot;
  rotation: RotationDegrees;
  onRotationChange: (rotation: RotationDegrees) => void;
  onConnectWebSerial: () => void;
  onConnectBridge: () => void;
  onUseSimulator: () => void;
  onUseChaosMock: () => void;
  onSimulateUnplug: () => void;
  onSimulateReplug: () => void;
  onCalibrateTopLeft: () => void;
  calibrating: boolean;
}

const ROTATION_OPTIONS: readonly {
  deg: RotationDegrees;
  label: string;
  cableEdge: 'top' | 'right' | 'bottom' | 'left';
}[] = [
  { deg: 0, label: 'USB Top', cableEdge: 'top' },
  { deg: 90, label: 'USB Right', cableEdge: 'right' },
  { deg: 180, label: 'USB Bottom', cableEdge: 'bottom' },
  { deg: 270, label: 'USB Left', cableEdge: 'left' },
] as const;

function OrientationGlyph({
  edge,
  active,
}: {
  edge: 'top' | 'right' | 'bottom' | 'left';
  active: boolean;
}) {
  const cableColor = '#ce421c';
  const bodyStroke = '#182e36';
  const keyFill = active ? '#78e4b5' : '#fffdf1';

  return (
    <svg width="42" height="42" viewBox="0 0 42 42" aria-hidden="true">
      {edge === 'top' && <rect x="16" y="1" width="10" height="5" rx="2" fill={cableColor} />}
      {edge === 'bottom' && <rect x="16" y="36" width="10" height="5" rx="2" fill={cableColor} />}
      {edge === 'left' && <rect x="1" y="16" width="5" height="10" rx="2" fill={cableColor} />}
      {edge === 'right' && <rect x="36" y="16" width="5" height="10" rx="2" fill={cableColor} />}

      <rect
        x="7"
        y="7"
        width="28"
        height="28"
        rx="5"
        fill="#182e36"
        stroke={bodyStroke}
        strokeWidth="1.6"
      />
      {[0, 1, 2, 3].map((r) =>
        [0, 1, 2, 3].map((c) => (
          <rect
            key={`${r}-${c}`}
            x={10 + c * 6}
            y={10 + r * 6}
            width="4.2"
            height="4.2"
            rx="1"
            fill={r === 0 && c === 0 ? '#ffd24c' : keyFill}
          />
        )),
      )}
    </svg>
  );
}

export function ConnectionDrawer({
  open,
  onClose,
  snapshot,
  rotation,
  onRotationChange,
  onConnectWebSerial,
  onConnectBridge,
  onUseSimulator,
  onUseChaosMock,
  onSimulateUnplug,
  onSimulateReplug,
  onCalibrateTopLeft,
  calibrating,
}: ConnectionDrawerProps) {
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = drawer.current;
    if (!open || !el) return;
    el.showModal();
    return () => el.close();
  }, [open]);

  if (!open) return null;

  const webSerialOk = isWebSerialSupported();
  const isRealConnected = !snapshot.isSimulated && snapshot.state === 'connected';
  const isChaosMode = snapshot.transport === 'chaos-mock';

  const offline = ['error', 'disconnected', 'reconnecting'].includes(snapshot.state);
  const statusLabel = isRealConnected
    ? 'REAL KEYBOW USB'
    : snapshot.state === 'connecting'
      ? 'CONNECTING…'
      : offline
        ? 'UNPLUGGED'
        : snapshot.isSimulated
          ? 'SIMULATED PAD'
          : 'DISCONNECTED';

  return (
    <dialog
      className="connection-drawer"
      ref={drawer}
      aria-label="Keybow 2040 Hardware Connection"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="connection-panel">
        <header>
          <h2>
            <Usb /> Keybow 2040
          </h2>
          <button onClick={onClose} aria-label="Close connection drawer">
            <X />
          </button>
        </header>
        <div role="status" className="device-status" data-offline={offline} data-real={isRealConnected}>
          <b data-testid="connection-truth-badge">
            {offline ? <Unplug /> : isRealConnected ? <CheckCircle2 /> : <Cpu />}
            {statusLabel}
          </b>
          {snapshot.rttMs !== null && <span>{snapshot.rttMs} ms</span>}
          {snapshot.device && (
            <small>
              {snapshot.device.portLabel ?? snapshot.device.board} (fw {snapshot.device.fw})
            </small>
          )}
          {snapshot.lastError && <small>{snapshot.lastError}</small>}
        </div>
        <section>
          <h3>Choose a connection</h3>
          <button
            onClick={onConnectWebSerial}
            disabled={!webSerialOk}
            aria-pressed={snapshot.transport === 'webserial'}
          >
            <Cable />
            <span>
              Connect via USB-C Direct
              <small>
                {webSerialOk
                  ? 'Use Web Serial in this browser.'
                  : 'Web Serial unavailable. Try the bridge below.'}
              </small>
            </span>
          </button>
          <button onClick={onConnectBridge} aria-pressed={snapshot.transport === 'bridge-ws'}>
            <Radio />
            <span>
              Local Mac Bridge<small>Run start-mac.command first.</small>
            </span>
          </button>
          <button onClick={onUseSimulator} aria-pressed={snapshot.transport === 'simulator'}>
            <Sparkles />
            <span>
              Virtual Pad Simulator<small>Tap the screen or use 1234 / QWER / ASDF / ZXCV.</small>
            </span>
          </button>
        </section>
        <section>
          <h3>
            <RotateCw size={19} /> Pad orientation
          </h3>
          <div className="orientation">
            {ROTATION_OPTIONS.map(({ deg, label, cableEdge }) => (
              <button key={deg} onClick={() => onRotationChange(deg)} aria-pressed={rotation === deg}>
                <OrientationGlyph edge={cableEdge} active={rotation === deg} />
                {deg}°<small>{label}</small>
              </button>
            ))}
          </div>
          <button onClick={onCalibrateTopLeft} aria-pressed={calibrating}>
            <Compass />
            {calibrating
              ? 'Waiting: Press the TOP-LEFT key on your Keybow now!'
              : 'Press Top-Left Key to Auto-Align'}
          </button>
        </section>
        <section className="chaos">
          <h3>
            <FlaskConical size={19} /> Test connection
          </h3>
          {isChaosMode ? (
            <div>
              <button onClick={onSimulateUnplug}>
                <Unplug size={18} /> Simulate Unplug
              </button>
              <button onClick={onSimulateReplug}>
                <PlugZap size={18} /> Simulate Replug
              </button>
            </div>
          ) : (
            <button onClick={onUseChaosMock}>Enable Chaos Mock</button>
          )}
        </section>
      </div>
    </dialog>
  );
}
