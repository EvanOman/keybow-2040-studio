import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Hand, Play, RotateCcw, Star, Trophy, X, Zap } from 'lucide-react';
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
  const readout = phase === 'summary' ? summary.fastestMs : lastMs;
  return (
    <div
      key={wobbleTick}
      className={`arcade-stage lightning ${phase === 'false-start' ? 'arcade-stage-wobble' : ''}`}
    >
      <div className="arcade-header">
        <div className="arcade-pill">
          {Array.from({ length: TOTAL_ROUNDS }, (_, i) => (
            <Zap
              key={i}
              fill={i < timesMs.length ? '#ffcf34' : 'none'}
              opacity={i <= round ? 1 : 0.35}
            />
          ))}
        </div>
        <div className="arcade-pill">
          <Trophy fill="#ffcf34" />
          {record.bestMs !== null ? `${record.bestMs} ms` : '—'}
        </div>
      </div>
      <div className="game-split">
        <div className="game-instrument">
          <svg viewBox="0 0 240 138" className="zap-dial" aria-label="Lightning Rocket Speedometer">
            <path
              d="M5 133V120a115 115 0 0 1 230 0V133Z"
              fill="#fffdf1"
              stroke="currentColor"
              strokeWidth="4"
            />
            {['#6fd3fb', '#44d58d', '#ffcf34', '#ff7048'].map((color, i) => (
              <path
                key={i}
                transform={`rotate(${i * 45} 120 120)`}
                d="M24 120A96 96 0 0 1 52.12 52.12"
                stroke={color}
                fill="none"
                strokeWidth="20"
              />
            ))}
            {Array.from({ length: 17 }, (_, i) => (
              <path
                key={i}
                d={i % 4 === 0 ? 'M15 120H36' : 'M15 120H24'}
                strokeWidth="3"
                stroke="currentColor"
                transform={`rotate(${i * 11.25} 120 120)`}
              />
            ))}
            <g
              transform={`rotate(${needlePct * 1.8 - 90} 120 120)`}
              style={{ transition: 'transform 200ms ease-out' }}
            >
              <path
                d="M112 120L120 21L128 120Z"
                fill="#ff493e"
                stroke="currentColor"
                strokeWidth="3"
              />
            </g>
            <circle cx="120" cy="120" r="10" fill="currentColor" />
          </svg>
          <strong className="zap-readout">
            {phase === 'charging' ? (
              <>
                <Hand /> Wait…
              </>
            ) : phase === 'false-start' ? (
              <>
                <X /> Too early!
              </>
            ) : phase === 'go' ? (
              <>
                <Zap fill="#ffcf34" />
                ZAP!
              </>
            ) : readout !== null ? (
              `${readout} ms`
            ) : (
              'Ready?'
            )}
          </strong>
          {phase === 'round-hit' && lastTier && (
            <span className="arcade-pill arcade-bounce">
              {lastTier.emoji} {lastTier.label}
            </span>
          )}
          {phase === 'summary' && (
            <span>
              Best: {summary.fastestMs} ms · Avg: {summary.averageMs} ms
            </span>
          )}
          {(phase === 'idle' || phase === 'summary') && (
            <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
              {phase === 'idle' ? (
                <>
                  <Play fill="currentColor" />
                  Play!
                </>
              ) : (
                <>
                  <RotateCcw />
                  Play Again!
                </>
              )}
            </button>
          )}
        </div>
        <div className="arcade-grid-4x4" aria-label="Lightning Zap 4x4 Grid">
          {Array.from({ length: 16 }, (_, idx) => {
            const isTarget = phase === 'go' && targetKey === idx;
            const isSpark = sparkKey === idx && phase === 'round-hit';
            const isWrong = wrongFlashKey === idx;
            const charging = phase === 'charging' && Math.floor(idx / 4) === chargeWave % 4;
            const preview = phase === 'idle' && [5, 6, 9, 10].includes(idx);
            return (
              <button
                key={idx}
                type="button"
                className="arcade-tile"
                aria-label={`Key ${idx + 1}`}
                onClick={() => handleKeyPress(idx)}
                style={{
                  background: isTarget
                    ? '#43edba'
                    : isSpark
                      ? '#ffcf34'
                      : isWrong
                        ? '#ff8066'
                        : charging
                          ? '#7ab9e4'
                          : undefined,
                }}
              >
                {(isTarget || preview) && (
                  <span className={isTarget ? 'arcade-pulse' : ''}>
                    <GamePicture id="lightning-zap" />
                  </span>
                )}
                {isSpark && (
                  <>
                    <Star fill="#fffdf1" />
                    <span className="arcade-ring-burst" />
                  </>
                )}
                {isWrong && <X strokeWidth={4} />}
              </button>
            );
          })}
        </div>
      </div>
      <div className="game-row zap-splits">
        {timesMs.map((ms, i) => (
          <span key={i} className="arcade-pill">
            {classifyReactionMs(ms).emoji} {ms}ms
          </span>
        ))}
      </div>
    </div>
  );
}
