import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Check,
  Drum,
  Eraser,
  Guitar,
  FolderOpen,
  PaintBucket,
  Palette,
  Save,
  Plus,
  Star,
  Stamp,
  Sun,
  Trash2,
  Zap,
} from 'lucide-react';
import { KEYBOARD_MAP } from '../shared/protocol';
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

const PIANO_INSTRUMENTS = [
  { id: 'marimba', label: 'Marimba', Icon: Drum },
  { id: 'synth', label: 'Synth', Icon: Zap },
  { id: 'bell', label: 'Bells', Icon: Bell },
  { id: 'bass', label: 'Boing', Icon: Guitar },
] as const;

const PICTURES = {
  paint: (
    <>
      <path d="M8 24 28 4l8 8-20 20-12 4Z" fill="#ff592d" />
      <path d="m8 24 8 8-12 4Z" fill="white" />
      <path d="m22 10 8 8M6 31l3 3" />
    </>
  ),
  ripple: (
    <>
      <ellipse cx="20" cy="30" rx="17" ry="6" fill="#9eefff" />
      <path d="M20 3Q10 16 10 20a10 10 0 0 0 20 0Q30 16 20 3Z" fill="#4aa9ff" />
      <path d="M15 21q0-2 2-5" stroke="white" />
    </>
  ),
  piano: (
    <>
      <rect x="2" y="6" width="36" height="28" rx="4" fill="white" />
      <path d="M14 8v25M26 8v25" />
      <path d="M11 6h6v16h-6zM23 6h6v16h-6z" fill="currentColor" />
    </>
  ),
  rainbow: (
    <>
      <path d="M3 30a17 20 0 0 1 34 0Z" fill="#ff695c" />
      <path d="M9 30a11 14 0 0 1 22 0Z" fill="#ffcf34" />
      <path d="M15 30a5 8 0 0 1 10 0Z" fill="#82e7f4" />
    </>
  ),
  fireflies: (
    <>
      <path d="M14 3Q16 15 26 18Q16 21 14 33Q12 21 2 18Q12 15 14 3Z" fill="#ffcf34" />
      <path d="M31 2l2 5 5 2-5 2-2 5-2-5-5-2 5-2ZM29 21l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" fill="#9ced73" />
    </>
  ),
  breathe: (
    <>
      <circle cx="20" cy="20" r="10" fill="#44e2f0" />
      <path d="M20 1 15 6m5-5 5 5M20 39l-5-5m5 5 5-5M1 20l5-5m-5 5 5 5M39 20l-5-5m5 5-5 5" />
    </>
  ),
  chase: (
    <>
      <path d="M3 7h8l10 13-10 13H3l10-13Z" fill="#44e2f0" />
      <path d="M19 7h8l10 13-10 13h-8l10-13Z" fill="#ff592d" />
    </>
  ),
  disco: (
    <>
      <circle cx="20" cy="20" r="17" fill="#79dfff" />
      <path d="M5 13h30v14H5Z" fill="#ff9a8a" />
      <ellipse cx="20" cy="20" rx="7" ry="17" fill="#ffcf34" />
      <path d="M6 13h28M6 27h28M3 20h34" />
    </>
  ),
  heart: <path d="M20 36Q2 22 2 14C2 3 15 2 20 11C25 2 38 3 38 14Q38 22 20 36Z" fill="#ff595a" />,
  star: <path d="M20 2l5 12 13 1-10 9 3 13-11-7-11 7 3-13-10-9 13-1Z" fill="#ffcf34" />,
  rocket: (
    <>
      <path d="M11 24l-8-2 7-8 7 1M16 29l2 8 8-7-1-7M11 28l-4 5" fill="#ff6550" />
      <path d="M11 22Q21 3 36 4Q37 19 18 29Z" fill="#8adaff" />
      <circle cx="26" cy="14" r="4" fill="white" />
    </>
  ),
  smiley: (
    <>
      <circle cx="20" cy="20" r="17" fill="#ffcf34" />
      <path d="M14 13v4M26 13v4M11 23q9 14 18 0" />
    </>
  ),
  crown: (
    <>
      <path d="M6 32L2 9l11 9 7-13 7 13 11-9-4 23Z" fill="#ffbd24" />
      <path d="M6 27h28" />
      <circle cx="20" cy="21" r="3" fill="#ff6251" />
    </>
  ),
};

function PatchIcon({ id }: { id: StudioAnimationId | StampId }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 40 40"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {PICTURES[id]}
    </svg>
  );
}

// The four banks read left to right in the same order as the physical rows.
function meterCenter(index: number, width: number) {
  const pitch = width / 17.5;
  return Math.round((index + 0.5 + Math.floor(index / 4) * 0.5) * pitch);
}

