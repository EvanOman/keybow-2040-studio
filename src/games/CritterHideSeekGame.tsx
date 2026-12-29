import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Sparkles, Trophy } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  classifyCritterHeat,
  type CritterHeatInfo,
  type CritterRecord,
  isCritterRecord,
  STORAGE_KEYS,
} from './gameLogic';

function PuppyCritterSvg({ peekLevel }: { peekLevel: number }) {
  // peekLevel 0..100 moves cute puppy higher out of the bush!
  const yOffset = Math.round(36 - (peekLevel / 100) * 34);
  return (
    <svg viewBox="0 0 96 96" width="92" height="92" aria-label="Peeking Puppy Critter">
      {/* Peeking Puppy */}
      <g
        transform={`translate(0, ${yOffset})`}
        style={{ transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)' }}
      >
        {/* Floppy Ears */}
        <ellipse cx="22" cy="40" rx="11" ry="18" transform="rotate(14 22 40)" fill="#ff9f43" />
        <ellipse cx="74" cy="40" rx="11" ry="18" transform="rotate(-14 74 40)" fill="#ff9f43" />
        {/* Head */}
        <circle cx="48" cy="42" r="24" fill="#ffd275" />
        {/* Cute Spot */}
        <circle cx="38" cy="36" r="8" fill="#ff9f43" opacity="0.55" />
        {/* Sparkly Eyes */}
        <circle cx="38" cy="38" r="4.5" fill="#131126" />
        <circle cx="58" cy="38" r="4.5" fill="#131126" />
        <circle cx="39.5" cy="36.5" r="1.5" fill="#ffffff" />
        <circle cx="59.5" cy="36.5" r="1.5" fill="#ffffff" />
        {/* Nose & Smile */}
        <ellipse cx="48" cy="46" rx="5" ry="3.5" fill="#131126" />
        <path
          d="M 41 52 Q 48 58 55 52"
          fill="none"
          stroke="#131126"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </g>
      {/* Cozy Front Bush */}
      <path
        d="M 10 86 Q 16 62 34 68 Q 48 56 62 68 Q 80 62 86 86 Z"
        fill="#28b878"
        stroke="#49e67c"
        strokeWidth="2.5"
      />
    </svg>
  );
}

export function CritterHideSeekGame({ runtime }: MiniGameProps) {
  const [secretKey, setSecretKey] = useState<number>(() => Math.floor(Math.random() * 16));
  const [revealed, setRevealed] = useState<Record<number, CritterHeatInfo>>({});
  const [lastHeat, setLastHeat] = useState<CritterHeatInfo | null>(null);
  const [guesses, setGuesses] = useState(0);
  const [found, setFound] = useState(false);
  const [celebrateTick, setCelebrateTick] = useState(0);
  const [record, setRecord] = useState<CritterRecord>(() =>
    safeLoadStorage<CritterRecord>(
      STORAGE_KEYS.critter,
      { foundTotal: 0, fewestGuesses: null },
      isCritterRecord,
    ),
  );

  const secretRef = useRef(secretKey);
  const revealedRef = useRef<Record<number, CritterHeatInfo>>({});
  const guessesRef = useRef(0);
  const foundRef = useRef(false);

  secretRef.current = secretKey;
  revealedRef.current = revealed;
  guessesRef.current = guesses;
  foundRef.current = found;

  const syncLeds = useCallback(
    (map: Record<number, CritterHeatInfo>, isFound: boolean, tick: number) => {
      const frame = makeBlankFrame();
      if (isFound) {
        for (let i = 0; i < 16; i++) {
          const isSecret = i === secretRef.current;
          frame[i] = isSecret
            ? [255, 255, 255]
            : (i + tick) % 2 === 0
              ? [255, 215, 50]
              : [56, 226, 196];
        }
      } else {
        for (let i = 0; i < 16; i++) {
          const info = map[i];
          frame[i] = info ? info.rgb : [16, 46, 36]; // Cozy leafy bush glow
        }
      }
      runtime.setFrame(frame);
    },
    [runtime],
  );

  const startNewRound = useCallback(() => {
    runtime.sound.unlock();
    const nextSecret = Math.floor(Math.random() * 16);
    secretRef.current = nextSecret;
    revealedRef.current = {};
    guessesRef.current = 0;
    foundRef.current = false;

    setSecretKey(nextSecret);
    setRevealed({});
    setLastHeat(null);
    setGuesses(0);
    setFound(false);
    syncLeds({}, false, 0);

    runtime.sound.play('pop', 5);
    runtime.setMascot('thinking', 'Where is the glowing puppy hiding? 🐾');
  }, [runtime, syncLeds]);

  const handleGuess = useCallback(
    (uiIndex: number) => {
      runtime.sound.unlock();
      if (foundRef.current) {
        startNewRound();
        return;
      }

      const heatInfo = classifyCritterHeat(uiIndex, secretRef.current);
      const isNewTile = !revealedRef.current[uiIndex];
      const nextGuesses = isNewTile ? guessesRef.current + 1 : guessesRef.current;

      const nextMap = { ...revealedRef.current, [uiIndex]: heatInfo };
      revealedRef.current = nextMap;
      guessesRef.current = nextGuesses;

      setRevealed(nextMap);
      setLastHeat(heatInfo);
      setGuesses(nextGuesses);

      if (heatInfo.heat === 'found') {
        foundRef.current = true;
        setFound(true);
        runtime.sound.play('win');
        runtime.sound.play('giggle');
        runtime.triggerConfetti();
        runtime.setMascot('cheering', `FOUND IN ${nextGuesses} TR${nextGuesses === 1 ? 'Y' : 'IES'}! 🐾🎉`);
        syncLeds(nextMap, true, 0);

        setRecord((prev) => {
          const updated: CritterRecord = {
            foundTotal: prev.foundTotal + 1,
            fewestGuesses:
              prev.fewestGuesses === null
                ? nextGuesses
                : Math.min(prev.fewestGuesses, nextGuesses),
          };
          safeSaveStorage(STORAGE_KEYS.critter, updated);
          return updated;
        });
      } else {
        runtime.sound.play(heatInfo.cue);
        syncLeds(nextMap, false, 0);
        if (heatInfo.heat === 'hot') {
          runtime.setMascot('excited', 'SUPER HOT!! Right next door! 🔥');
        } else if (heatInfo.heat === 'warm') {
          runtime.setMascot('happy', 'Getting warm! Keep sniffing! ☀️');
        } else {
          runtime.setMascot('thinking', `${heatInfo.label} Try somewhere else! ${heatInfo.emoji}`);
        }
      }
    },
    [runtime, startNewRound, syncLeds],
  );

  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      if (!ev.pressed) return;
      handleGuess(ev.uiIndex);
    });
  }, [handleGuess, runtime]);

  // Rainbow pulse after found
  useEffect(() => {
    if (!found) return;
    const id = window.setInterval(() => {
      setCelebrateTick((t) => {
        const next = (t + 1) % 8;
        syncLeds(revealedRef.current, true, next);
        return next;
      });
    }, 180);
    return () => window.clearInterval(id);
  }, [found, syncLeds]);

  useEffect(() => {
    syncLeds({}, false, 0);
    runtime.setMascot('thinking', 'Press any button to sniff for the puppy! 🐾');
    return () => {
      runtime.clearKeys();
    };
  }, [runtime, syncLeds]);

  const heatPct = lastHeat ? lastHeat.progressPct : 10;

  return (
    <div
      className="arcade-stage"
      style={{
        background:
          'radial-gradient(circle at 50% 15%, rgba(44, 152, 114, 0.3), rgba(16, 20, 46, 0.97) 72%)',
      }}
    >
      {/* Top Bar: Heat Legend + Guesses + Records */}
      <div className="arcade-header">
        <div className="arcade-pill" style={{ gap: 10 }}>
          <span>❄️</span>
          <span>→</span>
          <span>🌊</span>
          <span>→</span>
          <span>☀️</span>
          <span>→</span>
          <span>🔥</span>
          <span>→</span>
          <span>🐶</span>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="arcade-pill">
            <span>🐾 {guesses}</span>
          </div>
          <div className="arcade-pill" style={{ color: '#49e67c' }}>
            <Sparkles size={16} />
            <span>Found: {record.foundTotal}</span>
          </div>
          <div className="arcade-pill" style={{ color: '#ffd24c' }}>
            <Trophy size={16} />
            <span>{record.fewestGuesses !== null ? `Best: ${record.fewestGuesses}` : '—'}</span>
          </div>
        </div>
      </div>

      {/* Main Stage: Thermometer + Peeking Puppy + 4x4 Cozy Bushes */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
          alignItems: 'center',
          gap: 20,
        }}
      >
        {/* Heat Thermometer + Peeking Puppy */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 22 }}>{lastHeat ? lastHeat.emoji : '🐾'}</span>
            <div
              style={{
                width: 30,
                height: 184,
                borderRadius: 999,
                background: 'rgba(255,255,255,0.1)',
                border: '2px solid rgba(255,255,255,0.2)',
                padding: 4,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
              }}
              aria-label={`Heat meter ${heatPct}%`}
            >
              <div
                style={{
                  width: '100%',
                  height: `${heatPct}%`,
                  borderRadius: 999,
                  background: 'linear-gradient(180deg, #ff5c10, #ffce28, #22d6c6, #3a80ff)',
                  transition: 'height 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <PuppyCritterSvg peekLevel={heatPct} />
            <div
              className="arcade-pill"
              style={{
                fontSize: 18,
                color: lastHeat?.hex ?? '#f8f7ff',
                borderColor: lastHeat ? `${lastHeat.hex}88` : 'rgba(255,255,255,0.18)',
              }}
            >
              <span>{lastHeat ? `${lastHeat.emoji} ${lastHeat.label}` : '🐾 Press a button!'}</span>
            </div>

            {found && (
              <button
                type="button"
                className="arcade-btn arcade-btn-primary arcade-bounce"
                onClick={startNewRound}
              >
                <RotateCcw size={20} />
                <span>Hide Again!</span>
              </button>
            )}
          </div>
        </div>

        {/* 4x4 Garden Bushes */}
        <div className="arcade-grid-4x4" aria-label="Critter Hide and Seek 4x4 Bushes">
          {Array.from({ length: 16 }, (_, idx) => {
            const info = revealed[idx];
            const isFoundHere = found && idx === secretKey;

            return (
              <button
                key={idx}
                type="button"
                className={`arcade-tile ${info ? 'arcade-bounce' : ''}`}
                onClick={() => handleGuess(idx)}
                style={{
                  background: isFoundHere
                    ? 'radial-gradient(circle, #fff89c 0%, #ff9f43 85%)'
                    : info
                      ? `radial-gradient(circle, ${info.hex}cc 0%, ${info.hex}44 90%)`
                      : 'radial-gradient(circle, rgba(46, 148, 102, 0.35), rgba(18, 52, 48, 0.72))',
                  borderColor: isFoundHere
                    ? '#ffffff'
                    : info
                      ? info.hex
                      : 'rgba(73, 230, 124, 0.28)',
                  boxShadow: isFoundHere
                    ? '0 0 30px rgba(255, 220, 60, 0.95)'
                    : info
                      ? `0 0 18px ${info.hex}88`
                      : 'none',
                }}
                aria-label={`Bush ${idx + 1}`}
              >
                {isFoundHere ? (
                  <>
                    <span style={{ fontSize: 34 }}>🐶</span>
                    <span
                      key={celebrateTick}
                      className="arcade-ring-burst"
                      style={{ color: '#ffd24c' }}
                    />
                  </>
                ) : info ? (
                  <span style={{ fontSize: 28 }}>{info.emoji}</span>
                ) : (
                  <span style={{ fontSize: 24, opacity: 0.45 }} aria-hidden="true">
                    🌿
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
