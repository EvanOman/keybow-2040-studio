import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, Hand, Heart, Play, RotateCcw, Trophy, X } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import {
  hslToRgb,
  makeBlankFrame,
  rgbToCss,
  safeLoadStorage,
  safeSaveStorage,
} from '../shared/types';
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
        isRetry
          ? 'Let’s watch again together! 👀'
          : `Watch ${seq.length} firefl${seq.length === 1 ? 'y' : 'ies'}! 👀`,
      );

      const stepMs = Math.max(460, 740 - seq.length * 24);
      const litMs = Math.round(stepMs * 0.65);

      seq.forEach((keyIdx, i) => {
        schedule(
          () => {
            setActiveKey(keyIdx);
            lightSingleKey(keyIdx);
            runtime.sound.playNote(keyIdx, 'marimba');
          },
          380 + i * stepMs,
        );

        schedule(
          () => {
            setActiveKey(null);
            lightSingleKey(null);
          },
          380 + i * stepMs + litMs,
        );
      });

      schedule(
        () => {
          phaseRef.current = 'copying';
          setPhase('copying');
          runtime.setMascot('excited', 'Your turn! Copy the glow! 👆');
        },
        420 + seq.length * stepMs,
      );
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
      key={wobbleTick}
      className={`arcade-stage echo ${wrongKey !== null ? 'arcade-stage-wobble' : ''}`}
    >
      <div className="arcade-header">
        <div
          className="arcade-pill"
          style={{ background: isWatchPhase ? '#ffcf34' : isCopyPhase ? '#65efaa' : undefined }}
        >
          {isWatchPhase ? (
            <>
              <Eye />
              Watch!
            </>
          ) : isCopyPhase ? (
            <>
              <Hand />
              Copy!
            </>
          ) : phase === 'celebrating' ? (
            'Yay!'
          ) : phase === 'gameover' ? (
            `Reached Round ${sequence.length}!`
          ) : (
            <>
              <Eye />→<Hand />
            </>
          )}
        </div>
        <div className="game-row">
          <div className="arcade-pill" aria-label={`${hearts} hearts left`}>
            {Array.from({ length: MAX_HEARTS }, (_, i) => (
              <Heart key={i} size={20} fill={i < hearts ? '#ff544d' : 'none'} />
            ))}
          </div>
          <div className="arcade-pill">
            <Trophy fill="#ffcf34" />
            {record.bestRound}
          </div>
        </div>
      </div>
      <div className="game-row echo-sequence">
        {sequence.map((key, i) => (
          <span
            key={i}
            style={{ background: i < inputIndex ? rgbToCss(fireflyRgb(key)) : undefined }}
          />
        ))}
      </div>
      <div className="arcade-grid-4x4" aria-label="Glow-Echo Musical Fireflies">
        {Array.from({ length: 16 }, (_, idx) => {
          const lit =
            activeKey === idx ||
            phase === 'celebrating' ||
            (phase === 'idle' && [2, 4, 11, 13].includes(idx));
          const wrong = wrongKey === idx;
          const color = rgbToCss(fireflyRgb(idx));
          return (
            <button
              key={idx}
              type="button"
              className="arcade-tile"
              aria-label={`Firefly ${idx + 1}`}
              onClick={() => handlePress(idx)}
              style={{ background: wrong ? '#ff674d' : lit ? color : undefined }}
            >
              {wrong ? (
                <X strokeWidth={4} />
              ) : (
                <span className={lit ? 'arcade-bounce' : ''}>
                  <GamePicture id="glow-echo" lit={lit} />
                </span>
              )}
              {activeKey === idx && <span className="arcade-ring-burst" />}
            </button>
          );
        })}
      </div>
      {(phase === 'idle' || phase === 'gameover') && (
        <div className="game-row">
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
        </div>
      )}
    </div>
  );
}