function drawMeter(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: LEDFrame,
  pressed: ReadonlySet<number>,
) {
  const barWidth = Math.floor(width / 22);
  const step = Math.floor((height - 20) / 8);
  ctx.clearRect(0, 0, width, height);
  ctx.font = 'bold 12px ui-monospace, monospace';
  ctx.textAlign = 'center';
  frame.forEach((rgb, i) => {
    const x = meterCenter(i, width);
    const active = pressed.has(i);
    const [r, g, b] = rgb;
    const levels = active ? 8 : Math.round(8 * Math.sqrt((r + g + b) / 765));
    // Height conveys intensity. Preserve the hue of quiet piano notes against the dark display.
    const gain = 255 / Math.max(1, r, g, b);
    const color = rgbToCss([r * gain, g * gain, b * gain]);
    for (let j = 0; j < 8; j++) {
      ctx.fillStyle = active && j === 7 ? 'white' : j < levels ? color : '#334249';
      ctx.fillRect(x - Math.floor(barWidth / 2), height - 17 - step * (j + 1), barWidth, step - 1);
    }
    ctx.fillStyle = active ? 'white' : '#bfd0d4';
    ctx.fillText(KEYBOARD_MAP[i].toUpperCase(), x, height - 2);
  });
}

function PatchPreview({ frame }: { frame: LEDFrame }) {
  return (
    <span className="ll-preview" aria-hidden="true">
      {frame.map((c, k) => (
        <span
          key={k}
          className="ll-mini-dot"
          style={{ background: c[0] + c[1] + c[2] > 18 ? rgbToCss(c) : '#405661' }}
        />
      ))}
    </span>
  );
}

const STAMP_ORDER: readonly StampId[] = ['heart', 'star', 'rocket', 'smiley', 'crown', 'rainbow'];
const MUSIC_NOTES = ['♪', '♫', '♬', '★'] as const;

