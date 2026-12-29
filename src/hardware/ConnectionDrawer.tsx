import { useEffect } from 'react';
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
  const cableColor = active ? '#38e2c4' : '#b8b3de';
  const bodyStroke = active ? '#38e2c4' : 'rgba(255,255,255,0.28)';
  const keyFill = active ? 'rgba(56, 226, 196, 0.35)' : 'rgba(255,255,255,0.12)';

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
        fill="rgba(19, 17, 38, 0.85)"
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
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const webSerialOk = isWebSerialSupported();
  const isRealConnected = !snapshot.isSimulated && snapshot.state === 'connected';
  const isChaosMode = snapshot.transport === 'chaos-mock';

  const statusBadgeStyle = isRealConnected
    ? {
        background: 'rgba(73, 230, 124, 0.16)',
        border: '1px solid rgba(73, 230, 124, 0.5)',
        color: '#7ef7a5',
      }
    : snapshot.state === 'error' || snapshot.state === 'reconnecting' || snapshot.state === 'disconnected'
      ? {
          background: 'rgba(255, 85, 102, 0.18)',
          border: '1px solid rgba(255, 85, 102, 0.6)',
          color: '#ff9aa4',
        }
      : {
          background: 'rgba(255, 210, 76, 0.15)',
          border: '1px solid rgba(255, 210, 76, 0.48)',
          color: '#ffe07d',
        };

  const statusLabel = isRealConnected
    ? 'REAL KEYBOW USB'
    : snapshot.state === 'connecting'
      ? 'CONNECTING...'
      : snapshot.state === 'reconnecting'
        ? 'RECONNECTING...'
        : snapshot.state === 'error' || snapshot.state === 'disconnected'
          ? 'UNPLUGGED — OFFLINE'
          : snapshot.isSimulated
            ? 'SIMULATED PAD'
            : 'DISCONNECTED';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keybow 2040 Hardware Connection"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(8, 6, 20, 0.72)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        justifyContent: 'flex-end',
        alignItems: 'stretch',
      }}
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(440px, 100vw)',
          background: 'var(--bg-surface, #1d1939)',
          borderLeft: '1px solid var(--border-soft, rgba(255,255,255,0.14))',
          boxShadow: '-16px 0 48px rgba(0, 0, 0, 0.55)',
          padding: '16px 18px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          color: 'var(--text-main, #f8f7ff)',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '14px',
                background: 'linear-gradient(135deg, rgba(56,226,196,0.28), rgba(157,123,255,0.28))',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Usb size={20} color="#38e2c4" />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.15rem', lineHeight: 1.2 }}>Keybow 2040</h2>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-muted, #b8b3de)' }}>
                USB-C Connection &amp; Orientation
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connection drawer"
            style={{
              width: '38px',
              height: '38px',
              borderRadius: '12px',
              border: '1px solid var(--border-soft, rgba(255,255,255,0.14))',
              background: 'var(--bg-card, #26214c)',
              color: 'var(--text-main, #f8f7ff)',
              cursor: 'pointer',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Live Status Pill (Explicit Real vs Simulated Truthfulness) */}
        <div
          style={{
            borderRadius: '16px',
            padding: '14px 16px',
            background: 'var(--bg-card, #26214c)',
            border: '1px solid var(--border-soft, rgba(255,255,255,0.14))',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span
              data-testid="connection-truth-badge"
              style={{
                ...statusBadgeStyle,
                padding: '4px 10px',
                borderRadius: '999px',
                fontSize: '0.74rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {isRealConnected ? <CheckCircle2 size={14} /> : <Cpu size={14} />}
              {statusLabel}
            </span>

            {snapshot.rttMs !== null && (
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted, #b8b3de)' }}>
                {snapshot.rttMs} ms
              </span>
            )}
          </div>

          <div style={{ fontSize: '0.86rem', color: 'var(--text-main, #f8f7ff)' }}>
            {snapshot.device
              ? `${snapshot.device.portLabel ?? snapshot.device.board} (fw ${snapshot.device.fw})`
              : 'No physical Keybow connected yet'}
          </div>

          {snapshot.lastError && (
            <div
              role="status"
              style={{
                fontSize: '0.8rem',
                color: '#ffb4bc',
                background: 'rgba(255, 85, 102, 0.14)',
                borderRadius: '10px',
                padding: '8px 10px',
                lineHeight: 1.35,
              }}
            >
              {snapshot.lastError}
            </div>
          )}
        </div>

        {/* Connection Options */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-muted, #b8b3de)' }}>
            CHOOSE HOW TO CONNECT
          </div>

          <button
            type="button"
            onClick={onConnectWebSerial}
            disabled={!webSerialOk}
            style={{
              textAlign: 'left',
              padding: '14px 16px',
              borderRadius: '16px',
              cursor: webSerialOk ? 'pointer' : 'not-allowed',
              opacity: webSerialOk ? 1 : 0.55,
              border:
                snapshot.transport === 'webserial'
                  ? '2px solid #38e2c4'
                  : '1px solid var(--border-soft, rgba(255,255,255,0.14))',
              background: 'var(--bg-card, #26214c)',
              color: 'var(--text-main, #f8f7ff)',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <Cable size={22} color="#38e2c4" />
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>Connect via USB-C Direct</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted, #b8b3de)' }}>
                {webSerialOk
                  ? 'Web Serial in Chrome, Edge, or Arc — zero bridge needed.'
                  : 'Browser does not support Web Serial — use Local Mac Bridge below!'}
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onConnectBridge}
            style={{
              textAlign: 'left',
              padding: '14px 16px',
              borderRadius: '16px',
              cursor: 'pointer',
              border:
                snapshot.transport === 'bridge-ws'
                  ? '2px solid #9d7bff'
                  : '1px solid var(--border-soft, rgba(255,255,255,0.14))',
              background: 'var(--bg-card, #26214c)',
              color: 'var(--text-main, #f8f7ff)',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <Radio size={22} color="#9d7bff" />
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>Local Mac Bridge (Safari &amp; Chrome)</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted, #b8b3de)' }}>
                Auto-connects via start-mac.command on localhost:4173.
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={onUseSimulator}
            style={{
              textAlign: 'left',
              padding: '14px 16px',
              borderRadius: '16px',
              cursor: 'pointer',
              border:
                snapshot.transport === 'simulator'
                  ? '2px solid #ffd24c'
                  : '1px solid var(--border-soft, rgba(255,255,255,0.14))',
              background: 'var(--bg-card, #26214c)',
              color: 'var(--text-main, #f8f7ff)',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <Sparkles size={22} color="#ffd24c" />
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>Virtual Pad Simulator</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted, #b8b3de)' }}>
                Play immediately with clicks, taps, or keys 1-4 / Q-R / A-F / Z-V.
              </div>
            </div>
          </button>
        </section>

        {/* Visual 4-Way Orientation & Auto-Align Wizard */}
        <section
          style={{
            borderRadius: '18px',
            padding: '14px',
            background: 'rgba(19, 17, 38, 0.55)',
            border: '1px solid var(--border-soft, rgba(255,255,255,0.14))',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span
              style={{
                fontSize: '0.82rem',
                fontWeight: 700,
                color: 'var(--text-muted, #b8b3de)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <RotateCw size={14} /> PAD ORIENTATION
            </span>
            <span style={{ fontSize: '0.76rem', color: '#ffd24c' }}>{rotation}°</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
            {ROTATION_OPTIONS.map((opt) => {
              const active = rotation === opt.deg;
              return (
                <button
                  key={opt.deg}
                  type="button"
                  onClick={() => onRotationChange(opt.deg)}
                  aria-pressed={active}
                  style={{
                    padding: '10px 6px',
                    borderRadius: '14px',
                    cursor: 'pointer',
                    border: active
                      ? '2px solid #38e2c4'
                      : '1px solid var(--border-soft, rgba(255,255,255,0.14))',
                    background: active ? 'rgba(56, 226, 196, 0.14)' : 'var(--bg-card, #26214c)',
                    color: 'var(--text-main, #f8f7ff)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <OrientationGlyph edge={opt.cableEdge} active={active} />
                  <span style={{ fontSize: '0.72rem', fontWeight: 700 }}>{opt.deg}°</span>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted, #b8b3de)' }}>
                    {opt.label}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onCalibrateTopLeft}
            style={{
              padding: '12px 14px',
              borderRadius: '14px',
              cursor: 'pointer',
              border: calibrating
                ? '2px solid #ffd24c'
                : '1px solid rgba(56, 226, 196, 0.45)',
              background: calibrating
                ? 'rgba(255, 210, 76, 0.2)'
                : 'rgba(56, 226, 196, 0.14)',
              color: calibrating ? '#ffe07d' : '#89f7e4',
              fontWeight: 700,
              fontSize: '0.88rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
            }}
          >
            <Compass size={18} />
            {calibrating
              ? 'Waiting: Press the TOP-LEFT key on your Keybow now!'
              : 'Press Top-Left Key to Auto-Align'}
          </button>
        </section>

        {/* Chaos Mock / Unplug Recovery QA Controls */}
        <section
          style={{
            borderRadius: '16px',
            padding: '12px 14px',
            background: 'rgba(255, 92, 168, 0.08)',
            border: '1px dashed rgba(255, 92, 168, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span
              style={{
                fontSize: '0.78rem',
                fontWeight: 700,
                color: '#ff9ac8',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <FlaskConical size={14} /> QA UNPLUG / REPLUG TEST
            </span>
            {!isChaosMode && (
              <button
                type="button"
                onClick={onUseChaosMock}
                style={{
                  padding: '6px 12px',
                  borderRadius: '10px',
                  cursor: 'pointer',
                  border: '1px solid rgba(255, 92, 168, 0.45)',
                  background: 'rgba(255, 92, 168, 0.16)',
                  color: '#ffd4e7',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                }}
              >
                Enable Chaos Mock
              </button>
            )}
          </div>

          {isChaosMode && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button
                type="button"
                onClick={onSimulateUnplug}
                style={{
                  padding: '10px 12px',
                  borderRadius: '12px',
                  cursor: 'pointer',
                  border: '1px solid rgba(255, 85, 102, 0.5)',
                  background: 'rgba(255, 85, 102, 0.16)',
                  color: '#ffb4bc',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                }}
              >
                <Unplug size={16} /> Simulate Unplug
              </button>
              <button
                type="button"
                onClick={onSimulateReplug}
                style={{
                  padding: '10px 12px',
                  borderRadius: '12px',
                  cursor: 'pointer',
                  border: '1px solid rgba(73, 230, 124, 0.5)',
                  background: 'rgba(73, 230, 124, 0.16)',
                  color: '#9bf7ba',
                  fontWeight: 700,
                  fontSize: '0.82rem',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                }}
              >
                <PlugZap size={16} /> Simulate Replug
              </button>
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
