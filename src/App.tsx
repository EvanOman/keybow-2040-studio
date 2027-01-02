import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Gamepad2,
  Home,
  Pointer,
  ArrowUpRight,
  Keyboard,
  Lightbulb,
  Moon,
  Plug,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { soundEngine } from './audio';
import { MagicBlocks } from './blocks';
import { DoorArt } from './components/DoorArt';
import { BeepMascot } from './components/BeepMascot';
import { ConfettiCanvas, type ConfettiCanvasHandle } from './components/ConfettiCanvas';
import { KeybowPad } from './components/KeybowPad';
import { ARCADE_GAMES, ArcadeHub } from './games';
import {
  ChaosMockTransport,
  ConnectionDrawer,
  resolveDefaultBridgeWsUrl,
  WebSerialTransport,
  WsBridgeTransport,
} from './hardware';
import {
  encodeHwFrameHex,
  hwIndexToUiIndex,
  KEYBOARD_KEY_TO_UI,
  type KeybowTransport,
  rotationForTopLeftHwKey,
  uiFrameToHwFrame,
  uiIndexToHwIndex,
  VirtualKeybowTransport,
} from './shared/protocol';
import type { GameRuntimeAPI } from './shared/gameTypes';
import {
  type ConnectionSnapshot,
  hslToRgb,
  type KeyEvent,
  type LEDFrame,
  makeBlankFrame,
  type MascotMood,
  type RGB,
  type RotationDegrees,
  safeLoadStorage,
  safeSaveStorage,
  type StudioMode,
} from './shared/types';
import { LightLab } from './studio';

type StudioTheme = 'light' | 'dark';
const DARK_SCHEME = '(prefers-color-scheme: dark)';

type StudioRoute =
  | { mode: Exclude<StudioMode, 'arcade'> }
  | { mode: 'arcade'; gameId: string | null };

function readStudioRoute(): StudioRoute {
  const [mode, gameId] = window.location.hash.slice(1).split('/');
  if (mode === 'arcade') {
    return { mode, gameId: ARCADE_GAMES.some((game) => game.id === gameId) ? gameId : null };
  }
  return { mode: mode === 'lights' || mode === 'blocks' ? mode : 'home' };
}

interface StudioPrefs {
  rotation: RotationDegrees;
  brightness: number;
  muted: boolean;
  showKeyHints: boolean;
  theme?: StudioTheme;
}

// Leave time for the physical board to scan keys between full LED updates.
const PHYSICAL_FRAME_INTERVAL_MS = 84;

const PREFS_STORAGE_KEY = 'keybow_studio_prefs_v1';

const VOICES = ['marimba', 'synth', 'bell', 'bass'] as const;
const KEY_COLORS: RGB[] = [
  [255, 79, 42],
  [255, 154, 47],
  [255, 217, 57],
  [184, 247, 44],
  [57, 236, 121],
  [31, 228, 209],
  [67, 202, 255],
  [89, 140, 255],
  [255, 98, 127],
];

const DEFAULT_PREFS: StudioPrefs = {
  rotation: 0,
  brightness: 90,
  muted: false,
  showKeyHints: false,
};

function isValidPrefs(val: unknown): val is StudioPrefs {
  if (!val || typeof val !== 'object') return false;
  const o = val as Record<string, unknown>;
  const validRot = o.rotation === 0 || o.rotation === 90 || o.rotation === 180 || o.rotation === 270;
  const validBright = typeof o.brightness === 'number' && Number.isFinite(o.brightness);
  const validMuted = typeof o.muted === 'boolean';
  const validHints = typeof o.showKeyHints === 'boolean';
  const validTheme = o.theme === undefined || o.theme === 'light' || o.theme === 'dark';
  return validRot && validBright && validMuted && validHints && validTheme;
}

