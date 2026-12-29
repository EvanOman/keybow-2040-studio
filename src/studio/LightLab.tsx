import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eraser,
  FolderOpen,
  PaintBucket,
  Palette,
  Save,
  Sparkles,
  Sun,
  Trash2,
  Zap,
} from 'lucide-react';
import type { SoundEngineAPI } from '../shared/audioTypes';
import {
  clampByte,
  hslToRgb,
  type KeyEvent,
  type LEDFrame,
  makeBlankFrame,
  type MascotMood,
  type RGB,
  rgbToCss,
  safeLoadStorage,
  safeSaveStorage,
} from '../shared/types';
import {
  getPianoKeyColor,
  PIXEL_STAMPS,
  type PianoGlow,
  renderStudioFrame,
  type StampId,
  STUDIO_ANIMATIONS,
  STUDIO_SWATCHES,
  type StudioAnimationId,
  type StudioRipple,
} from './animations';
import './LightLab.css';

export interface LightLabProps {
  leds: LEDFrame;
  pressedKeys: ReadonlySet<number>;
  onFrameChange: (frame: LEDFrame) => void;
  brightness: number;
  onBrightnessChange: (v: number) => void;
  sound: SoundEngineAPI;
  onMascotChange: (mood: MascotMood, badge?: string) => void;
  subscribeKeys: (cb: (ev: KeyEvent) => void) => () => void;
}

type PianoStyle = 'marimba' | 'synth' | 'bell' | 'bass';

interface SavedScene {
  frame: LEDFrame;
  mode: StudioAnimationId;
}

interface CanvasParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rgb: RGB;
  alpha: number;
  decay: number;
  symbol?: string;
}

interface CanvasRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  rgb: RGB;
  alpha: number;
}

const STORAGE_KEY_SCENES = 'keybow_lightlab_scenes_v1';
const STORAGE_KEY_PAINT = 'keybow_lightlab_paint_v1';

const PIANO_INSTRUMENTS: readonly { id: PianoStyle; label: string; icon: string }[] = [
  { id: 'marimba', label: 'Marimba', icon: '🪵' },
  { id: 'synth', label: 'Synth', icon: '⚡' },
  { id: 'bell', label: 'Bells', icon: '🔔' },
  { id: 'bass', label: 'Boing', icon: '🎸' },
];

const STAMP_ORDER: readonly StampId[] = ['heart', 'star', 'rocket', 'smiley', 'crown', 'rainbow'];
const MUSIC_NOTES = ['♪', '♫', '♬', '★'] as const;

