import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Bird,
  Circle,
  Drum,
  Laugh,
  Music2,
  Play,
  Sparkles,
  Square,
  Trash2,
  Zap,
  Orbit,
  Disc,
  Music,
  Music3,
  Music4,
  AudioWaveform,
  BoomBox,
} from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame } from '../shared/types';
import {
  BEAT_STEPS,
  createEmptyLoopPattern,
  getBeatKeyAction,
  type MonsterRowId,
  TEMPO_BPMS,
  type TempoPreset,
  toggleLoopStep,
} from './gameLogic';

const PAD_ICONS = [
  Drum,
  AudioLines,
  AudioWaveform,
  BoomBox,
  Sparkles,
  Disc,
  Drum,
  Drum,
  Music2,
  Music,
  Music3,
  Music4,
  Bird,
  Orbit,
  Zap,
  Laugh,
];
const MONSTER_ROWS: readonly MonsterRowId[] = ['dino', 'frog', 'cat', 'bot'];

export function BeatMonsterJamGame({ runtime }: MiniGameProps) {
  const [loopPlaying, setLoopPlaying] = useState(false);
  const [recordMode, setRecordMode] = useState(false);
  const [tempo, setTempo] = useState<TempoPreset>('medium');
  const [currentStep, setCurrentStep] = useState(0);
  const [pattern, setPattern] = useState<boolean[][]>(() => createEmptyLoopPattern());
  const [bouncingMonsters, setBouncingMonsters] = useState<Record<MonsterRowId, number>>({
    dino: 0,
    frog: 0,
    cat: 0,
    bot: 0,
  });
  const [flashingKeys, setFlashingKeys] = useState<Record<number, boolean>>({});

  const patternRef = useRef<boolean[][]>(pattern);
  const stepRef = useRef(0);
  const recordRef = useRef(false);
  const loopPlayingRef = useRef(false);

  patternRef.current = pattern;
  stepRef.current = currentStep;
  recordRef.current = recordMode;
  loopPlayingRef.current = loopPlaying;

  const triggerKeySoundAndVisual = useCallback(
    (uiIndex: number) => {
      const action = getBeatKeyAction(uiIndex);
      if (action.sound.kind === 'cue') {
        runtime.sound.play(action.sound.cue, action.sound.pitchIndex);
      } else {
        runtime.sound.playNote(action.sound.keyIndex, action.sound.style);
      }

      setBouncingMonsters((prev) => ({
        ...prev,
        [action.monster]: prev[action.monster] + 1,
      }));
      setFlashingKeys((prev) => ({ ...prev, [uiIndex]: true }));
      window.setTimeout(() => {
        setFlashingKeys((prev) => {
          const next = { ...prev };
          delete next[uiIndex];
          return next;
        });
      }, 170);
    },
    [runtime],
  );

  const handlePadPress = useCallback(
    (uiIndex: number) => {
      runtime.sound.unlock();
      triggerKeySoundAndVisual(uiIndex);

      if (recordRef.current) {
        if (!loopPlayingRef.current) {
          setLoopPlaying(true);
          loopPlayingRef.current = true;
        }
        setPattern((prev) => {
          const next = toggleLoopStep(prev, stepRef.current, uiIndex);
          patternRef.current = next;
          return next;
        });
      }
    },
    [runtime, triggerKeySoundAndVisual],
  );

  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      if (!ev.pressed) return;
      handlePadPress(ev.uiIndex);
    });
  }, [handlePadPress, runtime]);

  // 8-Step Loop Sequencer Clock
  useEffect(() => {
    if (!loopPlaying) return;
    const bpm = TEMPO_BPMS[tempo];
    const stepDurationMs = Math.round(60_000 / bpm / 2); // Eighth-note groove!

    const id = window.setInterval(() => {
      const nextStep = (stepRef.current + 1) % BEAT_STEPS;
      stepRef.current = nextStep;
      setCurrentStep(nextStep);

      const activeRow = patternRef.current[nextStep];
      if (activeRow) {
        for (let k = 0; k < 16; k++) {
          if (activeRow[k]) {
            triggerKeySoundAndVisual(k);
          }
        }
      }
    }, stepDurationMs);

    return () => window.clearInterval(id);
  }, [loopPlaying, tempo, triggerKeySoundAndVisual]);

  // Sync Keybow 4x4 LEDs (launchpad glow + live playhead column sweep!)
  useEffect(() => {
    const frame = makeBlankFrame();
    const sweepCol = loopPlaying ? currentStep % 4 : -1;

    for (let i = 0; i < 16; i++) {
      const action = getBeatKeyAction(i);
      const isFlash = Boolean(flashingKeys[i]);
      const isInStep = loopPlaying && Boolean(pattern[currentStep]?.[i]);
      const isSweep = loopPlaying && i % 4 === sweepCol;

      if (isFlash || isInStep) {
        frame[i] = [255, 255, 255];
      } else if (isSweep) {
        frame[i] = action.rgb;
      } else {
        frame[i] = [
          Math.round(action.rgb[0] * 0.28),
          Math.round(action.rgb[1] * 0.28),
          Math.round(action.rgb[2] * 0.28),
        ];
      }
    }
    runtime.setFrame(frame);
  }, [currentStep, flashingKeys, loopPlaying, pattern, runtime]);

  useEffect(() => {
    runtime.setMascot('dancing', 'Jam with the Beat Monsters! 🥁🎵');
    return () => {
      runtime.clearKeys();
    };
  }, [runtime]);

  const toggleLoop = () => {
    runtime.sound.unlock();
    if (loopPlaying) setRecordMode(false);
    setLoopPlaying(!loopPlaying);
  };

  const toggleRecord = () => {
    runtime.sound.unlock();
    const next = !recordMode;
    setRecordMode(next);
    if (next) setLoopPlaying(true);
    runtime.setMascot(
      next ? 'excited' : 'dancing',
      next ? 'Recording your beat! 🔴' : 'Jamming! 🥁',
    );
  };

  const clearLoop = () => {
    runtime.sound.play('pop', 2);
    const blank = createEmptyLoopPattern();
    patternRef.current = blank;
    setPattern(blank);
  };

  const cycleTempo = () => {
    runtime.sound.unlock();
    runtime.sound.play('tap', 6);
    setTempo((t) => (t === 'slow' ? 'medium' : t === 'medium' ? 'fast' : 'slow'));
  };
  return (
    <div className="arcade-stage band">
      <div className="game-row">
        <button
          type="button"
          className="arcade-btn"
          aria-pressed={loopPlaying}
          onClick={toggleLoop}
        >
          {loopPlaying ? (
            <>
              <Square size={18} fill="currentColor" /> Stop Loop
            </>
          ) : (
            <>
              <Play size={18} fill="currentColor" /> Loop
            </>
          )}
        </button>
        <button
          type="button"
          className="arcade-btn"
          aria-pressed={recordMode}
          onClick={toggleRecord}
        >
          <Circle size={18} fill="#ff493e" />
          {recordMode ? 'Recording' : 'Record'}
        </button>
        <button type="button" className="arcade-btn" onClick={cycleTempo} title="Change Tempo">
          {tempo === 'slow' ? '🐢' : tempo === 'medium' ? '🐇' : '🚀'} {TEMPO_BPMS[tempo]}
        </button>
        <button type="button" className="arcade-btn" onClick={clearLoop} aria-label="Clear Loop">
          <Trash2 size={18} />
        </button>
      </div>
      <div className="game-row beat-steps" aria-label="8-Step Loop Sequencer">
        {Array.from({ length: BEAT_STEPS }, (_, i) => (
          <span
            key={i}
            data-current={loopPlaying && currentStep === i}
            data-notes={pattern[i]?.some(Boolean)}
          />
        ))}
      </div>
      <div className="beat-kit">
        <div className="beat-band" aria-label="Beat Monster Band">
          {MONSTER_ROWS.map((monster) => (
            <span
              key={monster + bouncingMonsters[monster]}
              className={bouncingMonsters[monster] ? 'arcade-bounce' : ''}
            >
              <GamePicture
                id={monster}
                lit={Object.keys(flashingKeys).some(
                  (i) => getBeatKeyAction(Number(i)).monster === monster,
                )}
              />
            </span>
          ))}
        </div>
        <div className="arcade-grid-4x4" aria-label="Beat Monster 4x4 Pad">
          {Array.from({ length: 16 }, (_, idx) => {
            const action = getBeatKeyAction(idx);
            const Icon = PAD_ICONS[idx];
            return (
              <button
                key={idx}
                type="button"
                className="arcade-tile"
                aria-label={`Beat Pad ${idx + 1}`}
                data-struck={Boolean(flashingKeys[idx])}
                onPointerDown={() => handlePadPress(idx)}
                onClick={(e) => {
                  if (e.detail === 0) handlePadPress(idx);
                }}
                style={{ background: flashingKeys[idx] ? '#fffdf1' : action.hex }}
              >
                <Icon strokeWidth={2.5} />
                {pattern.some((row) => row[idx]) && <span className="beat-recorded" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
