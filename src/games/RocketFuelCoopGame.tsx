import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Sparkles, Trophy, Users } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  checkTandemSync,
  FUEL_SINGLE_GAIN,
  FUEL_TANDEM_GAIN,
  isRocketRecord,
  pickTandemPair,
  ROCKET_GOAL_FUEL,
  type RocketRecord,
  STORAGE_KEYS,
} from './gameLogic';

const MISSION_SECONDS = 45;

function RocketStageSvg({
  fuel,
  launched,
  boosting,
}: {
  fuel: number;
  launched: boolean;
  boosting: boolean;
}) {
  const flameScale = launched ? 1.5 : boosting ? 1.25 : fuel > 0 ? 0.65 + (fuel / 100) * 0.45 : 0.2;

  return (
    <svg
      viewBox="0 0 220 260"
      style={{ width: '100%', maxWidth: 220, height: 'auto', overflow: 'visible' }}
      aria-label="Cartoon Rocket on Launchpad"
    >
      {/* Twinkling Starfield */}
      {[
        [24, 30, 3],
        [188, 42, 3.5],
        [52, 74, 2.2],
        [168, 96, 2.5],
        [34, 140, 2],
        [192, 160, 2.8],
      ].map(([cx, cy, r], i) => (
        <circle
          key={i}
          cx={cx}
          cy={cy}
          r={r}
          fill={i % 2 === 0 ? '#ffd24c' : '#38e2c4'}
          opacity={launched ? 1 : 0.65}
        />
      ))}

      {/* Launchpad Base */}
      <rect x="44" y="230" width="132" height="14" rx="7" fill="#3a3372" />
      <rect x="64" y="218" width="92" height="14" rx="6" fill="#524899" />

      {/* Rocket Group */}
      <g className={launched ? 'arcade-rocket-launch' : boosting ? 'arcade-bounce' : ''}>
        {/* Thruster Flame */}
        <g transform={`translate(110, 198) scale(${flameScale})`}>
          <path
            d="M -18 0 Q 0 46 18 0 Z"
            fill={launched ? '#ff6240' : '#ff9b42'}
            opacity="0.92"
          />
          <path d="M -10 0 Q 0 30 10 0 Z" fill="#fff275" />
        </g>

        {/* Left & Right Fins */}
        <path d="M 78 160 L 52 198 L 80 192 Z" fill="#ff5ca8" />
        <path d="M 142 160 L 168 198 L 140 192 Z" fill="#ff5ca8" />

        {/* Rocket Body */}
        <path
          d="M 110 42 C 138 72 146 122 142 188 L 78 188 C 74 122 82 72 110 42 Z"
          fill="#f8f7ff"
          stroke="#9d7bff"
          strokeWidth="4"
        />

        {/* Nose Cone */}
        <path d="M 110 42 C 126 58 134 76 136 90 L 84 90 C 86 76 94 58 110 42 Z" fill="#ff5ca8" />

        {/* Porthole Window */}
        <circle cx="110" cy="126" r="20" fill="#231f44" stroke="#38e2c4" strokeWidth="5" />
        {/* Happy Cute Astronaut Eyes */}
        <circle cx="104" cy="124" r="3" fill="#ffffff" />
        <circle cx="116" cy="124" r="3" fill="#ffffff" />
        <path
          d="M 103 132 Q 110 138 117 132"
          fill="none"
          stroke="#38e2c4"
          strokeWidth="2.8"
          strokeLinecap="round"
        />

        {/* Thruster Nozzle */}
        <rect x="92" y="188" width="36" height="12" rx="4" fill="#4f487a" />
      </g>
    </svg>
  );
}

