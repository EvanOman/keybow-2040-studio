import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, RotateCcw, Trophy, Zap } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  classifyReactionMs,
  evaluateLightningPress,
  isLightningRecord,
  type LightningPhase,
  type LightningRecord,
  pickNextTargetKey,
  type ReactionTierInfo,
  STORAGE_KEYS,
  summarizeLightningRun,
} from './gameLogic';

const TOTAL_ROUNDS = 5;

function SpeedometerGauge({
  needlePct,
  displayMs,
  tierInfo,
  phase,
}: {
  needlePct: number;
  displayMs: number | null;
  tierInfo: ReactionTierInfo | null;
  phase: LightningPhase;
}) {
  // Angle from -90deg (left, slow) to +90deg (right, Super Sonic!)
  const clamped = Math.max(0, Math.min(100, needlePct));
  const angleDeg = -90 + (clamped / 100) * 180;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
      <svg
        viewBox="0 0 260 155"
        style={{ width: '100%', maxWidth: 270, height: 'auto', overflow: 'visible' }}
        aria-label="Lightning Rocket Speedometer"
      >
        <defs>
          <linearGradient id="zapSpeedArc" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#ff6bb5" />
            <stop offset="38%" stopColor="#9d7bff" />
            <stop offset="70%" stopColor="#ffd24c" />
            <stop offset="100%" stopColor="#38e2c4" />
          </linearGradient>
        </defs>

        {/* Background track */}
        <path
          d="M 28 132 A 102 102 0 0 1 232 132"
          fill="none"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth="20"
          strokeLinecap="round"
        />

        {/* Rainbow speed arc */}
        <path
          d="M 28 132 A 102 102 0 0 1 232 132"
          fill="none"
          stroke="url(#zapSpeedArc)"
          strokeWidth="16"
          strokeLinecap="round"
        />

        {/* Zone icons */}
        <text x="16" y="148" fontSize="18">🌟</text>
        <text x="64" y="42" fontSize="18">✨</text>
        <text x="174" y="42" fontSize="18">⚡</text>
        <text x="226" y="148" fontSize="18">🚀</text>

        {/* Animated Needle */}
        <g
          transform={`translate(130, 132) rotate(${angleDeg})`}
          style={{ transition: 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)' }}
        >
          <polygon points="-5,0 0,-86 5,0" fill="#ffffff" />
          <circle cx="0" cy="-76" r="7" fill={tierInfo?.color ?? '#ffd24c'} />
        </g>

        {/* Center hub */}
        <circle cx="130" cy="132" r="14" fill="#26214c" stroke="#ffffff" strokeWidth="4" />

        {/* Readout */}
        <text
          x="130"
          y="108"
          textAnchor="middle"
          fill={phase === 'false-start' ? '#ff5566' : tierInfo?.color ?? '#f8f7ff'}
          fontSize="28"
          fontWeight="900"
        >
          {phase === 'go'
            ? 'ZAP!'
            : phase === 'false-start'
              ? '🤭 TOO EARLY!'
              : displayMs !== null
                ? `${displayMs} ms`
                : phase === 'charging'
                  ? '👀 WAIT...'
                  : '⚡ READY'}
        </text>
      </svg>

      {tierInfo && phase === 'round-hit' && (
        <div
          className="arcade-pill arcade-bounce"
          style={{
            background: `${tierInfo.color}24`,
            borderColor: tierInfo.color,
            color: tierInfo.color,
            fontSize: 18,
          }}
        >
          <span>{tierInfo.emoji}</span>
          <span>{tierInfo.label}</span>
        </div>
      )}
    </div>
  );
}

