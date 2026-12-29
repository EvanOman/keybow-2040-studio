import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Fuel, Gem, Heart, Play, RotateCcw, Sparkles, Timer, Trophy } from 'lucide-react';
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
        setBannerText(`+${amount}%!`);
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
    setBannerText('Tap a gem or both hearts!');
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
            setBannerText('Hold! Tap the other heart!');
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
    <div className="arcade-stage spaceport">
      <div className="arcade-header">
        <div className="game-row">
          <span className="arcade-pill">
            <Gem fill="#4fdfb4" /> +{FUEL_SINGLE_GAIN}%
          </span>
          <span className="arcade-pill">
            <Heart fill="#c676fe" /> ×2 +{FUEL_TANDEM_GAIN}%
          </span>
        </div>
        <div className="game-row">
          <span
            className="arcade-pill"
            style={{ background: timeLeft <= 10 ? '#ff8166' : undefined }}
          >
            <Timer />
            {timeLeft}s
          </span>
          <span className="arcade-pill">
            <Trophy fill="#ffcf34" />
            {record.launches}
          </span>
        </div>
      </div>
      <div className="game-split">
        <div className="game-instrument">
          <div className="launchpad">
            <div className="game-meter" aria-label={`Rocket fuel ${fuel}%`}>
              <div style={{ height: `${fuel}%` }} />
              <Fuel />
            </div>
            <div className={`rocket ${phase === 'launched' ? 'arcade-rocket-launch' : ''}`}>
              <GamePicture
                id="rocket-fuel-coop"
                flame={boosting || phase === 'launched' ? 1 : 0.2 + fuel * 0.006}
              />
            </div>
          </div>
          <div className="game-row">
            <span className="arcade-pill">
              <Fuel size={18} /> {fuel}%
            </span>
            <span>{bannerText}</span>
          </div>
        </div>
        <div className="arcade-grid-4x4" aria-label="Rocket Fuel 4x4 Grid">
          {Array.from({ length: 16 }, (_, idx) => {
            const crystal =
              phase === 'playing'
                ? fuelKeys.includes(idx)
                : phase === 'idle' && [5, 10].includes(idx);
            const tandem =
              phase === 'playing'
                ? tandemPair?.includes(idx)
                : phase === 'idle' && [6, 9].includes(idx);
            const held = heldTandem.includes(idx);
            return (
              <button
                type="button"
                key={idx}
                className="arcade-tile"
                aria-label={`Energy Pad ${idx + 1}`}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  handleKeyChange(idx, true);
                }}
                onLostPointerCapture={() => handleKeyChange(idx, false)}
                onClick={(e) => {
                  if (e.detail === 0) {
                    handleKeyChange(idx, true);
                    handleKeyChange(idx, false);
                  }
                }}
                style={{
                  background: crystal
                    ? '#58e4b0'
                    : tandem
                      ? held
                        ? '#fffdf1'
                        : '#d28cff'
                      : undefined,
                }}
              >
                {crystal && <Gem fill="#fffdf1" className="arcade-pulse" />}
                {tandem &&
                  (held ? <Sparkles /> : <Heart fill="#fffdf1" className="arcade-pulse" />)}
              </button>
            );
          })}
        </div>
      </div>
      {phase !== 'playing' && (
        <div className="game-row">
          <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
            {phase === 'idle' ? (
              <>
                <Play fill="currentColor" /> Launch Mission!
              </>
            ) : (
              <>
                <RotateCcw /> Launch Again!
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
}
