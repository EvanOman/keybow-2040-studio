import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KEYBOARD_MAP } from '../shared/protocol';
import { clampByte, type LEDFrame, type RGB, type RotationDegrees } from '../shared/types';

export interface KeybowPadProps {
  leds: LEDFrame;
  pressedKeys: ReadonlySet<number>;
  onKeyDown: (uiIndex: number) => void;
  onKeyUp: (uiIndex: number) => void;
  rotation?: RotationDegrees;
  showKeyHints?: boolean;
  highlightKeys?: ReadonlySet<number>;
  keyEmojis?: Readonly<Record<number, string>>;
  dragPaint?: boolean;
  size?: 'sm' | 'md' | 'lg';
  interactive?: boolean;
}

interface RippleBurst {
  id: number;
  uiIndex: number;
  colorCss: string;
}

const SIZE_CONFIG: Record<'sm' | 'md' | 'lg', { cell: number; gap: number; pad: number; emoji: number; radius: number }> = {
  sm: { cell: 54, gap: 8, pad: 14, emoji: 22, radius: 11 },
  md: { cell: 72, gap: 11, pad: 18, emoji: 30, radius: 14 },
  lg: { cell: 88, gap: 13, pad: 22, emoji: 38, radius: 16 },
};

const STYLE_ID = 'keybow-pad-component-styles';

const KEYBOW_PAD_CSS = `
@keyframes keybow-ripple-expand {
  0% {
    transform: scale(0.55);
    opacity: 0.92;
  }
  100% {
    transform: scale(1.68);
    opacity: 0;
  }
}

@keyframes keybow-highlight-pulse {
  0%, 100% {
    box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85), 0 0 18px 4px rgba(56, 226, 196, 0.75);
  }
  50% {
    box-shadow: 0 0 0 4px rgba(255, 255, 255, 1), 0 0 28px 8px rgba(255, 210, 76, 0.9);
  }
}

.kb-chassis {
  position: relative;
  display: inline-block;
  border-radius: 26px;
  background:
    linear-gradient(155deg, #2d294a 0%, #1a1730 48%, #121022 100%);
  border: 2px solid rgba(255, 255, 255, 0.14);
  box-shadow:
    0 22px 48px rgba(4, 2, 16, 0.68),
    0 4px 12px rgba(0, 0, 0, 0.45),
    inset 0 2px 1px rgba(255, 255, 255, 0.18),
    inset 0 -3px 8px rgba(0, 0, 0, 0.55);
  user-select: none;
  -webkit-user-select: none;
  max-width: 100%;
}

.kb-well {
  position: relative;
  border-radius: 18px;
  background: linear-gradient(180deg, #0d0b1a 0%, #151228 100%);
  box-shadow:
    inset 0 4px 12px rgba(0, 0, 0, 0.72),
    inset 0 0 0 1px rgba(255, 255, 255, 0.06);
  padding: 10px;
}

.kb-screw {
  position: absolute;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, #ffe6a0 0%, #c89b3c 55%, #6e5014 100%);
  box-shadow:
    0 1px 2px rgba(0, 0, 0, 0.75),
    inset 0 1px 1px rgba(255, 255, 255, 0.55);
  pointer-events: none;
}

.kb-screw::after {
  content: '';
  position: absolute;
  inset: 2.5px;
  border-radius: 50%;
  background: rgba(34, 24, 8, 0.55);
}

.kb-usbc {
  position: absolute;
  background: linear-gradient(180deg, #b8c0d4 0%, #7f879e 50%, #4e5468 100%);
  border: 1px solid rgba(255, 255, 255, 0.35);
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.55),
    inset 0 1px 2px rgba(255, 255, 255, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 2;
}

.kb-usbc-slot {
  background: #141422;
  border-radius: 999px;
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.8);
}

.kb-key-btn {
  position: relative;
  border: none;
  padding: 0;
  margin: 0;
  background: transparent;
  cursor: pointer;
  outline: none;
  -webkit-tap-highlight-color: transparent;
  transition: transform 75ms cubic-bezier(0.22, 1, 0.36, 1);
}

.kb-key-btn:focus-visible .kb-keycap {
  box-shadow: 0 0 0 3px #38e2c4, 0 0 16px rgba(56, 226, 196, 0.8);
}

.kb-key-btn[data-interactive='false'] {
  cursor: default;
  pointer-events: none;
}

.kb-key-btn[data-pressed='true'] {
  transform: translateY(3px) scale(0.955);
}

.kb-keycap {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  transition:
    background 90ms ease-out,
    box-shadow 90ms ease-out,
    border-color 90ms ease-out;
}

.kb-keycap-dish {
  position: absolute;
  inset: 14%;
  border-radius: inherit;
  pointer-events: none;
  transition: background 90ms ease-out, opacity 90ms ease-out;
}

.kb-keycap-gloss {
  position: absolute;
  top: 4%;
  left: 10%;
  right: 10%;
  height: 28%;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.42) 0%, rgba(255, 255, 255, 0) 100%);
  pointer-events: none;
}

.kb-key-highlight {
  animation: keybow-highlight-pulse 1.1s ease-in-out infinite;
}

.kb-ripple {
  position: absolute;
  inset: -4px;
  border-radius: inherit;
  border: 3px solid currentColor;
  pointer-events: none;
  animation: keybow-ripple-expand 460ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
  z-index: 4;
}

.kb-hint {
  position: absolute;
  top: 5px;
  left: 6px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.02em;
  line-height: 1;
  padding: 2px 4px;
  border-radius: 5px;
  pointer-events: none;
  z-index: 3;
}

.kb-emoji {
  position: relative;
  z-index: 3;
  line-height: 1;
  filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.45));
  pointer-events: none;
  transition: transform 90ms cubic-bezier(0.22, 1, 0.36, 1);
}

.kb-key-btn[data-pressed='true'] .kb-emoji {
  transform: scale(1.12);
}
`;

