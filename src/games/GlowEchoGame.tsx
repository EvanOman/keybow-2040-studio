import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Hand, Heart, Play, RotateCcw, Trophy } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { hslToRgb, makeBlankFrame, rgbToCss, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  appendEchoStep,
  type EchoRecord,
  evaluateEchoInput,
  isEchoRecord,
  STORAGE_KEYS,
} from './gameLogic';

const MAX_HEARTS = 3;

function fireflyRgb(idx: number) {
  return hslToRgb((idx * 22.5 + 10) % 360, 0.95, 0.56);
}

function FireflySvg({ lit, color }: { lit: boolean; color: string }) {
  return (
    <svg viewBox="0 0 64 64" width="84%" height="84%" aria-hidden="true">
      {/* Wings */}
      <ellipse
        cx="21"
        cy="26"
        rx="12"
        ry="7"
        transform="rotate(-24 21 26)"
        fill={lit ? '#ffffff' : 'rgba(255,255,255,0.28)'}
        opacity={lit ? 0.9 : 0.45}
      />
      <ellipse
        cx="43"
        cy="26"
        rx="12"
        ry="7"
        transform="rotate(24 43 26)"
        fill={lit ? '#ffffff' : 'rgba(255,255,255,0.28)'}
        opacity={lit ? 0.9 : 0.45}
      />
      {/* Glowing Tail */}
      <circle
        cx="32"
        cy="43"
        r={lit ? 14 : 9}
        fill={color}
        opacity={lit ? 1 : 0.38}
      />
      {/* Cute Head */}
      <circle cx="32" cy="24" r="9" fill="#231f44" stroke={color} strokeWidth="2.5" />
      <circle cx="29" cy="23" r="2.2" fill="#ffffff" />
      <circle cx="35" cy="23" r="2.2" fill="#ffffff" />
      {lit && (
        <text x="45" y="18" fontSize="16">
          🎵
        </text>
      )}
    </svg>
  );
}

type EchoPhase = 'idle' | 'watching' | 'copying' | 'replaying' | 'celebrating' | 'gameover';