export function App() {
  const initialPrefs = useMemo(
    () => safeLoadStorage<StudioPrefs>(PREFS_STORAGE_KEY, DEFAULT_PREFS, isValidPrefs),
    [],
  );

  const [route, setRoute] = useState(readStudioRoute);
  const mode = route.mode;
  const activeGameId = route.mode === 'arcade' ? route.gameId : null;
  const [themeOverride, setThemeOverride] = useState(initialPrefs.theme);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(DARK_SCHEME).matches);
  const theme = themeOverride ?? (systemDark ? 'dark' : 'light');
  const [rotation, setRotation] = useState<RotationDegrees>(initialPrefs.rotation);
  const [brightness, setBrightness] = useState<number>(
    Math.max(10, Math.min(100, initialPrefs.brightness)),
  );
  const [muted, setMuted] = useState<boolean>(initialPrefs.muted);
  const [showKeyHints, setShowKeyHints] = useState<boolean>(initialPrefs.showKeyHints);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [calibrating, setCalibrating] = useState<boolean>(false);

  const [leds, setLeds] = useState<LEDFrame>(() => makeBlankFrame());
  const [pressedKeys, setPressedKeys] = useState<Set<number>>(() => new Set());
  const [mascotMood, setMascotMood] = useState<MascotMood>('happy');
  const [mascotBadge, setMascotBadge] = useState<string | undefined>('✨');
  const [mascotAccent, setMascotAccent] = useState<RGB>([255, 89, 47]);
  const [voice, setVoice] = useState<(typeof VOICES)[number]>('marimba');
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const [note, setNote] = useState<{ keyIndex: number; serial: number }>();
  const [disconnectNotice, setDisconnectNotice] = useState<string | null>(null);

  const confettiRef = useRef<ConfettiCanvasHandle | null>(null);
  const ledsRef = useRef<LEDFrame>(leds);
  ledsRef.current = leds;
  const pressedRef = useRef<Set<number>>(pressedKeys);
  const heldKeysRef = useRef(new Map<KeyEvent['source'], Map<number, number>>());
  const rotationRef = useRef<RotationDegrees>(rotation);
  rotationRef.current = rotation;
  const brightnessRef = useRef<number>(brightness);
  brightnessRef.current = brightness;
  const calibratingRef = useRef<boolean>(calibrating);
  calibratingRef.current = calibrating;
  const modeRef = useRef<StudioMode>(mode);
  modeRef.current = mode;

  const keySubscribersRef = useRef<Set<(ev: KeyEvent) => void>>(new Set());
  const lastSentHexRef = useRef<string>('');
  const homeRippleRef = useRef<{ uiIndex: number; startMs: number; hue: number } | null>(null);

  // Active transport instance
  const transportRef = useRef<KeybowTransport>(new VirtualKeybowTransport());
  const chaosRef = useRef<ChaosMockTransport | null>(null);
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(() => transportRef.current.getSnapshot());
  const physicalPadConnected = snapshot.state === 'connected' && !snapshot.isSimulated;

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (themeOverride) return;
    const media = window.matchMedia(DARK_SCHEME);
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [themeOverride]);

  useEffect(() => {
    const restoreRoute = () => setRoute(readStudioRoute());
    window.addEventListener('popstate', restoreRoute);
    return () => window.removeEventListener('popstate', restoreRoute);
  }, []);

  const navigate = useCallback((next: StudioRoute, replace = false) => {
    const url = new URL(window.location.href);
    const gameId = next.mode === 'arcade' ? next.gameId : null;
    url.hash = gameId ? `arcade/${gameId}` : next.mode === 'home' ? '' : next.mode;
    if (url.href !== window.location.href) {
      const state = gameId ? { fromArcadeIndex: true } : null;
      if (replace) window.history.replaceState(state, '', url);
      else window.history.pushState(state, '', url);
      window.scrollTo(0, 0);
    }
    setRoute(next);
  }, []);

  // Persist user preferences safely
  useEffect(() => {
    soundEngine.setMuted(muted);
    safeSaveStorage<StudioPrefs>(PREFS_STORAGE_KEY, {
      rotation,
      brightness,
      muted,
      showKeyHints,
      theme: themeOverride,
    });
  }, [rotation, brightness, muted, showKeyHints, themeOverride]);

  // Push LED frame to active hardware transport (deduped)
  const syncFrameToHardware = useCallback((uiFrame: LEDFrame, force = false) => {
    const hwFrame = uiFrameToHwFrame(uiFrame, rotationRef.current, brightnessRef.current);
    const hex = encodeHwFrameHex(hwFrame);
    if (!force && hex === lastSentHexRef.current) return;
    lastSentHexRef.current = hex;
    void transportRef.current.sendFrame(hwFrame).catch(() => {
      // Transport handles disconnect state; UI stays responsive
    });
  }, []);

  const applyFrame = useCallback(
    (nextFrame: LEDFrame) => {
      ledsRef.current = nextFrame;
      setLeds(nextFrame);
      syncFrameToHardware(nextFrame);
    },
    [syncFrameToHardware],
  );

  // Re-sync frame when rotation or brightness changes
  useEffect(() => {
    syncFrameToHardware(ledsRef.current, true);
    void transportRef.current.sendBrightness(brightness).catch(() => {});
  }, [rotation, brightness, syncFrameToHardware]);

  const setMascot = useCallback((mood: MascotMood, bubble?: string) => {
    setMascotMood(mood);
    setMascotBadge(bubble);
  }, []);

  const triggerConfetti = useCallback((originX?: number, originY?: number) => {
    confettiRef.current?.burst(originX, originY, 54);
  }, []);

  // Dispatch unified key events from hardware, screen clicks, or Mac keyboard
  const dispatchKeyEvent = useCallback(
    (uiIndex: number, hwIndex: number, pressed: boolean, source: KeyEvent['source']) => {
      if (uiIndex < 0 || uiIndex > 15) return;
      const physical = source === 'hardware' || source === 'mock';
      const key = physical ? hwIndex : uiIndex;
      const held = heldKeysRef.current.get(source) ?? new Map<number, number>();
      const heldUiIndex = held.get(key);
      if (pressed === (heldUiIndex !== undefined)) return;
      soundEngine.unlock();

      if (calibratingRef.current && pressed && physical) {
        const detected = rotationForTopLeftHwKey(hwIndex);
        if (detected !== null) {
          rotationRef.current = detected;
          calibratingRef.current = false;
          setRotation(detected);
          setCalibrating(false);
          soundEngine.play('sparkle');
          setMascot('cheering', '🧭');
          triggerConfetti();
        } else {
          soundEngine.play('boing');
          setMascot('thinking', '↖️');
        }
        return;
      }

      if (pressed) {
        held.set(key, uiIndex);
        heldKeysRef.current.set(source, held);
      } else {
        held.delete(key);
        uiIndex = heldUiIndex!;
      }

      const next = new Set<number>();
      for (const keys of heldKeysRef.current.values()) {
        for (const index of keys.values()) next.add(index);
      }
      if (pressedRef.current.has(uiIndex) === next.has(uiIndex)) return;
      pressedRef.current = next;
      setPressedKeys(next);

      const ev: KeyEvent = {
        uiIndex,
        hwIndex,
        pressed,
        timestampMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
        source,
      };

      // Front Door interactive joy: every tap makes rainbow ripples, plays a chime, and delights Beep!
      if (modeRef.current === 'home' && pressed) {
        const hue = (uiIndex * 24 + 15) % 360;
        const rgb = ledsRef.current[uiIndex];
        homeRippleRef.current = {
          uiIndex,
          startMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          hue,
        };
        setNote((previous) => ({ keyIndex: uiIndex, serial: (previous?.serial ?? 0) + 1 }));
        setMascotAccent(rgb);
        setMascotMood('excited');
        soundEngine.playNote(uiIndex, voiceRef.current);
      }

      for (const cb of keySubscribersRef.current) {
        cb(ev);
      }
    },
    [setMascot, triggerConfetti],
  );

  const releaseKeys = useCallback((source: KeyEvent['source']) => {
    for (const [key, ui] of heldKeysRef.current.get(source) ?? []) {
      const hw = source === 'hardware' || source === 'mock'
        ? key
        : uiIndexToHwIndex(ui, rotationRef.current);
      dispatchKeyEvent(ui, hw, false, source);
    }
  }, [dispatchKeyEvent]);

  // Swap active hardware transport cleanly
  const attachTransport = useCallback(
    async (next: KeybowTransport, chaosInstance: ChaosMockTransport | null = null) => {
      const prev = transportRef.current;
      transportRef.current = next;
      chaosRef.current = chaosInstance;
      lastSentHexRef.current = '';
      releaseKeys('hardware');
      releaseKeys('mock');

      try {
        await prev.disconnect();
      } catch {
        // Ignore cleanup errors
      }

      const offKey = next.onKey((hwIndex, pressed) => {
        if (transportRef.current !== next) return;
        const ui = hwIndexToUiIndex(hwIndex, rotationRef.current);
        const src: KeyEvent['source'] =
          next.kind === 'webserial' || next.kind === 'bridge-ws' ? 'hardware' : 'mock';
        dispatchKeyEvent(ui, hwIndex, pressed, src);
      });

      const offStatus = next.onStatus((nextSnap) => {
        if (transportRef.current !== next) return;
        if (nextSnap.state !== 'connected') {
          releaseKeys('hardware');
          releaseKeys('mock');
        }
        setSnapshot(nextSnap);
        if (nextSnap.state === 'error' || nextSnap.state === 'reconnecting') {
          setDisconnectNotice(nextSnap.lastError || 'Keybow unplugged — still playable on screen!');
        } else if (nextSnap.state === 'connected') {
          setDisconnectNotice(null);
          syncFrameToHardware(ledsRef.current, true);
        }
      });

      setSnapshot(next.getSnapshot());
      try {
        await next.connect();
        setSnapshot(next.getSnapshot());
        syncFrameToHardware(ledsRef.current, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not connect to Keybow';
        setDisconnectNotice(msg);
        setSnapshot({
          ...next.getSnapshot(),
          state: 'error',
          lastError: msg,
        });
      }

      return () => {
        offKey();
        offStatus();
      };
    },
    [dispatchKeyEvent, releaseKeys, syncFrameToHardware],
  );

  // Keep cleanup handle for active transport subscriptions
  const transportCleanupRef = useRef<(() => void) | null>(null);

  const switchTransport = useCallback(
    async (next: KeybowTransport, chaosInstance: ChaosMockTransport | null = null) => {
      transportCleanupRef.current?.();
      transportCleanupRef.current = await attachTransport(next, chaosInstance);
    },
    [attachTransport],
  );

  // Initialize default transport (auto-connect Mac local bridge if ?bridge=1 is present)
  useEffect(() => {
    let active = true;
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const autoBridge = params?.get('bridge') === '1';
    const initial = autoBridge
      ? new WsBridgeTransport({ url: resolveDefaultBridgeWsUrl() })
      : new VirtualKeybowTransport();

    void attachTransport(initial, null).then((cleanup) => {
      if (active) {
        transportCleanupRef.current = cleanup;
      } else {
        cleanup();
      }
    });

    return () => {
      active = false;
      transportCleanupRef.current?.();
    };
  }, [attachTransport]);

  // Global physical keyboard shortcuts (1234 / QWER / ASDF / ZXCV)
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isEditable(e.target)) return;
      const ui = KEYBOARD_KEY_TO_UI[e.key.toLowerCase()];
      if (ui === undefined) return;
      const hw = uiIndexToHwIndex(ui, rotationRef.current);
      dispatchKeyEvent(ui, hw, true, 'keyboard');
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const ui = KEYBOARD_KEY_TO_UI[e.key.toLowerCase()];
      if (ui === undefined) return;
      const hw = uiIndexToHwIndex(ui, rotationRef.current);
      dispatchKeyEvent(ui, hw, false, 'keyboard');
    };

    const onBlur = () => releaseKeys('keyboard');
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [dispatchKeyEvent, releaseKeys]);

  // Front Door live ambient rainbow + tap ripple animation
  useEffect(() => {
    if (mode !== 'home') return;
    let frameId = 0;
    let lastTick = 0;

    const animate = (now: number) => {
      frameId = requestAnimationFrame(animate);
      if (now - lastTick < (physicalPadConnected ? PHYSICAL_FRAME_INTERVAL_MS : 55)) return;
      lastTick = now;

      const next = makeBlankFrame();
      const ripple = homeRippleRef.current;
      const rippleAge = ripple ? (now - ripple.startMs) / 1000 : 99;
      const rRow = ripple ? Math.floor(ripple.uiIndex / 4) : 0;
      const rCol = ripple ? ripple.uiIndex % 4 : 0;

      for (let i = 0; i < 16; i++) {
        const row = Math.floor(i / 4);
        const col = i % 4;
        const phase = now / 2300 + row * 2 + col;
        const base = Math.floor(phase);
        const a = KEY_COLORS[base % KEY_COLORS.length];
        const b = KEY_COLORS[(base + 1) % KEY_COLORS.length];
        const mix = (1 - Math.cos((phase - base) * Math.PI)) / 2;
        const channel = (c: number) => Math.round(a[c] + (b[c] - a[c]) * mix);
        let rgb: RGB = [channel(0), channel(1), channel(2)];

        if (ripple && rippleAge < 0.85) {
          const dist = Math.hypot(row - rRow, col - rCol);
          const waveFront = rippleAge * 6.5;
          const intensity = Math.max(0, 1 - Math.abs(dist - waveFront) * 1.15);
          if (intensity > 0.08) {
            const burst = hslToRgb((ripple.hue + dist * 18) % 360, 1, 0.55 + intensity * 0.28);
            rgb = [
              Math.round(rgb[0] * (1 - intensity) + burst[0] * intensity),
              Math.round(rgb[1] * (1 - intensity) + burst[1] * intensity),
              Math.round(rgb[2] * (1 - intensity) + burst[2] * intensity),
            ] as const;
          }
        }
        next[i] = rgb;
      }

      if (ripple && rippleAge >= 0.85) {
        homeRippleRef.current = null;
        setMascotMood('happy');
      }

      applyFrame(next);
    };

    frameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frameId);
  }, [mode, applyFrame, physicalPadConnected]);

  const subscribeKeys = useCallback((handler: (ev: KeyEvent) => void) => {
    keySubscribersRef.current.add(handler);
    return () => {
      keySubscribersRef.current.delete(handler);
    };
  }, []);

  const getPressedKeys = useCallback((): ReadonlySet<number> => pressedRef.current, []);

  // Game runtime API shared by all 6 arcade games
  const gameRuntime: GameRuntimeAPI = useMemo(
    () => ({
      setFrame: applyFrame,
      setKeyColor: (uiIndex: number, rgb: RGB) => {
        if (uiIndex < 0 || uiIndex > 15) return;
        const copy = ledsRef.current.slice();
        copy[uiIndex] = rgb;
        applyFrame(copy);
      },
      clearKeys: () => applyFrame(makeBlankFrame()),
      sound: soundEngine,
      setMascot: (mood: MascotMood, bubble?: string) => {
        setMascot(mood, bubble);
      },
      triggerConfetti,
      subscribeKeys,
      getPressedKeys,
    }),
    [applyFrame, setMascot, triggerConfetti, subscribeKeys, getPressedKeys],
  );

  // Pointer handlers for on-screen KeybowPad
  const handlePadDown = useCallback(
    (uiIndex: number) => {
      const hw = uiIndexToHwIndex(uiIndex, rotationRef.current);
      dispatchKeyEvent(uiIndex, hw, true, 'pointer');
    },
    [dispatchKeyEvent],
  );

  const handlePadUp = useCallback(
    (uiIndex: number) => {
      const hw = uiIndexToHwIndex(uiIndex, rotationRef.current);
      dispatchKeyEvent(uiIndex, hw, false, 'pointer');
    },
    [dispatchKeyEvent],
  );

  const handleSelectGame = useCallback((gameId: string | null) => {
    if (gameId !== null) {
      navigate({ mode: 'arcade', gameId });
    } else if (window.history.state?.fromArcadeIndex) {
      window.history.back();
    } else {
      navigate({ mode: 'arcade', gameId: null }, true);
    }
  }, [navigate]);

  const handleOpenMode = useCallback((nextMode: StudioMode) => {
    soundEngine.unlock();
    soundEngine.play('pop');
    if (nextMode === 'arcade') {
      if (activeGameId) handleSelectGame(null);
      else navigate({ mode: 'arcade', gameId: null });
    } else if (nextMode !== mode) {
      navigate({ mode: nextMode });
    }
  }, [activeGameId, handleSelectGame, mode, navigate]);

  useEffect(() => {
    if (mode === 'home') {
      setMascot('happy');
    } else if (mode === 'lights') {
      setMascot('happy', 'Pick a color. Tap a key.');
    } else if (mode === 'blocks') {
      applyFrame(makeBlankFrame());
      setMascot('thinking', 'Press RUN to start.');
    }
  }, [mode, applyFrame, setMascot]);

  // Connection drawer handlers
  const handleConnectWebSerial = useCallback(() => {
    void switchTransport(new WebSerialTransport(), null);
  }, [switchTransport]);

  const handleConnectBridge = useCallback(() => {
    void switchTransport(new WsBridgeTransport({ url: resolveDefaultBridgeWsUrl() }), null);
  }, [switchTransport]);

  const handleUseSimulator = useCallback(() => {
    void switchTransport(new VirtualKeybowTransport(), null);
  }, [switchTransport]);

  const handleUseChaosMock = useCallback(() => {
    const chaos = new ChaosMockTransport({ latencyMs: 12 });
    void switchTransport(chaos, chaos);
  }, [switchTransport]);

  const handleSimulateUnplug = useCallback(() => {
    chaosRef.current?.simulateUnplug();
  }, []);

  const handleSimulateReplug = useCallback(() => {
    chaosRef.current?.simulateReplug();
  }, []);

  const isRealHardware = !snapshot.isSimulated && snapshot.state === 'connected';
  const isErrorState = snapshot.state === 'error' || snapshot.state === 'reconnecting';

  const connectionPillClass = isRealHardware
    ? 'pill-btn connected-real'
    : isErrorState
      ? 'pill-btn disconnected'
      : 'pill-btn connected-sim';

  const connectionLabel = isRealHardware
    ? 'Keybow USB'
    : isErrorState
      ? 'Reconnect'
      : snapshot.transport === 'chaos-mock'
        ? 'Chaos Sim'
        : snapshot.isSimulated
          ? 'Simulator'
          : 'Keybow';

  return (
    <div className="studio-shell" data-mode={mode}>
      <ConfettiCanvas ref={confettiRef} />

      <header className="top-bar">
        <button
          type="button"
          className="brand-btn"
          onClick={() => handleOpenMode('home')}
          aria-label="Keybow Studio Home"
        >
          <span className="brand-badge" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>
            Keybow <em>Studio</em>
          </span>
        </button>

        {mode !== 'home' && (
          <nav className="mode-nav-pills" aria-label="Studio Modes">
            <button type="button" className="mode-nav-btn" onClick={() => handleOpenMode('home')}>
              <Home size={21} />
              <span>Home</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'lights' ? 'active' : ''}`}
              onClick={() => handleOpenMode('lights')}
            >
              <Lightbulb size={21} />
              <span>Lights</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'arcade' ? 'active' : ''}`}
              onClick={() => handleOpenMode('arcade')}
            >
              <Gamepad2 size={21} />
              <span>Games</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'blocks' ? 'active' : ''}`}
              onClick={() => handleOpenMode('blocks')}
            >
              <Blocks size={21} />
              <span>Blocks</span>
            </button>
          </nav>
        )}

        <div className="top-actions">
          <button
            type="button"
            className={connectionPillClass}
            onClick={() => {
              soundEngine.unlock();
              soundEngine.play('tap');
              setDrawerOpen(true);
            }}
            aria-label="Connect Keybow 2040"
          >
            <span
              className={`status-dot ${isRealHardware ? 'real' : isErrorState ? 'error' : 'sim'}`}
              aria-hidden="true"
            />
            <Plug size={21} />
            <span>{connectionLabel}</span>
          </button>

          <button
            type="button"
            className="pill-btn theme-toggle"
            onClick={() => setThemeOverride(theme === 'dark' ? 'light' : 'dark')}
            aria-label="Dark mode"
            aria-pressed={theme === 'dark'}
            title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun size={21} /> : <Moon size={21} />}
          </button>

          <button
            type="button"
            className="pill-btn"
            onClick={() => {
              soundEngine.unlock();
              const nextMuted = !muted;
              setMuted(nextMuted);
              if (!nextMuted) {
                soundEngine.setMuted(false);
                soundEngine.play('boing');
              }
            }}
            aria-label={muted ? 'Unmute Sound' : 'Mute Sound'}
            title={muted ? 'Unmute Sound' : 'Mute Sound'}
          >
            {muted ? <VolumeX size={22} /> : <Volume2 size={22} />}
          </button>
        </div>
      </header>

      {mode === 'home' ? (
        <main className="front-door">
          <section className="hero-stage" aria-label="Interactive Keybow Preview">
            <div className="hero-mascot-col">
              <div className="faceplate" aria-hidden="true">
                <span>
                  KB<span>–</span>2040
                </span>
                <span className="speaker">
                  {Array.from({ length: 12 }, (_, i) => (
                    <i key={i} />
                  ))}
                </span>
              </div>
              <BeepMascot
                mood={mascotMood}
                accentRgb={mascotAccent}
                size="lg"
                note={note}
                voice={voice}
                onClick={() => {
                  soundEngine.unlock();
                  const next = VOICES[(VOICES.indexOf(voice) + 1) % VOICES.length];
                  setVoice(next);
                  soundEngine.playNote(note?.keyIndex ?? 4, next);
                  setMascot('cheering');
                }}
              />
            </div>

            <div className="hero-pad-col">
              <KeybowPad
                leds={leds}
                pressedKeys={pressedKeys}
                onKeyDown={handlePadDown}
                onKeyUp={handlePadUp}
                rotation={rotation}
                showKeyHints
                size="md"
                interactive
              />
              {!note && (
                <span className="tap-cue" aria-hidden="true">
                  <Pointer fill="white" strokeWidth={2.2} />
                </span>
              )}
            </div>
          </section>

          <section className="door-grid" aria-label="Choose an activity">
            {(
              [
                ['lights', 'Light Lab'],
                ['arcade', 'Arcade'],
                ['blocks', 'Magic Blocks'],
              ] as const
            ).map(([id, title]) => (
              <button
                key={id}
                type="button"
                className={`door-card door-${id}`}
                onClick={() => handleOpenMode(id)}
              >
                <DoorArt mode={id} />
                <span className="door-title">{title}</span>
                <ArrowUpRight className="door-arrow" aria-hidden="true" />
              </button>
            ))}
          </section>
        </main>
      ) : (
        <main className="workspace-layout">
          <section className="workspace-main">
            {mode === 'lights' && (
              <LightLab
                leds={leds}
                pressedKeys={pressedKeys}
                onFrameChange={applyFrame}
                frameIntervalMs={physicalPadConnected ? PHYSICAL_FRAME_INTERVAL_MS : 32}
                brightness={brightness}
                onBrightnessChange={setBrightness}
                sound={soundEngine}
                onMascotChange={setMascot}
                subscribeKeys={subscribeKeys}
              />
            )}

            {mode === 'arcade' && (
              <ArcadeHub
                runtime={gameRuntime}
                activeGameId={activeGameId}
                onSelectGame={handleSelectGame}
              />
            )}

            {mode === 'blocks' && (
              <MagicBlocks
                onFrameChange={applyFrame}
                sound={soundEngine}
                onMascotChange={setMascot}
                onConfetti={() => triggerConfetti()}
                subscribeKeys={subscribeKeys}
                getPressedKeys={getPressedKeys}
              />
            )}
          </section>

          <aside className="workspace-rail" aria-label="Live Keybow Pad and Companion">
            <div className="rail-card">
              <BeepMascot
                mood={mascotMood}
                accentRgb={mascotAccent}
                label={mascotBadge}
                size="sm"
                onClick={() => {
                  soundEngine.unlock();
                  soundEngine.play('giggle');
                  setMascot('cheering', 'Beep!');
                }}
              />

              <KeybowPad
                leds={leds}
                pressedKeys={pressedKeys}
                onKeyDown={handlePadDown}
                onKeyUp={handlePadUp}
                rotation={rotation}
                showKeyHints={showKeyHints}
                dragPaint={mode === 'lights'}
                size="sm"
                interactive
              />

              <button
                type="button"
                className="pill-btn"
                onClick={() => {
                  soundEngine.unlock();
                  soundEngine.play('tap');
                  setShowKeyHints((v) => !v);
                }}
                aria-pressed={showKeyHints}
                aria-label="Toggle keyboard shortcut hints"
              >
                <Keyboard size={15} />
                <span>{showKeyHints ? 'Hide keys' : 'Show keys'}</span>
              </button>
            </div>
          </aside>
        </main>
      )}

      {disconnectNotice && (
        <div className="toast-banner" role="status">
          <span>🔌 {disconnectNotice}</span>
          <button type="button" className="pill-btn" onClick={() => setDrawerOpen(true)}>
            Fix
          </button>
        </div>
      )}

      <ConnectionDrawer
        open={drawerOpen}
        onClose={() => {
          setCalibrating(false);
          setDrawerOpen(false);
        }}
        snapshot={snapshot}
        rotation={rotation}
        onRotationChange={(r) => {
          setRotation(r);
          soundEngine.play('tap');
        }}
        onConnectWebSerial={handleConnectWebSerial}
        onConnectBridge={handleConnectBridge}
        onUseSimulator={handleUseSimulator}
        onUseChaosMock={handleUseChaosMock}
        onSimulateUnplug={handleSimulateUnplug}
        onSimulateReplug={handleSimulateReplug}
        onCalibrateTopLeft={() => {
          soundEngine.unlock();
          soundEngine.play('tap');
          setCalibrating((c) => !c);
        }}
        calibrating={calibrating}
      />
    </div>
  );
}
