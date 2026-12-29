import { useCallback, useEffect, useRef, useState } from 'react';
import { Circle, Play, Square, Trash2 } from 'lucide-react';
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

function BeatMonsterSvg({
  id,
  bouncing,
}: {
  id: MonsterRowId;
  bouncing: boolean;
}) {
  const palette: Record<MonsterRowId, { body: string; accent: string; badge: string }> = {
    dino: { body: '#ff5676', accent: '#ffd24c', badge: '🥁' },
    frog: { body: '#48e87e', accent: '#b7ffcb', badge: '💥' },
    cat: { body: '#38e2dc', accent: '#b8fffb', badge: '🎵' },
    bot: { body: '#ffce3e', accent: '#9d7bff', badge: '🦆' },
  };
  const p = palette[id];

  return (
    <div
      className={bouncing ? 'arcade-bounce' : ''}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 4,
        padding: '10px 8px',
        borderRadius: 20,
        background: bouncing ? `${p.body}33` : 'rgba(255,255,255,0.05)',
        border: `2px solid ${bouncing ? p.body : 'rgba(255,255,255,0.12)'}`,
        boxShadow: bouncing ? `0 0 22px ${p.body}66` : 'none',
        transition: 'background 120ms ease, border-color 120ms ease',
      }}
    >
      <svg viewBox="0 0 72 72" width="64" height="64" aria-hidden="true">
        {id === 'dino' && (
          <>
            {/* Dino Spikes */}
            <polygon points="16,24 22,12 28,22" fill={p.accent} />
            <polygon points="28,18 36,6 44,18" fill={p.accent} />
            <polygon points="44,22 50,12 56,24" fill={p.accent} />
            <rect x="16" y="20" width="40" height="40" rx="18" fill={p.body} />
          </>
        )}
        {id === 'frog' && (
          <>
            <circle cx="24" cy="22" r="10" fill={p.body} />
            <circle cx="48" cy="22" r="10" fill={p.body} />
            <ellipse cx="36" cy="42" rx="24" ry="18" fill={p.body} />
          </>
        )}
        {id === 'cat' && (
          <>
            <polygon points="16,30 20,10 34,24" fill={p.body} />
            <polygon points="56,30 52,10 38,24" fill={p.body} />
            <circle cx="36" cy="40" r="21" fill={p.body} />
          </>
        )}
        {id === 'bot' && (
          <>
            <line x1="36" y1="8" x2="36" y2="20" stroke={p.accent} strokeWidth="4" strokeLinecap="round" />
            <circle cx="36" cy="8" r="5" fill={p.accent} />
            <rect x="16" y="20" width="40" height="38" rx="12" fill={p.body} />
          </>
        )}

        {/* Expressive Eyes & Mouth */}
        <circle cx="28" cy="36" r="4.5" fill="#ffffff" />
        <circle cx="44" cy="36" r="4.5" fill="#ffffff" />
        <circle cx="28.5" cy="36" r="2.2" fill="#131126" />
        <circle cx="44.5" cy="36" r="2.2" fill="#131126" />
        {bouncing ? (
          <ellipse cx="36" cy="48" rx="7" ry="6" fill="#131126" />
        ) : (
          <path
            d="M 28 47 Q 36 53 44 47"
            fill="none"
            stroke="#131126"
            strokeWidth="3"
            strokeLinecap="round"
          />
        )}
      </svg>
      <span style={{ fontSize: 18 }}>{p.badge}</span>
    </div>
  );
}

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
    const stepDurationMs = Math.round((60_000 / bpm) / 2); // Eighth-note groove!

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
    setLoopPlaying((p) => {
      const next = !p;
      if (!next) setRecordMode(false);
      return next;
    });
  };

  const toggleRecord = () => {
    runtime.sound.unlock();
    setRecordMode((r) => {
      const next = !r;
      if (next && !loopPlaying) setLoopPlaying(true);
      runtime.setMascot(next ? 'excited' : 'dancing', next ? 'Recording your beat! 🔴' : 'Jamming! 🥁');
      return next;
    });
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
    <div
      className="arcade-stage"
      style={{
        background:
          'radial-gradient(circle at 50% 10%, rgba(255, 92, 168, 0.26), rgba(20, 16, 46, 0.97) 72%)',
      }}
    >
      {/* Compact Icon-First Loop Controls (4 controls max!) */}
      <div className="arcade-header">
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="arcade-btn"
            onClick={toggleLoop}
            style={{
              background: loopPlaying ? 'rgba(73, 230, 124, 0.25)' : undefined,
              borderColor: loopPlaying ? '#49e67c' : undefined,
              color: loopPlaying ? '#7dffaa' : undefined,
            }}
          >
            {loopPlaying ? <Square size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
            <span>{loopPlaying ? 'Stop Loop' : 'Loop'}</span>
          </button>

          <button
            type="button"
            className="arcade-btn"
            onClick={toggleRecord}
            style={{
              background: recordMode ? 'rgba(255, 85, 102, 0.3)' : undefined,
              borderColor: recordMode ? '#ff5566' : undefined,
              color: recordMode ? '#ff8b96' : undefined,
            }}
          >
            <Circle size={16} fill={recordMode ? '#ff5566' : 'transparent'} stroke="#ff5566" />
            <span>{recordMode ? 'Recording' : 'Record'}</span>
          </button>

          <button type="button" className="arcade-btn" onClick={cycleTempo} title="Change Tempo">
            <span>{tempo === 'slow' ? '🐢' : tempo === 'medium' ? '🐇' : '🚀'}</span>
            <span>{TEMPO_BPMS[tempo]}</span>
          </button>

          <button type="button" className="arcade-btn" onClick={clearLoop} aria-label="Clear Loop">
            <Trash2 size={18} />
          </button>
        </div>
      </div>

      {/* 4 Dancing Beat Monsters Stage */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 10,
        }}
        aria-label="Beat Monster Band"
      >
        {MONSTER_ROWS.map((monsterId) => (
          <BeatMonsterSvg
            key={`${monsterId}-${bouncingMonsters[monsterId]}`}
            id={monsterId}
            bouncing={bouncingMonsters[monsterId] > 0}
          />
        ))}
      </div>

      {/* 8-Step Glowing Loop Playhead */}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }} aria-label="8-Step Loop Sequencer">
        {Array.from({ length: BEAT_STEPS }, (_, stepIdx) => {
          const isCurrent = loopPlaying && currentStep === stepIdx;
          const hasNotes = pattern[stepIdx]?.some(Boolean) ?? false;
          return (
            <div
              key={stepIdx}
              style={{
                width: 28,
                height: 12,
                borderRadius: 999,
                background: isCurrent
                  ? '#38e2c4'
                  : hasNotes
                    ? '#ffd24c'
                    : 'rgba(255,255,255,0.14)',
                boxShadow: isCurrent ? '0 0 14px #38e2c4' : 'none',
                transition: 'all 100ms ease',
              }}
            />
          );
        })}
      </div>

      {/* 4x4 Interactive Launchpad Mirror */}
      <div className="arcade-grid-4x4" aria-label="Beat Monster 4x4 Pad">
        {Array.from({ length: 16 }, (_, idx) => {
          const action = getBeatKeyAction(idx);
          const isFlashing = Boolean(flashingKeys[idx]);
          const recordedCount = pattern.reduce((acc, row) => acc + (row[idx] ? 1 : 0), 0);

          return (
            <button
              key={idx}
              type="button"
              className={`arcade-tile ${isFlashing ? 'arcade-bounce' : ''}`}
              onPointerDown={() => handlePadPress(idx)}
              style={{
                background: isFlashing
                  ? action.hex
                  : `linear-gradient(145deg, ${action.hex}44, rgba(24, 20, 52, 0.85))`,
                borderColor: isFlashing ? '#ffffff' : `${action.hex}88`,
                boxShadow: isFlashing ? `0 0 24px ${action.hex}` : 'none',
                color: isFlashing ? '#131126' : '#f8f7ff',
              }}
              aria-label={`Beat Pad ${idx + 1}`}
            >
              <span style={{ fontSize: 26 }}>{action.emoji}</span>
              {recordedCount > 0 && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: 5,
                    right: 7,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#ffd24c',
                    boxShadow: '0 0 6px #ffd24c',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