export function GlowEchoGame({ runtime }: MiniGameProps) {
  const [phase, setPhase] = useState<EchoPhase>('idle');
  const [sequence, setSequence] = useState<number[]>([]);
  const [inputIndex, setInputIndex] = useState(0);
  const [activeKey, setActiveKey] = useState<number | null>(null);
  const [wrongKey, setWrongKey] = useState<number | null>(null);
  const [hearts, setHearts] = useState(MAX_HEARTS);
  const [wobbleTick, setWobbleTick] = useState(0);
  const [record, setRecord] = useState<EchoRecord>(() =>
    safeLoadStorage<EchoRecord>(STORAGE_KEYS.echo, { bestRound: 0 }, isEchoRecord),
  );

  const phaseRef = useRef<EchoPhase>('idle');
  const seqRef = useRef<number[]>([]);
  const inputIdxRef = useRef(0);
  const heartsRef = useRef(MAX_HEARTS);
  const timersRef = useRef<number[]>([]);

  phaseRef.current = phase;
  seqRef.current = sequence;
  inputIdxRef.current = inputIndex;
  heartsRef.current = hearts;

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(fn, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  const lightSingleKey = useCallback(
    (keyIndex: number | null) => {
      const frame = makeBlankFrame();
      if (keyIndex !== null) {
        frame[keyIndex] = fireflyRgb(keyIndex);
      }
      runtime.setFrame(frame);
    },
    [runtime],
  );

  const playSequence = useCallback(
    (seq: readonly number[], isRetry = false) => {
      clearTimers();
      phaseRef.current = isRetry ? 'replaying' : 'watching';
      setPhase(isRetry ? 'replaying' : 'watching');
      setInputIndex(0);
      inputIdxRef.current = 0;
      setActiveKey(null);
      setWrongKey(null);

      runtime.setMascot(
        'thinking',
        isRetry ? 'Let’s watch again together! 👀' : `Watch ${seq.length} firefl${seq.length === 1 ? 'y' : 'ies'}! 👀`,
      );

      const stepMs = Math.max(460, 740 - seq.length * 24);
      const litMs = Math.round(stepMs * 0.65);

      seq.forEach((keyIdx, i) => {
        schedule(() => {
          setActiveKey(keyIdx);
          lightSingleKey(keyIdx);
          runtime.sound.playNote(keyIdx, 'marimba');
        }, 380 + i * stepMs);

        schedule(() => {
          setActiveKey(null);
          lightSingleKey(null);
        }, 380 + i * stepMs + litMs);
      });

      schedule(() => {
        phaseRef.current = 'copying';
        setPhase('copying');
        runtime.setMascot('excited', 'Your turn! Copy the glow! 👆');
      }, 420 + seq.length * stepMs);
    },
    [clearTimers, lightSingleKey, runtime, schedule],
  );

  const startGame = useCallback(() => {
    runtime.sound.unlock();
    clearTimers();
    const firstSeq = appendEchoStep([]);
    seqRef.current = firstSeq;
    heartsRef.current = MAX_HEARTS;
    setSequence(firstSeq);
    setHearts(MAX_HEARTS);
    setInputIndex(0);
    playSequence(firstSeq, false);
  }, [clearTimers, playSequence, runtime]);

  const handlePress = useCallback(
    (uiIndex: number) => {
      runtime.sound.unlock();
      if (phaseRef.current === 'idle' || phaseRef.current === 'gameover') {
        startGame();
        return;
      }
      if (phaseRef.current !== 'copying') return;

      const evalResult = evaluateEchoInput(seqRef.current, inputIdxRef.current, uiIndex);

      if (evalResult.outcome === 'wrong-note') {
        setWrongKey(uiIndex);
        setWobbleTick((t) => t + 1);
        runtime.sound.play('boing');
        const nextHearts = Math.max(0, heartsRef.current - 1);
        heartsRef.current = nextHearts;
        setHearts(nextHearts);

        const errFrame = makeBlankFrame();
        errFrame[uiIndex] = [255, 65, 95];
        runtime.setFrame(errFrame);

        if (nextHearts <= 0) {
          clearTimers();
          phaseRef.current = 'gameover';
          setPhase('gameover');
          const completed = Math.max(0, seqRef.current.length - 1);
          runtime.setMascot('happy', `Awesome! You sang ${completed} notes! 🎵`);
          schedule(() => {
            setWrongKey(null);
            lightSingleKey(null);
          }, 600);
        } else {
          // Gentle mercy replay of the current sequence!
          runtime.setMascot('oops', 'Oops! Watch one more time! 💖');
          schedule(() => {
            setWrongKey(null);
            playSequence(seqRef.current, true);
          }, 820);
        }
        return;
      }

      // Correct note!
      setActiveKey(uiIndex);
      lightSingleKey(uiIndex);
      runtime.sound.playNote(uiIndex, 'marimba');

      schedule(() => {
        setActiveKey((cur) => (cur === uiIndex ? null : cur));
        if (phaseRef.current === 'copying') {
          lightSingleKey(null);
        }
      }, 280);

      if (evalResult.outcome === 'step-ok') {
        inputIdxRef.current = evalResult.nextIndex;
        setInputIndex(evalResult.nextIndex);
        return;
      }

      // Round complete!
      const clearedRound = seqRef.current.length;
      phaseRef.current = 'celebrating';
      setPhase('celebrating');
      inputIdxRef.current = clearedRound;
      setInputIndex(clearedRound);

      runtime.sound.play('sparkle');
      runtime.setMascot('cheering', `Round ${clearedRound} glowing! ✨`);
      if (clearedRound >= 3) {
        runtime.triggerConfetti();
      }

      // Rainbow celebration wave on Keybow
      const celebFrame = makeBlankFrame();
      for (let i = 0; i < 16; i++) celebFrame[i] = fireflyRgb(i);
      runtime.setFrame(celebFrame);

      setRecord((prev) => {
        const updated: EchoRecord = { bestRound: Math.max(prev.bestRound, clearedRound) };
        safeSaveStorage(STORAGE_KEYS.echo, updated);
        return updated;
      });

      schedule(() => {
        const nextSeq = appendEchoStep(seqRef.current);
        seqRef.current = nextSeq;
        setSequence(nextSeq);
        playSequence(nextSeq, false);
      }, 1050);
    },
    [clearTimers, lightSingleKey, playSequence, runtime, schedule, startGame],
  );

  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      if (!ev.pressed) return;
      handlePress(ev.uiIndex);
    });
  }, [handlePress, runtime]);

  // Idle firefly twinkle
  useEffect(() => {
    if (phase !== 'idle') return;
    runtime.setMascot('happy', 'Watch & copy the musical fireflies! 🎵');
    const frame = makeBlankFrame();
    for (let i = 0; i < 16; i++) {
      const [r, g, b] = fireflyRgb(i);
      frame[i] = [Math.round(r * 0.25), Math.round(g * 0.25), Math.round(b * 0.25)];
    }
    runtime.setFrame(frame);
  }, [phase, runtime]);

  useEffect(() => {
    return () => {
      clearTimers();
      runtime.clearKeys();
    };
  }, [clearTimers, runtime]);

  const isWatchPhase = phase === 'watching' || phase === 'replaying';
  const isCopyPhase = phase === 'copying';

  return (
    <div
      key={`echo-${wobbleTick}`}
      className={`arcade-stage ${wobbleTick > 0 && wrongKey !== null ? 'arcade-stage-wobble' : ''}`}
      style={{
        background:
          'radial-gradient(circle at 50% 18%, rgba(88, 66, 198, 0.35), rgba(14, 13, 36, 0.97) 70%)',
      }}
    >
      {/* Top Bar: Clear Turn Badge + Mercy Hearts + Trophy */}
      <div className="arcade-header">
        <div
          className={`arcade-pill ${isWatchPhase || isCopyPhase ? 'arcade-pulse' : ''}`}
          style={{
            fontSize: 18,
            background: isWatchPhase
              ? 'rgba(157, 123, 255, 0.28)'
              : isCopyPhase
                ? 'rgba(73, 230, 124, 0.26)'
                : 'rgba(255, 255, 255, 0.08)',
            borderColor: isWatchPhase
              ? '#9d7bff'
              : isCopyPhase
                ? '#49e67c'
                : 'rgba(255, 255, 255, 0.16)',
            color: isWatchPhase ? '#d9ccff' : isCopyPhase ? '#7dffaa' : '#f8f7ff',
          }}
        >
          {isWatchPhase ? (
            <>
              <Eye size={20} />
              <span>👀 Watch!</span>
            </>
          ) : isCopyPhase ? (
            <>
              <Hand size={20} />
              <span>👆 Copy!</span>
            </>
          ) : phase === 'celebrating' ? (
            <span>✨ Yay!</span>
          ) : (
            <span>🎵 Glow-Echo</span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          {/* 3 Mercy Hearts */}
          <div className="arcade-pill" aria-label={`${hearts} hearts left`}>
            {Array.from({ length: MAX_HEARTS }, (_, i) => (
              <Heart
                key={i}
                size={18}
                fill={i < hearts ? '#ff5ca8' : 'transparent'}
                stroke={i < hearts ? '#ff5ca8' : 'rgba(255,255,255,0.28)'}
              />
            ))}
          </div>

          <div className="arcade-pill" style={{ color: '#ffd24c' }}>
            <Trophy size={16} />
            <span>{record.bestRound}</span>
          </div>
        </div>
      </div>

      {/* Sequence Progress Dots */}
      {sequence.length > 0 && (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          {sequence.map((keyIdx, i) => {
            const done = i < inputIndex;
            const color = rgbToCss(fireflyRgb(keyIdx));
            return (
              <div
                key={i}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  background: done ? color : 'rgba(255,255,255,0.14)',
                  border: `2px solid ${done ? '#ffffff' : 'rgba(255,255,255,0.28)'}`,
                  boxShadow: done ? `0 0 12px ${color}` : 'none',
                  transition: 'all 180ms ease',
                }}
              />
            );
          })}
        </div>
      )}

      {/* 4x4 Musical Firefly Choir */}
      <div className="arcade-grid-4x4" aria-label="Glow-Echo Musical Fireflies">
        {Array.from({ length: 16 }, (_, idx) => {
          const isLit = activeKey === idx;
          const isWrong = wrongKey === idx;
          const color = rgbToCss(fireflyRgb(idx));

          return (
            <button
              key={idx}
              type="button"
              className={`arcade-tile ${isLit ? 'arcade-bounce' : ''}`}
              onClick={() => handlePress(idx)}
              style={{
                background: isLit
                  ? `radial-gradient(circle, ${color} 0%, rgba(25,20,58,0.85) 90%)`
                  : isWrong
                    ? 'rgba(255, 85, 102, 0.5)'
                    : 'rgba(255, 255, 255, 0.05)',
                borderColor: isLit
                  ? '#ffffff'
                  : isWrong
                    ? '#ff5566'
                    : 'rgba(255, 255, 255, 0.14)',
                boxShadow: isLit ? `0 0 28px ${color}` : 'none',
              }}
              aria-label={`Firefly ${idx + 1}`}
            >
              <FireflySvg lit={isLit} color={color} />
              {isLit && <span className="arcade-ring-burst" style={{ color }} />}
            </button>
          );
        })}
      </div>

      {/* Start / Replay CTA */}
      {(phase === 'idle' || phase === 'gameover') && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          {phase === 'gameover' && (
            <div className="arcade-pill" style={{ fontSize: 18, color: '#38e2c4' }}>
              <span>🎵 Reached Round {sequence.length}!</span>
            </div>
          )}
          <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
            {phase === 'gameover' ? <RotateCcw size={20} /> : <Play size={22} fill="currentColor" />}
            <span>{phase === 'gameover' ? 'Play Again!' : 'Play!'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
