import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Flame,
  PawPrint,
  RotateCcw,
  Snowflake,
  Sparkles,
  Sprout,
  Sun,
  Trophy,
  Waves,
} from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  classifyCritterHeat,
  type CritterHeatInfo,
  type CritterRecord,
  isCritterRecord,
  STORAGE_KEYS,
} from './gameLogic';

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
        runtime.setMascot(
          'cheering',
          `FOUND IN ${nextGuesses} TR${nextGuesses === 1 ? 'Y' : 'IES'}! 🐾🎉`,
        );
        syncLeds(nextMap, true, 0);

        setRecord((prev) => {
          const updated: CritterRecord = {
            foundTotal: prev.foundTotal + 1,
            fewestGuesses:
              prev.fewestGuesses === null ? nextGuesses : Math.min(prev.fewestGuesses, nextGuesses),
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
    let tick = 0;
    const id = window.setInterval(() => {
      tick = (tick + 1) % 8;
      setCelebrateTick(tick);
      syncLeds(revealedRef.current, true, tick);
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
  const symbols = { hot: Flame, warm: Sun, cool: Waves, cold: Snowflake, found: PawPrint };
  return (
    <div className="arcade-stage garden">
      <div className="arcade-header">
        <span className="arcade-pill">
          <Snowflake />→<Waves />→<Sun />→<Flame />→<PawPrint />
        </span>
        <div className="game-row">
          <span className="arcade-pill">
            <PawPrint />
            {guesses}
          </span>
          <span className="arcade-pill">
            <Sparkles />
            Found: {record.foundTotal}
          </span>
          <span className="arcade-pill">
            <Trophy fill="#ffcf34" />
            {record.fewestGuesses === null ? '—' : `Best: ${record.fewestGuesses}`}
          </span>
        </div>
      </div>
      <div className="game-split">
        <div className="game-instrument">
          <div className="puppy-radar" aria-label="Peeking Puppy Critter">
            <svg viewBox="0 0 180 180" fill="none" aria-hidden="true">
              <circle cx="90" cy="90" r="86" fill="#a7e9e6" stroke="currentColor" strokeWidth="4" />
              <circle cx="90" cy="90" r="62" stroke="#54bda7" strokeWidth="3" />
              <circle cx="90" cy="90" r="36" stroke="#54bda7" strokeWidth="3" />
              <path className="radar-sweep" d="M90 90L90 6A84 84 0 0 1 148 29Z" fill="#fffdf1" />
            </svg>
            <span style={{ transform: `translateY(${13 - heatPct * 0.23}%)` }}>
              <GamePicture id="critter-hide-seek" />
            </span>
            <svg viewBox="0 0 180 180" aria-hidden="true">
              <path
                d="M10 122Q21 102 40 111Q52 82 81 107Q106 81 125 106Q153 94 170 122A86 86 0 0 1 10 122Z"
                stroke="currentColor"
                strokeWidth="4"
                fill="#48c577"
              />
              <path
                d="M44 127Q53 135 61 127M112 136Q120 145 127 136M78 148Q85 155 92 148"
                stroke="#208357"
                strokeWidth="4"
                fill="none"
              />
            </svg>
          </div>
          <div className="game-meter" aria-label={`Heat meter ${heatPct}%`}>
            <div style={{ width: `${heatPct}%`, background: lastHeat?.hex }} />
          </div>
          {found ? (
            <button
              type="button"
              className="arcade-btn arcade-btn-primary arcade-bounce"
              onClick={startNewRound}
            >
              <RotateCcw />
              Hide Again!
            </button>
          ) : (
            <span className="arcade-pill">
              {lastHeat ? `${lastHeat.emoji} ${lastHeat.label}` : '🐾 Press a button!'}
            </span>
          )}
        </div>
        <div className="arcade-grid-4x4" aria-label="Critter Hide and Seek 4x4 Bushes">
          {Array.from({ length: 16 }, (_, idx) => {
            const info = revealed[idx];
            const Symbol = info ? symbols[info.heat] : Sprout;
            return (
              <button
                type="button"
                key={idx}
                className="arcade-tile"
                aria-label={`Bush ${idx + 1}`}
                onClick={() => handleGuess(idx)}
                style={{ background: info?.hex }}
              >
                {found && idx === secretKey ? (
                  <>
                    <GamePicture id="critter-hide-seek" />
                    <span key={celebrateTick} className="arcade-ring-burst" />
                  </>
                ) : (
                  <Symbol
                    className={info ? 'arcade-bounce' : ''}
                    fill={info ? '#fffdf1' : '#57bd6a'}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