function ensureStylesInjected(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = KEYBOW_PAD_CSS;
  document.head.appendChild(style);
}

function getLuminance(rgb: RGB): number {
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

function getUsbIndicatorStyle(rotation: RotationDegrees): React.CSSProperties {
  switch (rotation) {
    case 0:
      return {
        top: -6,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 34,
        height: 10,
        borderRadius: '6px 6px 2px 2px',
      };
    case 90:
      return {
        right: -6,
        top: '50%',
        transform: 'translateY(-50%)',
        width: 10,
        height: 34,
        borderRadius: '2px 6px 6px 2px',
      };
    case 180:
      return {
        bottom: -6,
        left: '50%',
        transform: 'translateX(-50%)',
        width: 34,
        height: 10,
        borderRadius: '2px 2px 6px 6px',
      };
    case 270:
      return {
        left: -6,
        top: '50%',
        transform: 'translateY(-50%)',
        width: 10,
        height: 34,
        borderRadius: '6px 2px 2px 6px',
      };
  }
}

export function KeybowPad({
  leds,
  pressedKeys,
  onKeyDown,
  onKeyUp,
  rotation = 0,
  showKeyHints = false,
  highlightKeys,
  keyEmojis,
  dragPaint = false,
  size = 'md',
  interactive = true,
}: KeybowPadProps) {
  ensureStylesInjected();

  const cfg = SIZE_CONFIG[size];
  const [ripples, setRipples] = useState<RippleBurst[]>([]);
  const nextRippleIdRef = useRef(1);
  const prevPressedRef = useRef<Set<number>>(new Set());
  const isPointerDownRef = useRef(false);
  const activeDragKeyRef = useRef<number | null>(null);
  const ledsRef = useRef<LEDFrame>(leds);
  ledsRef.current = leds;

  const spawnRipple = useCallback((uiIndex: number) => {
    const rgb = ledsRef.current[uiIndex] ?? ([56, 226, 196] as const);
    const isLit = rgb[0] + rgb[1] + rgb[2] > 28;
    const colorCss = isLit
      ? `rgb(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])})`
      : 'rgb(124, 245, 255)';
    const id = nextRippleIdRef.current++;
    setRipples((prev) => [...prev.slice(-14), { id, uiIndex, colorCss }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((item) => item.id !== id));
    }, 480);
  }, []);

  // Spawn ripple whenever any key transitions to pressed (supports physical USB-C keys too!)
  useEffect(() => {
    const prev = prevPressedRef.current;
    pressedKeys.forEach((idx) => {
      if (!prev.has(idx)) {
        spawnRipple(idx);
      }
    });
    prevPressedRef.current = new Set(pressedKeys);
  }, [pressedKeys, spawnRipple]);

  // Global release listener so dragging outside the pad never leaves a key stuck pressed
  useEffect(() => {
    const handleGlobalPointerUp = () => {
      if (!isPointerDownRef.current) return;
      isPointerDownRef.current = false;
      const lastKey = activeDragKeyRef.current;
      activeDragKeyRef.current = null;
      if (lastKey !== null) {
        onKeyUp(lastKey);
      }
    };
    window.addEventListener('pointerup', handleGlobalPointerUp);
    window.addEventListener('pointercancel', handleGlobalPointerUp);
    return () => {
      window.removeEventListener('pointerup', handleGlobalPointerUp);
      window.removeEventListener('pointercancel', handleGlobalPointerUp);
    };
  }, [onKeyUp]);

  const handleKeyPointerDown = useCallback(
    (uiIndex: number, ev: React.PointerEvent<HTMLButtonElement>) => {
      if (!interactive) return;
      ev.preventDefault();
      isPointerDownRef.current = true;
      activeDragKeyRef.current = uiIndex;
      onKeyDown(uiIndex);
    },
    [interactive, onKeyDown],
  );

  const handleKeyPointerEnter = useCallback(
    (uiIndex: number) => {
      if (!interactive || !dragPaint || !isPointerDownRef.current) return;
      if (activeDragKeyRef.current === uiIndex) return;
      if (activeDragKeyRef.current !== null) {
        onKeyUp(activeDragKeyRef.current);
      }
      activeDragKeyRef.current = uiIndex;
      onKeyDown(uiIndex);
    },
    [interactive, dragPaint, onKeyDown, onKeyUp],
  );

  const handleContainerPointerMove = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      if (!interactive || !dragPaint || !isPointerDownRef.current) return;
      if (ev.pointerType === 'mouse') return; // handled cleanly by pointerEnter
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      const btn = target?.closest<HTMLElement>('[data-key-index]');
      if (!btn) return;
      const idx = Number(btn.dataset.keyIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx > 15) return;
      if (activeDragKeyRef.current === idx) return;
      if (activeDragKeyRef.current !== null) {
        onKeyUp(activeDragKeyRef.current);
      }
      activeDragKeyRef.current = idx;
      onKeyDown(idx);
    },
    [interactive, dragPaint, onKeyDown, onKeyUp],
  );

  // Compute subtle chassis ambient glow from average of lit keys
  const ambientGlow = useMemo(() => {
    let r = 0;
    let g = 0;
    let b = 0;
    let litCount = 0;
    for (let i = 0; i < 16; i++) {
      const c = leds[i] ?? ([0, 0, 0] as const);
      if (c[0] + c[1] + c[2] > 18) {
        r += clampByte(c[0]);
        g += clampByte(c[1]);
        b += clampByte(c[2]);
        litCount++;
      }
    }
    if (litCount === 0) return 'none';
    const ar = Math.round(r / litCount);
    const ag = Math.round(g / litCount);
    const ab = Math.round(b / litCount);
    const alpha = Math.min(0.45, 0.14 + (litCount / 16) * 0.28);
    return `0 22px 48px rgba(4, 2, 16, 0.68), 0 0 42px rgba(${ar}, ${ag}, ${ab}, ${alpha.toFixed(2)}), inset 0 2px 1px rgba(255, 255, 255, 0.18)`;
  }, [leds]);

  const usbStyle = getUsbIndicatorStyle(rotation);
  const isVerticalUsb = rotation === 90 || rotation === 270;

  return (
    <div
      className="kb-chassis"
      style={{
        padding: cfg.pad,
        boxShadow: ambientGlow === 'none' ? undefined : ambientGlow,
        touchAction: dragPaint ? 'none' : 'manipulation',
      }}
      onPointerMove={handleContainerPointerMove}
      role="group"
      aria-label="Keybow 2040 4 by 4 luminous keypad"
    >
      {/* Authentic Keybow 2040 USB-C Port Indicator */}
      <div className="kb-usbc" style={usbStyle} title={`USB-C (${rotation}°)`} aria-hidden="true">
        <div
          className="kb-usbc-slot"
          style={{
            width: isVerticalUsb ? 4 : 18,
            height: isVerticalUsb ? 18 : 4,
          }}
        />
      </div>

      {/* Four corner brass standoffs */}
      <span className="kb-screw" style={{ top: 8, left: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ top: 8, right: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ bottom: 8, left: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ bottom: 8, right: 8 }} aria-hidden="true" />

      <div className="kb-well">
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(4, minmax(0, ${cfg.cell}px))`,
            gap: cfg.gap,
          }}
        >
          {Array.from({ length: 16 }, (_, uiIndex) => {
            const rgb = leds[uiIndex] ?? ([0, 0, 0] as const);
            const r = clampByte(rgb[0]);
            const g = clampByte(rgb[1]);
            const b = clampByte(rgb[2]);
            const energy = (r + g + b) / (255 * 3);
            const isLit = energy > 0.03;
            const isPressed = pressedKeys.has(uiIndex);
            const isHighlighted = highlightKeys?.has(uiIndex) ?? false;
            const emoji = keyEmojis?.[uiIndex];
            const lum = getLuminance([r, g, b]);

            // Frosted translucent keycap coloration with hot LED center
            const capBg = isLit
              ? `radial-gradient(circle at 50% 48%, rgba(${Math.min(255, r + 95)}, ${Math.min(255, g + 95)}, ${Math.min(255, b + 95)}, 0.96) 0%, rgba(${r}, ${g}, ${b}, 0.92) 58%, rgba(${Math.round(r * 0.65)}, ${Math.round(g * 0.65)}, ${Math.round(b * 0.65)}, 0.96) 100%)`
              : `radial-gradient(circle at 50% 42%, rgba(235, 238, 255, 0.2) 0%, rgba(168, 174, 214, 0.14) 60%, rgba(72, 74, 114, 0.24) 100%)`;

            const dishBg = isLit
              ? `radial-gradient(circle at 50% 50%, rgba(255, 255, 255, ${(0.24 + energy * 0.28).toFixed(2)}) 0%, rgba(${r}, ${g}, ${b}, 0.14) 75%)`
              : `radial-gradient(circle at 50% 50%, rgba(255, 255, 255, 0.07) 0%, rgba(15, 13, 30, 0.18) 100%)`;

            const glowSpread = isPressed ? 24 : 18;
            const capShadow = isLit
              ? isPressed
                ? `0 1px 2px rgba(0,0,0,0.6), 0 0 ${glowSpread}px rgba(${r}, ${g}, ${b}, 0.88), inset 0 0 12px rgba(255, 255, 255, 0.5)`
                : `0 5px 0 rgba(10, 8, 22, 0.85), 0 8px 16px rgba(0,0,0,0.45), 0 0 ${glowSpread}px rgba(${r}, ${g}, ${b}, ${(0.45 + energy * 0.45).toFixed(2)}), inset 0 1px 1px rgba(255,255,255,0.62)`
              : isPressed
                ? `0 1px 2px rgba(0,0,0,0.7), inset 0 2px 5px rgba(0,0,0,0.45)`
                : `0 5px 0 rgba(10, 8, 22, 0.9), 0 7px 12px rgba(0,0,0,0.45), inset 0 1px 1px rgba(255,255,255,0.22)`;

            const capBorder = isLit
              ? `1.5px solid rgba(${Math.min(255, r + 80)}, ${Math.min(255, g + 80)}, ${Math.min(255, b + 80)}, 0.85)`
              : `1.5px solid rgba(255, 255, 255, 0.16)`;

            const hintColor = isLit && lum > 145 ? 'rgba(18, 16, 36, 0.72)' : 'rgba(248, 247, 255, 0.62)';
            const hintBg = isLit && lum > 145 ? 'rgba(255, 255, 255, 0.35)' : 'rgba(12, 10, 26, 0.35)';

            const keyRipples = ripples.filter((rp) => rp.uiIndex === uiIndex);

            return (
              <button
                key={uiIndex}
                type="button"
                className="kb-key-btn"
                data-key-index={uiIndex}
                data-pressed={isPressed ? 'true' : 'false'}
                data-interactive={interactive ? 'true' : 'false'}
                aria-label={`Key ${uiIndex + 1}${emoji ? ` ${emoji}` : ''}`}
                aria-pressed={isPressed}
                tabIndex={interactive ? 0 : -1}
                style={{
                  width: '100%',
                  aspectRatio: '1 / 1',
                  minWidth: Math.min(cfg.cell, 44),
                  borderRadius: cfg.radius,
                }}
                onPointerDown={(ev) => handleKeyPointerDown(uiIndex, ev)}
                onPointerEnter={() => handleKeyPointerEnter(uiIndex)}
                onKeyDown={(ev) => {
                  if (!interactive) return;
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    if (!ev.repeat) onKeyDown(uiIndex);
                  }
                }}
                onKeyUp={(ev) => {
                  if (!interactive) return;
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onKeyUp(uiIndex);
                  }
                }}
              >
                <div
                  className={`kb-keycap${isHighlighted ? ' kb-key-highlight' : ''}`}
                  style={{
                    borderRadius: cfg.radius,
                    background: capBg,
                    boxShadow: capShadow,
                    border: capBorder,
                  }}
                >
                  <div className="kb-keycap-dish" style={{ background: dishBg }} />
                  <div className="kb-keycap-gloss" />

                  {showKeyHints && (
                    <span
                      className="kb-hint"
                      style={{ color: hintColor, background: hintBg }}
                    >
                      {(KEYBOARD_MAP[uiIndex] ?? '').toUpperCase()}
                    </span>
                  )}

                  {emoji && (
                    <span className="kb-emoji" style={{ fontSize: cfg.emoji }}>
                      {emoji}
                    </span>
                  )}
                </div>

                {keyRipples.map((rp) => (
                  <span
                    key={rp.id}
                    className="kb-ripple"
                    style={{
                      color: rp.colorCss,
                      borderRadius: cfg.radius + 3,
                    }}
                    aria-hidden="true"
                  />
                ))}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