export function RocketFuelCoopGame({ runtime }: MiniGameProps) {
  const [phase, setPhase] = useState<'idle' | 'playing' | 'launched' | 'timeout'>('idle');
  const [fuel, setFuel] = useState(0);
  const [timeLeft, setTimeLeft] = useState(MISSION_SECONDS);
  const [fuelKeys, setFuelKeys] = useState<number[]>([]);
  const [tandemPair, setTandemPair] = useState<[number, number] | null>(null);
  const [heldTandem, setHeldTandem] = useState<number[]>([]);
  const [boosting, setBoosting] = useState(false);
  const [pulseTick, setPulseTick] = useState(0);
  const [bannerText, setBannerText] = useState('🚀 Ready to Fuel Up!');
  const [record, setRecord] = useState<RocketRecord>(() =>
    safeLoadStorage<RocketRecord>(STORAGE_KEYS.rocket, { launches: 0 }, isRocketRecord),
  );

  const phaseRef = useRef<'idle' | 'playing' | 'launched' | 'timeout'>('idle');
  const fuelRef = useRef(0);
  const fuelKeysRef = useRef<number[]>([]);
  const tandemRef = useRef<[number, number] | null>(null);
  const recentTapRef = useRef<Record<number, number>>({});
  const startMsRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const clockRef = useRef<number | null>(null);

  phaseRef.current = phase;
  fuelRef.current = fuel;
  fuelKeysRef.current = fuelKeys;
  tandemRef.current = tandemPair;

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    if (clockRef.current !== null) {
      window.clearInterval(clockRef.current);
      clockRef.current = null;
    }
  }, []);

  const spawnNextTargets = useCallback((currentFuel: number) => {
    const exclude = new Set<number>();
    // Pick 2 single fuel crystals
    const singles: number[] = [];
    while (singles.length < 2) {
      const k = Math.floor(Math.random() * 16);
      if (!exclude.has(k)) {
        exclude.add(k);
        singles.push(k);
      }
    }
    // Always keep 1 exciting 2-key purple Tandem Super-Cell available once fuel >= 10% (or right away!)
    const pair = currentFuel >= 0 ? pickTandemPair(exclude) : null;
    fuelKeysRef.current = singles;
    tandemRef.current = pair;
    setFuelKeys(singles);
    setTandemPair(pair);
    setHeldTandem([]);
  }, []);

  const triggerBlastoff = useCallback(() => {
    clearTimers();
    phaseRef.current = 'launched';
    setPhase('launched');
    setFuelKeys([]);
    setTandemPair(null);
    setBannerText('🚀 BLASTOFF!! WE DID IT!');

    runtime.sound.play('rocket');
    window.setTimeout(() => runtime.sound.play('win'), 420);
    runtime.triggerConfetti();
    runtime.setMascot('cheering', 'BLASTOFF INTO SPACE!! 🚀✨');

    setRecord((prev) => {
      const updated: RocketRecord = { launches: prev.launches + 1 };
      safeSaveStorage(STORAGE_KEYS.rocket, updated);
      return updated;
    });
  }, [clearTimers, runtime]);

  const addFuel = useCallback(
    (amount: number, isTandem: boolean) => {
      const nextFuel = Math.min(ROCKET_GOAL_FUEL, fuelRef.current + amount);
      fuelRef.current = nextFuel;
      setFuel(nextFuel);
      setBoosting(true);
      window.setTimeout(() => setBoosting(false), 320);

      if (isTandem) {
        runtime.sound.play('sparkle');
        setBannerText('💜 SUPER TANDEM! +20%!');
        runtime.setMascot('cheering', 'TEAMWORK SUPER-CHARGE! +20%! 💜');
      } else {
        runtime.sound.play('pop', Math.floor(nextFuel / 10));
        setBannerText(`⚡ Fuel ${nextFuel}%!`);
        runtime.setMascot('happy', `Rocket fuel ${nextFuel}%! 🚀`);
      }

      if (nextFuel >= ROCKET_GOAL_FUEL) {
        triggerBlastoff();
      } else {
        spawnNextTargets(nextFuel);
      }
    },
    [runtime, spawnNextTargets, triggerBlastoff],
  );

  const startGame = useCallback(() => {
    runtime.sound.unlock();
    clearTimers();
    fuelRef.current = 0;
    recentTapRef.current = {};
    startMsRef.current = performance.now();
    phaseRef.current = 'playing';

    setFuel(0);
    setTimeLeft(MISSION_SECONDS);
    setPhase('playing');
    setBannerText('💎 Collect Crystals & 💜 Tandem Pairs!');
    spawnNextTargets(0);

    runtime.sound.play('countdown', 3);
    runtime.setMascot('excited', 'Fuel the rocket together! 🚀');

    clockRef.current = window.setInterval(() => {
      const elapsed = Math.floor((performance.now() - startMsRef.current) / 1000);
      const rem = Math.max(0, MISSION_SECONDS - elapsed);
      setTimeLeft(rem);
      if (rem <= 0 && phaseRef.current === 'playing') {
        clearTimers();
        phaseRef.current = 'timeout';
        setPhase('timeout');
        setBannerText('⛽ Almost there! Try again!');
        runtime.sound.play('boing');
        runtime.setMascot('happy', 'So close! Let’s launch again! 🚀');
      }
    }, 220);
  }, [clearTimers, runtime, spawnNextTargets]);

  const handleKeyChange = useCallback(
    (uiIndex: number, pressed: boolean) => {
      if (pressed) runtime.sound.unlock();
      if (phaseRef.current !== 'playing') {
        if (pressed && phaseRef.current === 'idle') startGame();
        return;
      }

      const now = performance.now();
      const pair = tandemRef.current;

      if (pressed) {
        recentTapRef.current[uiIndex] = now;

        // Check single fuel crystal hit
        if (fuelKeysRef.current.includes(uiIndex)) {
          addFuel(FUEL_SINGLE_GAIN, false);
          return;
        }

        // Check purple tandem pair!
        if (pair && (pair[0] === uiIndex || pair[1] === uiIndex)) {
          const pressedSet = new Set(runtime.getPressedKeys());
          pressedSet.add(uiIndex);
          const bothHit = checkTandemSync(pair, pressedSet, recentTapRef.current, now, 520);
          if (bothHit) {
            delete recentTapRef.current[pair[0]];
            delete recentTapRef.current[pair[1]];
            addFuel(FUEL_TANDEM_GAIN, true);
          } else {
            // One half held/tapped — encourage partner!
            setHeldTandem([uiIndex]);
            runtime.sound.play('bell', 4);
            setBannerText('💜 Hold! Press the other purple key!');
            runtime.setMascot('excited', 'Hold it! Partner press the other purple key! 🤝');
          }
          return;
        }

        // Gentle feedback for empty tile
        runtime.sound.play('tap', uiIndex);
      } else if (pair && (pair[0] === uiIndex || pair[1] === uiIndex)) {
        setHeldTandem((prev) => prev.filter((k) => k !== uiIndex));
      }
    },
    [addFuel, runtime, startGame],
  );

  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      handleKeyChange(ev.uiIndex, ev.pressed);
    });
  }, [handleKeyChange, runtime]);

  // Pulse timer for LEDs & tandem visual arc
  useEffect(() => {
    const id = window.setInterval(() => setPulseTick((t) => (t + 1) % 8), 160);
    return () => window.clearInterval(id);
  }, []);

  // Sync 16 Keybow LEDs
  useEffect(() => {
    const frame = makeBlankFrame();
    if (phase === 'playing') {
      for (const k of fuelKeys) {
        frame[k] = pulseTick % 2 === 0 ? [42, 235, 196] : [65, 245, 130];
      }
      if (tandemPair) {
        const bright = pulseTick % 2 === 0;
        frame[tandemPair[0]] = bright ? [205, 85, 255] : [135, 50, 235];
        frame[tandemPair[1]] = bright ? [205, 85, 255] : [135, 50, 235];
      }
    } else if (phase === 'launched') {
      // Fireworks rainbow chase!
      for (let i = 0; i < 16; i++) {
        const active = (i + pulseTick) % 3 === 0;
        frame[i] = active ? [255, 212, 65] : [157, 123, 255];
      }
    } else {
      // Launchpad ready glow
      frame[5] = [56, 226, 196];
      frame[6] = [195, 85, 255];
      frame[9] = [195, 85, 255];
      frame[10] = [56, 226, 196];
    }
    runtime.setFrame(frame);
  }, [fuelKeys, phase, pulseTick, runtime, tandemPair]);

  useEffect(() => {
    runtime.setMascot('happy', 'Team up to fuel the rocket! 🚀');
    return () => {
      clearTimers();
      runtime.clearKeys();
    };
  }, [clearTimers, runtime]);

  return (
    <div
      className="arcade-stage"
      style={{
        background:
          'radial-gradient(circle at 50% 15%, rgba(124, 72, 238, 0.34), rgba(14, 12, 34, 0.98) 72%)',
      }}
    >
      {/* Header */}
      <div className="arcade-header">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="arcade-pill" style={{ color: '#38e2c4', borderColor: '#38e2c466' }}>
            <span>💎 +10%</span>
          </div>
          <div className="arcade-pill" style={{ color: '#d79bff', borderColor: '#c76bff88' }}>
            <Users size={16} />
            <span>💜×2 = +20%</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <div
            className="arcade-pill"
            style={{ color: timeLeft <= 10 ? '#ff5566' : '#f8f7ff', fontSize: 17 }}
          >
            <span>⏱️ {timeLeft}s</span>
          </div>
          <div className="arcade-pill" style={{ color: '#ffd24c' }}>
            <Trophy size={16} />
            <span>🚀 {record.launches}</span>
          </div>
        </div>
      </div>

      {/* Main Co-op Stage: Rocket + Vertical Fuel Gauge + 4x4 Pad */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          alignItems: 'center',
          gap: 20,
        }}
      >
        {/* Rocket + Liquid Fuel Gauge */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
          {/* Vertical Fuel Tube */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span style={{ fontWeight: 900, fontSize: 16, color: '#38e2c4' }}>{fuel}%</span>
            <div
              style={{
                width: 34,
                height: 196,
                borderRadius: 999,
                background: 'rgba(255,255,255,0.1)',
                border: '2px solid rgba(255,255,255,0.22)',
                padding: 4,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                overflow: 'hidden',
              }}
              aria-label={`Rocket fuel ${fuel}%`}
            >
              <div
                style={{
                  width: '100%',
                  height: `${fuel}%`,
                  borderRadius: 999,
                  background: 'linear-gradient(180deg, #ff5ca8, #ffd24c, #38e2c4)',
                  boxShadow: '0 0 18px rgba(56, 226, 196, 0.7)',
                  transition: 'height 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              />
            </div>
            <span style={{ fontSize: 18 }}>⛽</span>
          </div>

          <RocketStageSvg fuel={fuel} launched={phase === 'launched'} boosting={boosting} />
        </div>

        {/* 4x4 Energy Cell Grid */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center' }}>
          <div className="arcade-pill" style={{ fontSize: 15, color: '#f8f7ff' }}>
            <span>{bannerText}</span>
          </div>

          <div className="arcade-grid-4x4" aria-label="Rocket Fuel 4x4 Grid">
            {Array.from({ length: 16 }, (_, idx) => {
              const isFuel = phase === 'playing' && fuelKeys.includes(idx);
              const isTandem =
                phase === 'playing' &&
                tandemPair !== null &&
                (tandemPair[0] === idx || tandemPair[1] === idx);
              const isHeld = heldTandem.includes(idx);

              return (
                <button
                  key={idx}
                  type="button"
                  className={`arcade-tile ${isFuel || isTandem ? 'arcade-pulse' : ''}`}
                  onPointerDown={() => handleKeyChange(idx, true)}
                  onPointerUp={() => handleKeyChange(idx, false)}
                  style={{
                    background: isFuel
                      ? 'radial-gradient(circle, #5ef5d8 0%, #1d8a78 90%)'
                      : isTandem
                        ? isHeld
                          ? 'radial-gradient(circle, #ffffff 0%, #c85bff 80%)'
                          : 'radial-gradient(circle, #d27aff 0%, #6828b8 90%)'
                        : 'rgba(255, 255, 255, 0.05)',
                    borderColor: isFuel
                      ? '#5ef5d8'
                      : isTandem
                        ? '#f0b8ff'
                        : 'rgba(255, 255, 255, 0.14)',
                    boxShadow: isFuel
                      ? '0 0 22px rgba(56, 226, 196, 0.65)'
                      : isTandem
                        ? '0 0 26px rgba(204, 92, 255, 0.78)'
                        : 'none',
                  }}
                  aria-label={`Energy Pad ${idx + 1}`}
                >
                  {isFuel && <span style={{ fontSize: 28 }}>💎</span>}
                  {isTandem && (
                    <span style={{ fontSize: 26, display: 'inline-flex', alignItems: 'center' }}>
                      {isHeld ? <Sparkles size={28} color="#131126" /> : '💜'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Start / Replay CTA */}
      {phase !== 'playing' && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
            {phase === 'idle' ? <Play size={22} fill="currentColor" /> : <RotateCcw size={20} />}
            <span>{phase === 'idle' ? 'Launch Mission!' : 'Launch Again!'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