function isValidRgb(v: unknown): v is RGB {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function isValidFrame(v: unknown): v is LEDFrame {
  return Array.isArray(v) && v.length === 16 && v.every(isValidRgb);
}

function isValidSceneSlots(v: unknown): v is (SavedScene | null)[] {
  if (!Array.isArray(v) || v.length !== 3) return false;
  return v.every((slot) => {
    if (slot === null) return true;
    if (!slot || typeof slot !== 'object') return false;
    const obj = slot as Record<string, unknown>;
    return isValidFrame(obj.frame) && typeof obj.mode === 'string';
  });
}

function defaultStarterPaint(): LEDFrame {
  return PIXEL_STAMPS.smiley.frame.map((c) => [...c] as unknown as RGB);
}

export function LightLab({
  leds,
  pressedKeys,
  onFrameChange,
  brightness,
  onBrightnessChange,
  sound,
  onMascotChange,
  subscribeKeys,
}: LightLabProps) {
  const [mode, setMode] = useState<StudioAnimationId>('paint');
  const [activeColor, setActiveColor] = useState<RGB>(STUDIO_SWATCHES[0]!.rgb);
  const [speed, setSpeed] = useState<number>(1.0);
  const [pianoStyle, setPianoStyle] = useState<PianoStyle>('marimba');
  const [showMixer, setShowMixer] = useState<boolean>(false);
  const [customHue, setCustomHue] = useState<number>(175);
  const [paintedFrame, setPaintedFrame] = useState<LEDFrame>(() =>
    safeLoadStorage<LEDFrame>(STORAGE_KEY_PAINT, defaultStarterPaint(), isValidFrame),
  );
  const [savedScenes, setSavedScenes] = useState<(SavedScene | null)[]>(() =>
    safeLoadStorage<(SavedScene | null)[]>(STORAGE_KEY_SCENES, [null, null, null], isValidSceneSlots),
  );
  const [savedFlashSlot, setSavedFlashSlot] = useState<number | null>(null);

  const ripplesRef = useRef<StudioRipple[]>([]);
  const nextRippleIdRef = useRef(1);
  const pianoGlowsRef = useRef<Map<number, PianoGlow>>(new Map());

  // Refs synced for rAF loop & key subscription without tearing down listeners
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const activeColorRef = useRef(activeColor);
  activeColorRef.current = activeColor;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const pianoStyleRef = useRef(pianoStyle);
  pianoStyleRef.current = pianoStyle;
  const paintedFrameRef = useRef(paintedFrame);
  paintedFrameRef.current = paintedFrame;
  const pressedKeysRef = useRef(pressedKeys);
  pressedKeysRef.current = pressedKeys;
  const ledsRef = useRef(leds);
  ledsRef.current = leds;
  const onFrameChangeRef = useRef(onFrameChange);
  onFrameChangeRef.current = onFrameChange;

  // Live Sparkle Visualizer Canvas state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<CanvasParticle[]>([]);
  const ringsRef = useRef<CanvasRing[]>([]);

  const spawnVisualizerBurst = useCallback((uiIndex: number, rgb: RGB, musical: boolean) => {
    const canvas = canvasRef.current;
    const width = canvas ? canvas.clientWidth || 640 : 640;
    const height = canvas ? canvas.clientHeight || 156 : 156;
    const col = uiIndex % 4;
    const row = Math.floor(uiIndex / 4);
    const cx = width * (0.16 + (col / 3) * 0.68);
    const cy = height * (0.22 + (row / 3) * 0.56);
    const brightRgb: RGB =
      rgb[0] + rgb[1] + rgb[2] < 30 ? ([124, 245, 255] as const) : rgb;

    ringsRef.current.push({
      x: cx,
      y: cy,
      radius: 10,
      maxRadius: Math.max(85, width * 0.22),
      rgb: brightRgb,
      alpha: 0.95,
    });

    const count = musical ? 14 : 18;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + Math.random() * 0.35;
      const spd = 1.6 + Math.random() * 3.8;
      particlesRef.current.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd - (musical ? 1.5 : 0.4),
        size: musical && i % 3 === 0 ? 18 : 3.5 + Math.random() * 4.5,
        rgb: brightRgb,
        alpha: 1,
        decay: 0.018 + Math.random() * 0.014,
        symbol: musical && i % 3 === 0 ? MUSIC_NOTES[i % MUSIC_NOTES.length] : undefined,
      });
    }
    if (particlesRef.current.length > 220) {
      particlesRef.current = particlesRef.current.slice(-220);
    }
    if (ringsRef.current.length > 24) {
      ringsRef.current = ringsRef.current.slice(-24);
    }
  }, []);

  // Persist painted canvas safely
  useEffect(() => {
    safeSaveStorage(STORAGE_KEY_PAINT, paintedFrame);
  }, [paintedFrame]);

  // Handle physical & virtual key hits via subscribeKeys
  useEffect(() => {
    return subscribeKeys((ev: KeyEvent) => {
      if (!ev.pressed) return;
      const now = performance.now();
      const curMode = modeRef.current;

      if (curMode === 'paint') {
        const paintRgb = activeColorRef.current;
        setPaintedFrame((prev) => {
          const next = prev.slice();
          next[ev.uiIndex] = paintRgb;
          return next;
        });
        const isErasing = paintRgb[0] + paintRgb[1] + paintRgb[2] === 0;
        sound.play(isErasing ? 'pop' : 'tap', ev.uiIndex);
        spawnVisualizerBurst(ev.uiIndex, paintRgb, false);
        onMascotChange(isErasing ? 'happy' : 'excited', isErasing ? '🧽' : '🎨');
        return;
      }

      if (curMode === 'piano') {
        const noteRgb = getPianoKeyColor(ev.uiIndex);
        pianoGlowsRef.current.set(ev.uiIndex, { startTimeMs: now, color: noteRgb });
        sound.playNote(ev.uiIndex, pianoStyleRef.current);
        spawnVisualizerBurst(ev.uiIndex, noteRgb, true);
        onMascotChange('dancing', '🎵');
        return;
      }

      if (curMode === 'ripple') {
        const chosen = activeColorRef.current;
        const rippleRgb =
          chosen[0] + chosen[1] + chosen[2] < 20
            ? hslToRgb((ev.uiIndex * 27 + now * 0.12) % 360, 0.96, 0.56)
            : chosen;
        ripplesRef.current.push({
          id: nextRippleIdRef.current++,
          originIndex: ev.uiIndex,
          startTimeMs: now,
          color: rippleRgb,
        });
        if (ripplesRef.current.length > 12) {
          ripplesRef.current = ripplesRef.current.slice(-12);
        }
        sound.play('boing', ev.uiIndex);
        spawnVisualizerBurst(ev.uiIndex, rippleRgb, false);
        onMascotChange('excited', '💧');
        return;
      }

      // All other animated modes react playfully to every key tap!
      const keyRgb = ledsRef.current[ev.uiIndex] ?? activeColorRef.current;
      ripplesRef.current.push({
        id: nextRippleIdRef.current++,
        originIndex: ev.uiIndex,
        startTimeMs: now,
        color: keyRgb[0] + keyRgb[1] + keyRgb[2] < 20 ? ([255, 214, 52] as const) : keyRgb,
      });
      sound.play(curMode === 'disco' ? 'drum-tom' : 'sparkle', ev.uiIndex);
      spawnVisualizerBurst(ev.uiIndex, keyRgb, curMode === 'disco');
      onMascotChange(curMode === 'disco' ? 'dancing' : 'excited', '✨');
    });
  }, [subscribeKeys, sound, onMascotChange, spawnVisualizerBurst]);

  // Continuous 30fps LED animation driver + 60fps Sparkle Visualizer Canvas
  useEffect(() => {
    let rafId = 0;
    let lastLedEmitMs = 0;

    const tick = (now: number) => {
      // Prune expired ripples
      if (ripplesRef.current.length > 0) {
        const maxAge = 1700 / Math.max(0.35, speedRef.current);
        ripplesRef.current = ripplesRef.current.filter((rp) => now - rp.startTimeMs <= maxAge);
      }

      // Emit LED frames at ~30fps for silky physical USB-C streaming without saturating serial
      if (now - lastLedEmitMs >= 32) {
        lastLedEmitMs = now;
        const nextFrame = renderStudioFrame(
          {
            mode: modeRef.current,
            paintedFrame: paintedFrameRef.current,
            activeColor: activeColorRef.current,
            speed: speedRef.current,
            pressedKeys: pressedKeysRef.current,
            pianoGlows: pianoGlowsRef.current,
          },
          now,
          ripplesRef.current,
        );
        onFrameChangeRef.current(nextFrame);
      }

      // Draw Live Sparkle Visualizer Canvas
      const canvas = canvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = canvas.clientWidth || 640;
        const h = canvas.clientHeight || 156;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);

          // Deep cosmic canvas fade
          ctx.fillStyle = '#0e0b22';
          ctx.fillRect(0, 0, w, h);

          // Mirror all 16 live Keybow LEDs as glowing ambient star-orbs on screen
          const currentLeds = ledsRef.current;
          for (let i = 0; i < 16; i++) {
            const rgb = currentLeds[i] ?? ([0, 0, 0] as const);
            const energy = (rgb[0] + rgb[1] + rgb[2]) / 765;
            const col = i % 4;
            const row = Math.floor(i / 4);
            const ox = w * (0.16 + (col / 3) * 0.68);
            const oy = h * (0.22 + (row / 3) * 0.56);
            const pressedNow = pressedKeysRef.current.has(i);

            if (energy > 0.03) {
              const rad = (pressedNow ? 36 : 22) + energy * 22;
              const grad = ctx.createRadialGradient(ox, oy, 2, ox, oy, rad);
              grad.addColorStop(
                0,
                `rgba(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])}, ${(0.45 + energy * 0.4).toFixed(2)})`,
              );
              grad.addColorStop(1, `rgba(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])}, 0)`);
              ctx.fillStyle = grad;
              ctx.beginPath();
              ctx.arc(ox, oy, rad, 0, Math.PI * 2);
              ctx.fill();
            } else {
              // Subtle sleeping key star dot
              ctx.fillStyle = 'rgba(184, 179, 222, 0.16)';
              ctx.beginPath();
              ctx.arc(ox, oy, 3, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          // Expanding shockwave rings
          const nextRings: CanvasRing[] = [];
          for (const ring of ringsRef.current) {
            ring.radius += 3.6;
            ring.alpha *= 0.93;
            if (ring.alpha > 0.03 && ring.radius < ring.maxRadius) {
              ctx.strokeStyle = `rgba(${clampByte(ring.rgb[0])}, ${clampByte(ring.rgb[1])}, ${clampByte(ring.rgb[2])}, ${ring.alpha.toFixed(2)})`;
              ctx.lineWidth = 3;
              ctx.beginPath();
              ctx.arc(ring.x, ring.y, ring.radius, 0, Math.PI * 2);
              ctx.stroke();
              nextRings.push(ring);
            }
          }
          ringsRef.current = nextRings;

          // Bursting sparkles & floating musical notes
          const nextParticles: CanvasParticle[] = [];
          for (const p of particlesRef.current) {
            p.x += p.vx;
            p.y += p.vy;
            p.vx *= 0.97;
            p.vy = p.vy * 0.97 + (p.symbol ? -0.02 : 0.04);
            p.alpha -= p.decay;
            if (p.alpha > 0.02) {
              const fill = `rgba(${clampByte(p.rgb[0])}, ${clampByte(p.rgb[1])}, ${clampByte(p.rgb[2])}, ${p.alpha.toFixed(2)})`;
              ctx.fillStyle = fill;
              if (p.symbol) {
                ctx.font = `bold ${Math.round(p.size)}px system-ui, sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(p.symbol, p.x, p.y);
              } else {
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.size * p.alpha, 0, Math.PI * 2);
                ctx.fill();
              }
              nextParticles.push(p);
            }
          }
          particlesRef.current = nextParticles;

          ctx.restore();
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handleSelectMode = (nextMode: StudioAnimationId) => {
    setMode(nextMode);
    sound.play('pop');
    const meta = STUDIO_ANIMATIONS.find((m) => m.id === nextMode);
    onMascotChange(nextMode === 'disco' || nextMode === 'piano' ? 'dancing' : 'happy', meta?.icon);
    if (nextMode === 'ripple') {
      // Launch a welcoming center ripple right away so the effect is instantly visible!
      ripplesRef.current.push({
        id: nextRippleIdRef.current++,
        originIndex: 5,
        startTimeMs: performance.now(),
        color:
          activeColor[0] + activeColor[1] + activeColor[2] < 20
            ? ([56, 226, 196] as const)
            : activeColor,
      });
      spawnVisualizerBurst(5, activeColor, false);
    }
  };

  const handlePaintAll = () => {
    const fill = activeColor;
    setMode('paint');
    setPaintedFrame(Array.from({ length: 16 }, () => fill));
    sound.play('sparkle');
    spawnVisualizerBurst(5, fill, false);
    spawnVisualizerBurst(10, fill, false);
    onMascotChange('cheering', '🌈');
  };

  const handleClearAll = () => {
    setMode('paint');
    setPaintedFrame(makeBlankFrame());
    ripplesRef.current = [];
    sound.play('pop');
    onMascotChange('happy', '✨');
  };

  const handleApplyStamp = (stampId: StampId) => {
    const stamp = PIXEL_STAMPS[stampId];
    setMode('paint');
    setPaintedFrame(stamp.frame.map((c) => [...c] as unknown as RGB));
    sound.play('cheer');
    spawnVisualizerBurst(5, [255, 214, 52], false);
    spawnVisualizerBurst(10, [255, 92, 168], false);
    onMascotChange('cheering', stamp.icon);
  };

  const handleSaveSlot = (slotIdx: number) => {
    const snapshot: SavedScene = {
      frame: (mode === 'paint' ? paintedFrame : leds).map((c) => [...c] as unknown as RGB),
      mode,
    };
    setSavedScenes((prev) => {
      const next = prev.slice();
      next[slotIdx] = snapshot;
      safeSaveStorage(STORAGE_KEY_SCENES, next);
      return next;
    });
    setSavedFlashSlot(slotIdx);
    window.setTimeout(() => setSavedFlashSlot((cur) => (cur === slotIdx ? null : cur)), 900);
    sound.play('bell');
    onMascotChange('cheering', '💾');
  };

  const handleLoadSlot = (slotIdx: number) => {
    const scene = savedScenes[slotIdx];
    if (!scene) return;
    setPaintedFrame(scene.frame.map((c) => [...c] as unknown as RGB));
    setMode(scene.mode);
    sound.play('sparkle');
    onMascotChange('excited', '⭐');
  };

  const activeMeta = STUDIO_ANIMATIONS.find((a) => a.id === mode) ?? STUDIO_ANIMATIONS[0]!;

  return (
    <div className="ll-root">
      {/* Live On-Screen Sparkle Visualizer Stage */}
      <div className="ll-visualizer-card" aria-label="Live Light Visualizer">
        <canvas ref={canvasRef} className="ll-visualizer-canvas" />
        <div className="ll-visualizer-pill">
          <span>{activeMeta.icon}</span>
          <span>{activeMeta.label}</span>
        </div>
      </div>

      {/* 8 Visual Icon-First Mode Buttons */}
      <div className="ll-card">
        <div className="ll-mode-grid" role="radiogroup" aria-label="Light Modes">
          {STUDIO_ANIMATIONS.map((anim) => {
            const isActive = mode === anim.id;
            return (
              <button
                key={anim.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                className="ll-mode-btn"
                data-active={isActive ? 'true' : 'false'}
                style={
                  isActive
                    ? {
                        borderColor: anim.accent,
                        boxShadow: `0 0 18px ${anim.accent}55`,
                      }
                    : undefined
                }
                onClick={() => handleSelectMode(anim.id)}
              >
                <span className="ll-mode-icon" aria-hidden="true">
                  {anim.icon}
                </span>
                <span>{anim.label}</span>
              </button>
            );
          })}
        </div>

        {/* Glow Piano Instrument Switcher */}
        {mode === 'piano' && (
          <div className="ll-piano-instruments" role="group" aria-label="Piano Instrument">
            {PIANO_INSTRUMENTS.map((inst) => (
              <button
                key={inst.id}
                type="button"
                className="ll-pill-btn"
                data-active={pianoStyle === inst.id ? 'true' : 'false'}
                onClick={() => {
                  setPianoStyle(inst.id);
                  sound.playNote(5, inst.id);
                }}
              >
                <span>{inst.icon}</span>
                <span>{inst.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Vivid Swatch Palette + Paint All / Clear + Expandable Hue Mixer */}
      <div className="ll-card">
        <div className="ll-swatch-row" role="radiogroup" aria-label="Brush Colors">
          {STUDIO_SWATCHES.map((swatch) => {
            const isSelected =
              activeColor[0] === swatch.rgb[0] &&
              activeColor[1] === swatch.rgb[1] &&
              activeColor[2] === swatch.rgb[2];
            return (
              <button
                key={swatch.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={swatch.name}
                title={swatch.name}
                className="ll-swatch"
                data-active={isSelected ? 'true' : 'false'}
                style={{
                  background: swatch.isEraser
                    ? 'linear-gradient(135deg, #2b2749 0%, #151229 100%)'
                    : rgbToCss(swatch.rgb),
                  boxShadow:
                    !swatch.isEraser && !isSelected
                      ? `0 4px 12px rgba(${swatch.rgb[0]}, ${swatch.rgb[1]}, ${swatch.rgb[2]}, 0.35)`
                      : undefined,
                }}
                onClick={() => {
                  setActiveColor(swatch.rgb);
                  sound.play('tap', 6);
                }}
              >
                {swatch.isEraser && <Eraser size={20} color="#d7d2ff" />}
              </button>
            );
          })}

          <button
            type="button"
            className="ll-swatch"
            aria-label="Custom Rainbow Color"
            aria-expanded={showMixer}
            title="Mix Custom Color"
            style={{
              background:
                'conic-gradient(#ff4878, #ffd24c, #49e67c, #38e2c4, #5c8dff, #c76bff, #ff4878)',
            }}
            onClick={() => {
              setShowMixer((v) => !v);
              sound.play('pop');
            }}
          >
            <Palette size={20} color="#131126" strokeWidth={2.5} />
          </button>
        </div>

        {showMixer && (
          <div className="ll-mixer-box">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: rgbToCss(activeColor),
                  border: '2px solid #fff',
                  flexShrink: 0,
                }}
              />
              <input
                type="range"
                min={0}
                max={359}
                value={customHue}
                aria-label="Rainbow Hue Slider"
                className="ll-hue-slider"
                onChange={(e) => {
                  const h = Number(e.target.value);
                  setCustomHue(h);
                  setActiveColor(hslToRgb(h, 0.96, 0.54));
                }}
              />
            </div>
          </div>
        )}

        <div className="ll-action-row">
          <button type="button" className="ll-action-btn" onClick={handlePaintAll}>
            <PaintBucket size={18} color="#38e2c4" />
            <span>Fill All</span>
          </button>
          <button type="button" className="ll-action-btn" onClick={handleClearAll}>
            <Trash2 size={18} color="#ff5ca8" />
            <span>Clear</span>
          </button>
        </div>

        {/* Brightness & Speed Tactile Sliders */}
        <div className="ll-sliders-grid">
          <label className="ll-slider-panel">
            <Sun
              size={22}
              color="#ffd24c"
              style={{
                transform: `scale(${0.85 + (brightness / 100) * 0.3})`,
                transition: 'transform 120ms ease',
              }}
            />
            <input
              type="range"
              min={5}
              max={100}
              value={brightness}
              aria-label="LED Brightness"
              className="ll-range"
              onChange={(e) => onBrightnessChange(Number(e.target.value))}
            />
            <span className="ll-slider-value">{brightness}%</span>
          </label>

          <label className="ll-slider-panel">
            <Zap size={22} color="#38e2c4" />
            <input
              type="range"
              min={0.3}
              max={2.4}
              step={0.1}
              value={speed}
              aria-label="Animation Speed"
              className="ll-range"
              onChange={(e) => setSpeed(Number(e.target.value))}
            />
            <span className="ll-slider-value">{speed.toFixed(1)}×</span>
          </label>
        </div>
      </div>

      {/* 1-Tap Pixel Stamps + 3 Saved Favorite Scene Slots */}
      <div className="ll-bottom-row">
        <div className="ll-card">
          <div className="ll-section-label">
            <Sparkles size={14} color="#ffd24c" />
            <span>Stamps</span>
          </div>
          <div className="ll-stamp-grid">
            {STAMP_ORDER.map((id) => {
              const st = PIXEL_STAMPS[id];
              return (
                <button
                  key={id}
                  type="button"
                  className="ll-stamp-btn"
                  aria-label={`Stamp ${st.label}`}
                  title={st.label}
                  onClick={() => handleApplyStamp(id)}
                >
                  <span>{st.icon}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="ll-card">
          <div className="ll-section-label">
            <Save size={14} color="#38e2c4" />
            <span>My Favorites</span>
          </div>
          <div className="ll-slots-row">
            {[0, 1, 2].map((slotIdx) => {
              const saved = savedScenes[slotIdx];
              const isFlashing = savedFlashSlot === slotIdx;
              return (
                <div
                  key={slotIdx}
                  className="ll-slot-card"
                  style={
                    isFlashing
                      ? { borderColor: '#49e67c', boxShadow: '0 0 14px rgba(73,230,124,0.45)' }
                      : undefined
                  }
                >
                  <button
                    type="button"
                    className="ll-mini-grid"
                    onClick={() => (saved ? handleLoadSlot(slotIdx) : handleSaveSlot(slotIdx))}
                    aria-label={saved ? `Load Favorite ${slotIdx + 1}` : `Save to Favorite ${slotIdx + 1}`}
                    title={saved ? `Load Favorite ${slotIdx + 1}` : 'Tap to save current lights here!'}
                  >
                    {Array.from({ length: 16 }, (_, k) => {
                      const c = saved?.frame[k] ?? ([22, 19, 44] as const);
                      const isLit = c[0] + c[1] + c[2] > 18;
                      return (
                        <span
                          key={k}
                          className="ll-mini-dot"
                          style={{
                            background: isLit ? rgbToCss(c) : '#211d40',
                          }}
                        />
                      );
                    })}
                  </button>
                  <div className="ll-slot-actions">
                    <button
                      type="button"
                      className="ll-slot-tiny-btn"
                      onClick={() => handleSaveSlot(slotIdx)}
                      aria-label={`Save to Favorite ${slotIdx + 1}`}
                      title="Save current lights here"
                      style={
                        isFlashing
                          ? { background: '#49e67c', color: '#101022', borderColor: '#49e67c', width: 'auto', padding: '0 8px', fontSize: 11, fontWeight: 900 }
                          : undefined
                      }
                    >
                      {isFlashing ? '✓ Saved!' : <Save size={14} />}
                    </button>
                    {saved && (
                      <button
                        type="button"
                        className="ll-slot-tiny-btn"
                        onClick={() => handleLoadSlot(slotIdx)}
                        aria-label={`Open Favorite ${slotIdx + 1}`}
                        title="Load this favorite"
                      >
                        <FolderOpen size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