export function LightningZapGame({ runtime }: MiniGameProps) {
  const [phase, setPhase] = useState<LightningPhase>('idle');
  const [round, setRound] = useState(0);
  const [targetKey, setTargetKey] = useState<number | null>(null);
  const [timesMs, setTimesMs] = useState<number[]>([]);
  const [lastMs, setLastMs] = useState<number | null>(null);
  const [lastTier, setLastTier] = useState<ReactionTierInfo | null>(null);
  const [wrongFlashKey, setWrongFlashKey] = useState<number | null>(null);
  const [sparkKey, setSparkKey] = useState<number | null>(null);
  const [wobbleTick, setWobbleTick] = useState(0);
  const [chargeWave, setChargeWave] = useState(0);
  const [record, setRecord] = useState<LightningRecord>(() =>
    safeLoadStorage<LightningRecord>(
      STORAGE_KEYS.lightning,
      { bestMs: null, bestAvgMs: null },
      isLightningRecord,
    ),
  );

  const phaseRef = useRef<LightningPhase>('idle');
  const roundRef = useRef(0);
  const targetRef = useRef<number | null>(null);
  const goStartMsRef = useRef(0);
  const timesRef = useRef<number[]>([]);
  const timersRef = useRef<number[]>([]);

  phaseRef.current = phase;
  roundRef.current = round;
  targetRef.current = targetKey;
  timesRef.current = timesMs;

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  const beginRound = useCallback(
    (roundIdx: number, prevKey: number | null) => {
      clearTimers();
      setRound(roundIdx);
      setTargetKey(null);
      setSparkKey(null);
      setWrongFlashKey(null);
      setPhase('charging');
      phaseRef.current = 'charging';
      targetRef.current = null;

      runtime.setMascot('thinking', 'Wait for the flash! ⚡');
      runtime.sound.play('countdown', 0);

      // Random anticipation delay (1.3s to 2.9s) so rhythm-mashing fails!
      const delayMs = 1300 + Math.floor(Math.random() * 1600);
      schedule(() => {
        const nextKey = pickNextTargetKey(prevKey);
        targetRef.current = nextKey;
        goStartMsRef.current = performance.now();
        phaseRef.current = 'go';
        setTargetKey(nextKey);
        setPhase('go');
        runtime.sound.play('countdown', 3);
        runtime.setMascot('excited', 'ZAP IT NOW! ⚡');
      }, delayMs);
    },
    [clearTimers, runtime, schedule],
  );

  const startGame = useCallback(() => {
    runtime.sound.unlock();
    setTimesMs([]);
    timesRef.current = [];
    setLastMs(null);
    setLastTier(null);
    beginRound(0, null);
  }, [beginRound, runtime]);

  const handleKeyPress = useCallback(
    (uiIndex: number) => {
      runtime.sound.unlock();
      const curPhase = phaseRef.current;

      if (curPhase === 'idle' || curPhase === 'summary') {
        startGame();
        return;
      }

      const elapsed = performance.now() - goStartMsRef.current;
      const result = evaluateLightningPress(curPhase, targetRef.current, uiIndex, elapsed);

      if (result.outcome === 'false-start') {
        clearTimers();
        phaseRef.current = 'false-start';
        setPhase('false-start');
        setWrongFlashKey(uiIndex);
        setWobbleTick((t) => t + 1);
        runtime.sound.play('giggle');
        runtime.setMascot('oops', 'Too early! Wait for the flash! 🤭');

        // Flash warm pink warning on LEDs then cleanly restart the wait
        const warnFrame = makeBlankFrame();
        warnFrame[uiIndex] = [255, 65, 110];
        runtime.setFrame(warnFrame);

        schedule(() => {
          beginRound(roundRef.current, targetRef.current);
        }, 1050);
        return;
      }

      if (result.outcome === 'wrong-key') {
        setWrongFlashKey(uiIndex);
        setWobbleTick((t) => t + 1);
        runtime.sound.play('boing', uiIndex);
        schedule(() => setWrongFlashKey(null), 260);
        return;
      }

      if (result.outcome === 'hit') {
        clearTimers();
        const nextTimes = [...timesRef.current, result.reactionMs];
        timesRef.current = nextTimes;
        setTimesMs(nextTimes);
        setLastMs(result.reactionMs);
        setLastTier(result.tierInfo);
        setSparkKey(uiIndex);
        phaseRef.current = 'round-hit';
        setPhase('round-hit');

        runtime.sound.play('zap');
        if (result.tierInfo.tier === 'supersonic') {
          runtime.sound.play('sparkle');
          runtime.setMascot('cheering', `SUPER SONIC! ${result.reactionMs}ms! 🚀`);
        } else {
          runtime.setMascot('happy', `${result.tierInfo.label} ${result.reactionMs}ms!`);
        }

        // Burst gold/cyan ring on the Keybow LEDs
        const burstFrame = makeBlankFrame();
        for (let i = 0; i < 16; i++) {
          burstFrame[i] = i === uiIndex ? [255, 255, 255] : [40, 220, 200];
        }
        runtime.setFrame(burstFrame);

        const nextRound = roundRef.current + 1;
        if (nextRound >= TOTAL_ROUNDS) {
          schedule(() => {
            const summary = summarizeLightningRun(nextTimes);
            phaseRef.current = 'summary';
            setPhase('summary');
            setTargetKey(null);
            runtime.sound.play('win');
            runtime.triggerConfetti();
            runtime.setMascot('cheering', `Fastest: ${summary.fastestMs}ms! 🏆`);

            setRecord((prev) => {
              const updated: LightningRecord = {
                bestMs:
                  prev.bestMs === null
                    ? summary.fastestMs
                    : Math.min(prev.bestMs, summary.fastestMs),
                bestAvgMs:
                  prev.bestAvgMs === null
                    ? summary.averageMs
                    : Math.min(prev.bestAvgMs, summary.averageMs),
              };
              safeSaveStorage(STORAGE_KEYS.lightning, updated);
              return updated;
            });
          }, 900);
        } else {
          schedule(() => {
            beginRound(nextRound, uiIndex);
          }, 950);
        }
      }
    },
    [beginRound, clearTimers, runtime, schedule, startGame],
  );

  // Subscribe to physical & virtual Keybow presses
  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      if (!ev.pressed) return;
      handleKeyPress(ev.uiIndex);
    });
  }, [handleKeyPress, runtime]);

  // Animate charging LED ripple & target pulse on the physical Keybow
  useEffect(() => {
    const interval = window.setInterval(() => {
      setChargeWave((w) => (w + 1) % 16);
    }, 110);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (phase === 'charging') {
      const frame = makeBlankFrame();
      const rowWave = chargeWave % 4;
      for (let i = 0; i < 16; i++) {
        const r = Math.floor(i / 4);
        frame[i] = r === rowWave ? [70, 48, 165] : [18, 12, 46];
      }
      runtime.setFrame(frame);
    } else if (phase === 'go' && targetKey !== null) {
      const frame = makeBlankFrame();
      const pulse = chargeWave % 2 === 0;
      frame[targetKey] = pulse ? [56, 255, 224] : [255, 232, 60];
      runtime.setFrame(frame);
    } else if (phase === 'idle') {
      const frame = makeBlankFrame();
      const ring = [5, 6, 9, 10];
      for (const idx of ring) {
        frame[idx] = chargeWave % 4 < 2 ? [56, 226, 196] : [255, 210, 76];
      }
      runtime.setFrame(frame);
    } else if (phase === 'summary') {
      const frame = makeBlankFrame();
      for (let i = 0; i < 16; i++) {
        const glow = (i + chargeWave) % 3 === 0;
        frame[i] = glow ? [255, 212, 72] : [56, 226, 196];
      }
      runtime.setFrame(frame);
    }
  }, [chargeWave, phase, runtime, targetKey]);

  // Clean up on unmount
  useEffect(() => {
    runtime.setMascot('excited', 'Ready for Lightning Zap? ⚡');
    return () => {
      clearTimers();
      runtime.clearKeys();
    };
  }, [clearTimers, runtime]);

  const summary = summarizeLightningRun(timesMs);
  const needlePct =
    phase === 'summary'
      ? summary.bestTier.needlePct
      : phase === 'round-hit' && lastTier
        ? lastTier.needlePct
        : phase === 'go'
          ? 96
          : phase === 'false-start'
            ? 6
            : 18;

  return (
    <div
      key={`zap-stage-${wobbleTick}`}
      className={`arcade-stage ${wobbleTick > 0 && phase === 'false-start' ? 'arcade-stage-wobble' : ''}`}
    >
      {/* Top Bar: Round Bolts + Best Trophy */}
      <div className="arcade-header">
        <div className="arcade-pill" style={{ gap: 8 }}>
          {Array.from({ length: TOTAL_ROUNDS }, (_, i) => {
            const done = i < timesMs.length;
            const current = i === round && phase !== 'idle' && phase !== 'summary';
            return (
              <span
                key={i}
                style={{
                  fontSize: 20,
                  opacity: done ? 1 : current ? 0.9 : 0.25,
                  transform: current ? 'scale(1.2)' : 'scale(1)',
                  transition: 'transform 180ms ease',
                }}
              >
                ⚡
              </span>
            );
          })}
        </div>

        <div className="arcade-pill" style={{ color: '#ffd24c' }}>
          <Trophy size={18} />
          <span>{record.bestMs !== null ? `${record.bestMs} ms` : '—'}</span>
        </div>
      </div>

      {/* Main Stage: Speedometer + 4x4 Lightning Pad */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
          alignItems: 'center',
          gap: 20,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <SpeedometerGauge
            needlePct={needlePct}
            displayMs={phase === 'summary' ? summary.fastestMs : lastMs}
            tierInfo={phase === 'summary' ? summary.bestTier : lastTier}
            phase={phase}
          />

          {phase === 'idle' && (
            <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
              <Play size={22} fill="currentColor" />
              <span>Play!</span>
            </button>
          )}

          {phase === 'summary' && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                <div className="arcade-pill" style={{ color: '#38e2c4', fontSize: 17 }}>
                  <span>🚀 Best: {summary.fastestMs} ms</span>
                </div>
                <div className="arcade-pill" style={{ color: '#ffd24c', fontSize: 17 }}>
                  <span>⚡ Avg: {summary.averageMs} ms</span>
                </div>
              </div>
              <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
                <RotateCcw size={20} />
                <span>Play Again!</span>
              </button>
            </div>
          )}
        </div>

        {/* Interactive 4x4 Mirror Pad */}
        <div className="arcade-grid-4x4" aria-label="Lightning Zap 4x4 Grid">
          {Array.from({ length: 16 }, (_, idx) => {
            const isTarget = phase === 'go' && targetKey === idx;
            const isSpark = sparkKey === idx && phase === 'round-hit';
            const isWrong = wrongFlashKey === idx;
            const isChargeRow = phase === 'charging' && Math.floor(idx / 4) === chargeWave % 4;

            return (
              <button
                key={idx}
                type="button"
                className={`arcade-tile ${isTarget ? 'arcade-pulse' : ''}`}
                onClick={() => handleKeyPress(idx)}
                style={{
                  background: isTarget
                    ? 'radial-gradient(circle, #fff89c 0%, #38e2c4 85%)'
                    : isSpark
                      ? 'radial-gradient(circle, #ffffff 0%, #ffd24c 85%)'
                      : isWrong
                        ? 'rgba(255, 85, 102, 0.72)'
                        : isChargeRow
                          ? 'rgba(157, 123, 255, 0.34)'
                          : 'rgba(255, 255, 255, 0.06)',
                  borderColor: isTarget
                    ? '#ffffff'
                    : isWrong
                      ? '#ff5566'
                      : isChargeRow
                        ? 'rgba(157, 123, 255, 0.7)'
                        : 'rgba(255, 255, 255, 0.14)',
                  boxShadow: isTarget
                    ? '0 0 28px rgba(56, 226, 196, 0.85), inset 0 0 12px #ffffff'
                    : isSpark
                      ? '0 0 28px rgba(255, 210, 76, 0.9)'
                      : 'none',
                  color: isTarget ? '#101022' : '#f8f7ff',
                }}
                aria-label={`Key ${idx + 1}`}
              >
                {isTarget && <Zap size={34} fill="#101022" stroke="#101022" />}
                {isSpark && (
                  <>
                    <span style={{ fontSize: 28 }}>💥</span>
                    <span className="arcade-ring-burst" style={{ color: '#ffd24c' }} />
                  </>
                )}
                {isWrong && <span style={{ fontSize: 26 }}>🤭</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Round Split Chips */}
      {timesMs.length > 0 && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          {timesMs.map((ms, i) => {
            const info = classifyReactionMs(ms);
            return (
              <div
                key={i}
                className="arcade-pill"
                style={{ borderColor: `${info.color}66`, color: info.color, fontSize: 13 }}
              >
                <span>{info.emoji}</span>
                <span>{ms}ms</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
