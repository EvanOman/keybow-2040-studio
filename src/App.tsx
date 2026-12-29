import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Blocks,
  Gamepad2,
  Home,
  Keyboard,
  Palette,
  Plug,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { soundEngine } from './audio';
import { MagicBlocks } from './blocks';
import { BeepMascot } from './components/BeepMascot';
import { ConfettiCanvas, type ConfettiCanvasHandle } from './components/ConfettiCanvas';
import { KeybowPad } from './components/KeybowPad';
import { ArcadeHub } from './games';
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

interface StudioPrefs {
  rotation: RotationDegrees;
  brightness: number;
  muted: boolean;
  showKeyHints: boolean;
}

const PREFS_STORAGE_KEY = 'keybow_studio_prefs_v1';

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
  return validRot && validBright && validMuted && validHints;
}

export function App() {
  const initialPrefs = useMemo(
    () => safeLoadStorage<StudioPrefs>(PREFS_STORAGE_KEY, DEFAULT_PREFS, isValidPrefs),
    [],
  );

  const [mode, setMode] = useState<StudioMode>('home');
  const [activeGameId, setActiveGameId] = useState<string | null>(null);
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
  const [mascotAccent, setMascotAccent] = useState<RGB>([56, 226, 196]);
  const [disconnectNotice, setDisconnectNotice] = useState<string | null>(null);

  const confettiRef = useRef<ConfettiCanvasHandle | null>(null);
  const ledsRef = useRef<LEDFrame>(leds);
  ledsRef.current = leds;
  const pressedRef = useRef<Set<number>>(pressedKeys);
  pressedRef.current = pressedKeys;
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
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(() =>
    transportRef.current.getSnapshot(),
  );

  // Persist user preferences safely
  useEffect(() => {
    soundEngine.setMuted(muted);
    safeSaveStorage<StudioPrefs>(PREFS_STORAGE_KEY, {
      rotation,
      brightness,
      muted,
      showKeyHints,
    });
  }, [rotation, brightness, muted, showKeyHints]);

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
      soundEngine.unlock();

      // Orientation calibration capture (real or mock hardware press)
      if (calibratingRef.current && pressed) {
        const detected = rotationForTopLeftHwKey(hwIndex);
        if (detected !== null) {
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

      setPressedKeys((prev) => {
        const has = prev.has(uiIndex);
        if (pressed && has) return prev;
        if (!pressed && !has) return prev;
        const next = new Set(prev);
        if (pressed) next.add(uiIndex);
        else next.delete(uiIndex);
        pressedRef.current = next;
        return next;
      });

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
        const rgb = hslToRgb(hue, 0.95, 0.56);
        homeRippleRef.current = {
          uiIndex,
          startMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
          hue,
        };
        setMascotAccent(rgb);
        setMascotMood('excited');
        setMascotBadge('🎵');
        soundEngine.playNote(uiIndex, 'marimba');
      }

      for (const cb of keySubscribersRef.current) {
        cb(ev);
      }
    },
    [setMascot, triggerConfetti],
  );

  // Swap active hardware transport cleanly
  const attachTransport = useCallback(
    async (next: KeybowTransport, chaosInstance: ChaosMockTransport | null = null) => {
      const prev = transportRef.current;
      transportRef.current = next;
      chaosRef.current = chaosInstance;
      lastSentHexRef.current = '';

      try {
        await prev.disconnect();
      } catch {
        // Ignore cleanup errors
      }

      const offKey = next.onKey((hwIndex, pressed) => {
        const ui = hwIndexToUiIndex(hwIndex, rotationRef.current);
        const src: KeyEvent['source'] =
          next.kind === 'webserial' || next.kind === 'bridge-ws' ? 'hardware' : 'mock';
        dispatchKeyEvent(ui, hwIndex, pressed, src);
      });

      const offStatus = next.onStatus((nextSnap) => {
        setSnapshot(nextSnap);
        if (nextSnap.state === 'error' || nextSnap.state === 'reconnecting') {
          setDisconnectNotice(
            nextSnap.lastError || 'Keybow unplugged — still playable on screen!',
          );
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
    [dispatchKeyEvent, syncFrameToHardware],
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
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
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
      if (isEditable(e.target)) return;
      const ui = KEYBOARD_KEY_TO_UI[e.key.toLowerCase()];
      if (ui === undefined) return;
      const hw = uiIndexToHwIndex(ui, rotationRef.current);
      dispatchKeyEvent(ui, hw, false, 'keyboard');
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [dispatchKeyEvent]);

  // Front Door live ambient rainbow + tap ripple animation
  useEffect(() => {
    if (mode !== 'home') return;
    let frameId = 0;
    let lastTick = 0;

    const animate = (now: number) => {
      frameId = requestAnimationFrame(animate);
      if (now - lastTick < 55) return;
      lastTick = now;

      const next = makeBlankFrame();
      const ripple = homeRippleRef.current;
      const rippleAge = ripple ? (now - ripple.startMs) / 1000 : 99;
      const rRow = ripple ? Math.floor(ripple.uiIndex / 4) : 0;
      const rCol = ripple ? ripple.uiIndex % 4 : 0;

      for (let i = 0; i < 16; i++) {
        const row = Math.floor(i / 4);
        const col = i % 4;
        const baseHue = (now * 0.045 + col * 28 + row * 22) % 360;
        let rgb = hslToRgb(baseHue, 0.88, 0.44);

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
  }, [mode, applyFrame]);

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

  const handleOpenMode = useCallback(
    (nextMode: StudioMode) => {
      soundEngine.unlock();
      soundEngine.play('pop');
      setMode(nextMode);
      if (nextMode !== 'arcade') {
        setActiveGameId(null);
      }
      if (nextMode === 'home') {
        setMascot('happy', '✨');
      } else if (nextMode === 'lights') {
        setMascot('happy', '🎨');
      } else if (nextMode === 'arcade') {
        setMascot('excited', '🎮');
      } else if (nextMode === 'blocks') {
        setMascot('thinking', '🧩');
      }
    },
    [setMascot],
  );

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
        : 'Keybow';

  return (
    <div className="studio-shell">
      <ConfettiCanvas ref={confettiRef} />

      <header className="top-bar">
        <button
          type="button"
          className="brand-btn"
          onClick={() => handleOpenMode('home')}
          aria-label="Keybow Wonder Studio Home"
        >
          <span className="brand-badge" aria-hidden="true">
            <span className="brand-dot" style={{ background: '#ff5ca8' }} />
            <span className="brand-dot" style={{ background: '#ffd24c' }} />
            <span className="brand-dot" style={{ background: '#38e2c4' }} />
            <span className="brand-dot" style={{ background: '#9d7bff' }} />
          </span>
          <span>Keybow Wonder Studio</span>
        </button>

        {mode !== 'home' && (
          <nav className="mode-nav-pills" aria-label="Studio Modes">
            <button
              type="button"
              className="mode-nav-btn"
              onClick={() => handleOpenMode('home')}
            >
              <Home size={16} />
              <span>Home</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'lights' ? 'active' : ''}`}
              onClick={() => handleOpenMode('lights')}
            >
              <Palette size={16} />
              <span>Lights</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'arcade' ? 'active' : ''}`}
              onClick={() => handleOpenMode('arcade')}
            >
              <Gamepad2 size={16} />
              <span>Games</span>
            </button>
            <button
              type="button"
              className={`mode-nav-btn ${mode === 'blocks' ? 'active' : ''}`}
              onClick={() => handleOpenMode('blocks')}
            >
              <Blocks size={16} />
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
            <Plug size={16} />
            <span>{connectionLabel}</span>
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
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
        </div>
      </header>

      {mode === 'home' ? (
        <main className="front-door">
          <section className="hero-stage" aria-label="Interactive Keybow Preview">
            <div className="hero-mascot-col">
              <BeepMascot
                mood={mascotMood}
                accentRgb={mascotAccent}
                badgeIcon={mascotBadge}
                size="lg"
                onClick={() => {
                  soundEngine.unlock();
                  soundEngine.play('giggle');
                  setMascot('cheering', '🎉');
                  triggerConfetti();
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
                showKeyHints={showKeyHints}
                size="md"
                interactive
              />
            </div>
          </section>

          <section className="door-grid" aria-label="Choose an activity">
            <button
              type="button"
              className="door-card door-lights"
              onClick={() => handleOpenMode('lights')}
            >
              <span className="door-icon-bubble" aria-hidden="true">
                <Palette size={44} strokeWidth={2.2} color="#ffffff" />
              </span>
              <span className="door-title">Light Lab</span>
            </button>

            <button
              type="button"
              className="door-card door-arcade"
              onClick={() => handleOpenMode('arcade')}
            >
              <span className="door-icon-bubble" aria-hidden="true">
                <Gamepad2 size={44} strokeWidth={2.2} color="#ffffff" />
              </span>
              <span className="door-title">Play Games</span>
            </button>

            <button
              type="button"
              className="door-card door-blocks"
              onClick={() => handleOpenMode('blocks')}
            >
              <span className="door-icon-bubble" aria-hidden="true">
                <Blocks size={44} strokeWidth={2.2} color="#ffffff" />
              </span>
              <span className="door-title">Magic Blocks</span>
            </button>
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
                brightness={brightness}
                onBrightnessChange={setBrightness}
                sound={soundEngine}
                onMascotChange={(mood, badge) => setMascot(mood, badge)}
                subscribeKeys={subscribeKeys}
              />
            )}

            {mode === 'arcade' && (
              <ArcadeHub
                runtime={gameRuntime}
                activeGameId={activeGameId}
                onSelectGame={setActiveGameId}
              />
            )}

            {mode === 'blocks' && (
              <MagicBlocks
                onFrameChange={applyFrame}
                sound={soundEngine}
                onMascotChange={(mood, badge) => setMascot(mood, badge)}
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
                badgeIcon={mascotBadge && mascotBadge.length <= 4 ? mascotBadge : undefined}
                label={mascotBadge && mascotBadge.length > 4 ? mascotBadge : undefined}
                size="sm"
                onClick={() => {
                  soundEngine.unlock();
                  soundEngine.play('giggle');
                  setMascot('cheering', '✨');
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
                aria-label="Toggle keyboard shortcut hints"
              >
                <Keyboard size={15} />
                <span>{showKeyHints ? 'Keys: ON' : 'Keys: 1-V'}</span>
              </button>
            </div>
          </aside>
        </main>
      )}

      {disconnectNotice && (
        <div className="toast-banner" role="status">
          <span>🔌 {disconnectNotice}</span>
          <button
            type="button"
            className="pill-btn"
            style={{ padding: '5px 12px', background: 'rgba(19,17,38,0.45)' }}
            onClick={() => setDrawerOpen(true)}
          >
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
