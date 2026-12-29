import './KeybowPad.css';
import React, { useCallback, useEffect, useRef, useState } from 'react';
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

function getLuminance(rgb: RGB): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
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
  const [ripples, setRipples] = useState<RippleBurst[]>([]);
  const nextRippleIdRef = useRef(1);
  const prevPressedRef = useRef<Set<number>>(new Set());
  const pointerKeys = useRef(new Map<number, number>());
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

  // Two players can hold different keys, or meet on the same key while painting.
  const releasePointer = useCallback(
    (pointerId: number) => {
      const held = pointerKeys.current;
      const key = held.get(pointerId);
      if (key === undefined) return;
      held.delete(pointerId);
      if (![...held.values()].includes(key)) onKeyUp(key);
    },
    [onKeyUp],
  );

  useEffect(() => {
    const release = (event: PointerEvent) => releasePointer(event.pointerId);
    const releaseAll = () => {
      for (const id of pointerKeys.current.keys()) releasePointer(id);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [releasePointer]);

  function pressKey(id: number, key: number) {
    const held = pointerKeys.current;
    if (held.get(id) === key) return;
    releasePointer(id);
    if (![...held.values()].includes(key)) onKeyDown(key);
    held.set(id, key);
  }

  function handleContainerPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!interactive || !dragPaint || !pointerKeys.current.has(event.pointerId)) return;
    // Touch events stay captured by the first key even when a finger slides.
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const button = target?.closest<HTMLElement>('[data-key-index]');
    if (button && event.currentTarget.contains(button)) {
      pressKey(event.pointerId, Number(button.dataset.keyIndex));
    }
  }

  const usbStyle = getUsbIndicatorStyle(rotation);
  const isVerticalUsb = rotation === 90 || rotation === 270;

  return (
    <div
      className="kb-chassis"
      data-size={size}
      style={{ touchAction: dragPaint ? 'none' : 'manipulation' }}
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

      {/* Four corner standoffs */}
      <span className="kb-screw" style={{ top: 8, left: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ top: 8, right: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ bottom: 8, left: 8 }} aria-hidden="true" />
      <span className="kb-screw" style={{ bottom: 8, right: 8 }} aria-hidden="true" />

      <div className="kb-well">
        <div className="kb-grid">
          {Array.from({ length: 16 }, (_, uiIndex) => {
            const rgb = leds[uiIndex] ?? ([0, 0, 0] as const);
            const r = clampByte(rgb[0]);
            const g = clampByte(rgb[1]);
            const b = clampByte(rgb[2]);
            const peak = Math.max(r, g, b);
            const isPressed = pressedKeys.has(uiIndex);
            const isHighlighted = highlightKeys?.has(uiIndex) ?? false;
            const emoji = keyEmojis?.[uiIndex];
            const lum = getLuminance([r, g, b]);

            // Keep dim game backgrounds distinguishable from unlit switches.
            const capBg =
              peak === 0
                ? '#40555b'
                : peak < 100
                  ? `color-mix(in srgb, rgb(${r},${g},${b}) 74%, #718e99)`
                  : `rgb(${r},${g},${b})`;
            const hintColor = lum > 0.18 ? '#040708' : '#fff';
            const keyRipples = ripples.filter((rp) => rp.uiIndex === uiIndex);

            return (
              <button
                key={uiIndex}
                type="button"
                className="kb-key-btn"
                style={{ '--led': capBg } as React.CSSProperties}
                data-lit={peak >= 100}
                data-key-index={uiIndex}
                data-pressed={isPressed ? 'true' : 'false'}
                data-interactive={interactive ? 'true' : 'false'}
                aria-label={`Key ${uiIndex + 1}${emoji ? ` ${emoji}` : ''}`}
                aria-keyshortcuts={KEYBOARD_MAP[uiIndex]}
                aria-pressed={isPressed}
                tabIndex={interactive ? 0 : -1}
                onPointerDown={(ev) => {
                  if (!interactive) return;
                  ev.preventDefault();
                  pressKey(ev.pointerId, uiIndex);
                }}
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
                  style={{ color: hintColor }}
                >
                  {size !== 'sm' && (
                    <span className="kb-index" aria-hidden="true">
                      {String(uiIndex + 1).padStart(2, '0')}
                    </span>
                  )}
                  {showKeyHints && (
                    <span className="kb-hint">{(KEYBOARD_MAP[uiIndex] ?? '').toUpperCase()}</span>
                  )}

                  {emoji && <span className="kb-emoji">{emoji}</span>}
                </div>

                {keyRipples.map((rp) => (
                  <span
                    key={rp.id}
                    className="kb-ripple"
                    style={{
                      color: rp.colorCss,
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