function isValidRgb(v: unknown): v is RGB {
  return (
    Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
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
  return PIXEL_STAMPS.rainbow.frame.slice();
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
  const flashTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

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

  // Live LED meter and key hit effects
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<CanvasParticle[]>([]);
  const ringsRef = useRef<CanvasRing[]>([]);

  const spawnVisualizerBurst = useCallback((uiIndex: number, rgb: RGB, musical: boolean) => {
    const canvas = canvasRef.current;
    const width = canvas ? canvas.clientWidth || 640 : 640;
    const height = canvas ? canvas.clientHeight || 156 : 156;
    const cx = meterCenter(uiIndex, width);
    const cy = height * 0.5;
    const brightRgb: RGB = rgb[0] + rgb[1] + rgb[2] < 30 ? ([124, 245, 255] as const) : rgb;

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
        onMascotChange(
          isErasing ? 'happy' : 'excited',
          isErasing ? 'Erased' : `Key ${ev.uiIndex + 1} · RGB ${paintRgb.join(' / ')}`,
        );
        return;
      }

      if (curMode === 'piano') {
        const noteRgb = getPianoKeyColor(ev.uiIndex);
        pianoGlowsRef.current.set(ev.uiIndex, { startTimeMs: now, color: noteRgb });
        sound.playNote(ev.uiIndex, pianoStyleRef.current);
        spawnVisualizerBurst(ev.uiIndex, noteRgb, true);
        onMascotChange('dancing', `Key ${ev.uiIndex + 1} · ${pianoStyleRef.current}`);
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
        onMascotChange('excited', `Ripple · Key ${ev.uiIndex + 1}`);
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
      onMascotChange(curMode === 'disco' ? 'dancing' : 'excited', `Key ${ev.uiIndex + 1}`);
    });
  }, [subscribeKeys, sound, onMascotChange, spawnVisualizerBurst]);

  // Continuous 30fps LED animation driver + 60fps meter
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

      // Draw the latest emitted colors and current key hits.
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

          drawMeter(ctx, w, h, ledsRef.current, pressedKeysRef.current);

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
    onMascotChange(nextMode === 'disco' || nextMode === 'piano' ? 'dancing' : 'happy', meta?.label);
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
    onMascotChange('cheering', 'All keys filled');
  };

  const handleClearAll = () => {
    setMode('paint');
    setPaintedFrame(makeBlankFrame());
    ripplesRef.current = [];
    sound.play('pop');
    onMascotChange('happy', 'Cleared');
  };

  const handleApplyStamp = (stampId: StampId) => {
    const stamp = PIXEL_STAMPS[stampId];
    setMode('paint');
    setPaintedFrame(stamp.frame.map((c) => [...c] as unknown as RGB));
    sound.play('cheer');
    spawnVisualizerBurst(5, [255, 214, 52], false);
    spawnVisualizerBurst(10, [255, 92, 168], false);
    onMascotChange('cheering', stamp.label);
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
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setSavedFlashSlot(null), 1600);
    sound.play('bell');
    onMascotChange('cheering', `Favorite ${slotIdx + 1} saved`);
  };

  const handleLoadSlot = (slotIdx: number) => {
    const scene = savedScenes[slotIdx];
    if (!scene) return;
    setPaintedFrame(scene.frame.map((c) => [...c] as unknown as RGB));
    setMode(scene.mode);
    sound.play('sparkle');
    onMascotChange('excited', `Favorite ${slotIdx + 1} loaded`);
  };

  return (
    <div className="ll-root">
      <header className="ll-screen">
        <PatchPreview frame={leds} />
        <div className="ll-title">
          <h2>Light Lab</h2>
          <span>{STUDIO_ANIMATIONS.find((anim) => anim.id === mode)?.label}</span>
        </div>
        <canvas ref={canvasRef} className="ll-visualizer-canvas" aria-label="Live LED colors by key" />
      </header>
      <div className="ll-mode-grid" role="radiogroup" aria-label="Light Modes">
        {STUDIO_ANIMATIONS.map((anim) => (
          <button
            key={anim.id}
            type="button"
            role="radio"
            aria-checked={mode === anim.id}
            className="ll-mode-btn"
            onClick={() => handleSelectMode(anim.id)}
          >
            <PatchIcon id={anim.id} />
            <span>{anim.label}</span>
          </button>
        ))}
      </div>

      {mode === 'piano' && (
        <div className="ll-piano-instruments" role="group" aria-label="Piano Instrument">
          {PIANO_INSTRUMENTS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={pianoStyle === id}
              className="ll-pill-btn"
              onClick={() => {
                setPianoStyle(id);
                sound.playNote(5, id);
              }}
            >
              <Icon size={20} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="ll-swatch-row" role="radiogroup" aria-label="Brush Colors">
        {STUDIO_SWATCHES.map((swatch) => {
          const selected = swatch.rgb.every((channel, i) => activeColor[i] === channel);
          return (
            <button
              key={swatch.id}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={swatch.name}
              title={swatch.name}
              className="ll-swatch"
              onClick={() => {
                setActiveColor(swatch.rgb);
                sound.play('tap', 6);
              }}
            >
              {swatch.isEraser ? (
                <Eraser size={25} />
              ) : (
                <span className="ll-cap" style={{ background: rgbToCss(swatch.rgb) }}>
                  {selected && <Check strokeWidth={3.5} size={24} />}
                </span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          className="ll-swatch"
          aria-label="Custom Rainbow Color"
          aria-expanded={showMixer}
          title="Mix Custom Color"
          onClick={() => {
            setShowMixer((v) => !v);
            sound.play('pop');
          }}
        >
          <Palette size={25} fill={rgbToCss(activeColor)} />
        </button>
      </div>
      {showMixer && (
        <div className="ll-mixer-box">
          <div aria-hidden="true">
            {Array.from({ length: 24 }, (_, i) => (
              <span key={i} style={{ background: rgbToCss(hslToRgb(i * 15, 0.96, 0.54)) }} />
            ))}
          </div>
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
      )}

      <div className="ll-tools">
        <button type="button" className="ll-action-btn" onClick={handlePaintAll}>
          <PaintBucket size={23} fill={rgbToCss(activeColor)} />
          <span>Fill All</span>
        </button>
        <button type="button" className="ll-action-btn" onClick={handleClearAll}>
          <Trash2 size={22} />
          <span>Clear</span>
        </button>
        <label className="ll-slider-panel">
          <Sun
            size={22}
            fill="#ffcf34"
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
          <Zap size={22} fill="#ff8e4e" />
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

      <div className="ll-bottom-row">
        <section className="ll-stamps">
          <h3>
            <Stamp size={20} /> Stamps
          </h3>
          <div className="ll-stamp-grid">
            {STAMP_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                className="ll-stamp-btn"
                aria-label={`Stamp ${PIXEL_STAMPS[id].label}`}
                title={PIXEL_STAMPS[id].label}
                onClick={() => handleApplyStamp(id)}
              >
                <PatchIcon id={id} />
              </button>
            ))}
          </div>
        </section>

        <section className="ll-favorites">
          <h3>
            <Star size={20} fill="#ffcf34" /> Favorites
            <span role="status">{savedFlashSlot !== null && 'Saved!'}</span>
          </h3>
          <div className="ll-slots-row">
            {savedScenes.map((saved, slotIdx) => {
              const saveLabel = `Save to Favorite ${slotIdx + 1}`;
              const loadLabel = `Load Favorite ${slotIdx + 1}`;
              const flashing = savedFlashSlot === slotIdx;
              return (
                <div key={slotIdx} className="ll-slot-card" data-saved={flashing}>
                  <button
                    type="button"
                    className="ll-mini-grid"
                    onClick={() => (saved ? handleLoadSlot(slotIdx) : handleSaveSlot(slotIdx))}
                    aria-label={saved ? loadLabel : saveLabel}
                    title={saved ? loadLabel : saveLabel}
                  >
                    {saved ? <PatchPreview frame={saved.frame} /> : <Plus size={32} strokeWidth={3} />}
                  </button>
                  {saved && (
                    <div className="ll-slot-actions">
                      <button
                        type="button"
                        className="ll-slot-tiny-btn"
                        onClick={() => handleSaveSlot(slotIdx)}
                        aria-label={saveLabel}
                        title={saveLabel}
                      >
                        {flashing ? <Check size={20} /> : <Save size={18} />}
                      </button>
                      <button
                        type="button"
                        className="ll-slot-tiny-btn"
                        onClick={() => handleLoadSlot(slotIdx)}
                        aria-label={`Open Favorite ${slotIdx + 1}`}
                        title={loadLabel}
                      >
                        <FolderOpen size={18} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
