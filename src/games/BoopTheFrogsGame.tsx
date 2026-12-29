import { GamePicture } from './GamePicture';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Flame, Play, RotateCcw, Star, Trophy, X } from 'lucide-react';
import type { MiniGameProps } from '../shared/gameTypes';
import { makeBlankFrame, safeLoadStorage, safeSaveStorage } from '../shared/types';
import {
  computeFrogPace,
  evaluateFrogBoop,
  type FrogCellKind,
  type FrogsRecord,
  isFrogsRecord,
  pickFrogSpawn,
  STORAGE_KEYS,
} from './gameLogic';

const ROUND_DURATION_SEC = 35;

interface PondPopup {
  id: number;
  cellIndex: number;
  text: string;
  color: string;
}

export function BoopTheFrogsGame({ runtime }: MiniGameProps) {
  const [phase, setPhase] = useState<'idle' | 'playing' | 'done'>('idle');
  const [cells, setCells] = useState<FrogCellKind[]>(() => Array(16).fill('empty'));
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [maxCombo, setMaxCombo] = useState(0);
  const [timeLeft, setTimeLeft] = useState(ROUND_DURATION_SEC);
  const [popups, setPopups] = useState<PondPopup[]>([]);
  const [splashCell, setSplashCell] = useState<number | null>(null);
  const [wobbleTick, setWobbleTick] = useState(0);
  const [record, setRecord] = useState<FrogsRecord>(() =>
    safeLoadStorage<FrogsRecord>(
      STORAGE_KEYS.frogs,
      { bestScore: 0, bestStreak: 0 },
      isFrogsRecord,
    ),
  );

  const phaseRef = useRef<'idle' | 'playing' | 'done'>('idle');
  const cellsRef = useRef<FrogCellKind[]>(Array(16).fill('empty'));
  const scoreRef = useRef(0);
  const comboRef = useRef(0);
  const maxComboRef = useRef(0);
  const startTimeRef = useRef(0);
  const pinchedUntilRef = useRef(0);
  const popupIdRef = useRef(1);
  const cellTimersRef = useRef<Record<number, number>>({});
  const spawnTimerRef = useRef<number | null>(null);
  const clockTimerRef = useRef<number | null>(null);

  phaseRef.current = phase;
  cellsRef.current = cells;
  scoreRef.current = score;
  comboRef.current = combo;
  maxComboRef.current = maxCombo;

  const clearAllTimers = useCallback(() => {
    if (spawnTimerRef.current !== null) {
      window.clearTimeout(spawnTimerRef.current);
      spawnTimerRef.current = null;
    }
    if (clockTimerRef.current !== null) {
      window.clearInterval(clockTimerRef.current);
      clockTimerRef.current = null;
    }
    for (const key of Object.keys(cellTimersRef.current)) {
      window.clearTimeout(cellTimersRef.current[Number(key)]);
    }
    cellTimersRef.current = {};
  }, []);

  const syncLeds = useCallback(
    (grid: readonly FrogCellKind[]) => {
      const frame = makeBlankFrame();
      for (let i = 0; i < 16; i++) {
        const c = grid[i];
        if (c === 'frog') frame[i] = [30, 235, 95];
        else if (c === 'gold') frame[i] = [255, 210, 40];
        else if (c === 'crab') frame[i] = [255, 35, 55];
        else frame[i] = [8, 28, 34]; // Soft pond ripple glow
      }
      runtime.setFrame(frame);
    },
    [runtime],
  );

  const addPopup = useCallback((cellIndex: number, text: string, color: string) => {
    const id = popupIdRef.current++;
    setPopups((prev) => [...prev.slice(-6), { id, cellIndex, text, color }]);
    window.setTimeout(() => {
      setPopups((prev) => prev.filter((p) => p.id !== id));
    }, 680);
  }, []);

  const scheduleSpawnLoop = useCallback(() => {
    if (phaseRef.current !== 'playing') return;
    const elapsedSec = (performance.now() - startTimeRef.current) / 1000;
    const pace = computeFrogPace(elapsedSec, ROUND_DURATION_SEC);

    const activeCount = cellsRef.current.filter((c) => c !== 'empty').length;
    if (activeCount < pace.maxActive) {
      const spawn = pickFrogSpawn(cellsRef.current, elapsedSec);
      if (spawn) {
        const next = [...cellsRef.current];
        next[spawn.index] = spawn.kind;
        cellsRef.current = next;
        setCells(next);
        syncLeds(next);

        if (cellTimersRef.current[spawn.index]) {
          window.clearTimeout(cellTimersRef.current[spawn.index]);
        }
        cellTimersRef.current[spawn.index] = window.setTimeout(() => {
          if (phaseRef.current !== 'playing') return;
          const cur = [...cellsRef.current];
          if (cur[spawn.index] !== 'empty') {
            cur[spawn.index] = 'empty';
            cellsRef.current = cur;
            setCells(cur);
            syncLeds(cur);
          }
        }, pace.entityLifetimeMs);
      }
    }

    spawnTimerRef.current = window.setTimeout(scheduleSpawnLoop, pace.spawnIntervalMs);
  }, [syncLeds]);

  const finishRound = useCallback(() => {
    clearAllTimers();
    phaseRef.current = 'done';
    setPhase('done');
    const blank = Array<FrogCellKind>(16).fill('empty');
    cellsRef.current = blank;
    setCells(blank);

    runtime.sound.play('win');
    runtime.triggerConfetti();
    runtime.setMascot('cheering', `Score ${scoreRef.current}! Ribbit! 🐸`);

    // Victory green/gold checkerboard on Keybow
    const winFrame = makeBlankFrame();
    for (let i = 0; i < 16; i++) {
      winFrame[i] = (i + Math.floor(i / 4)) % 2 === 0 ? [50, 235, 110] : [255, 212, 60];
    }
    runtime.setFrame(winFrame);

    setRecord((prev) => {
      const updated: FrogsRecord = {
        bestScore: Math.max(prev.bestScore, scoreRef.current),
        bestStreak: Math.max(prev.bestStreak, maxComboRef.current),
      };
      safeSaveStorage(STORAGE_KEYS.frogs, updated);
      return updated;
    });
  }, [clearAllTimers, runtime]);

  const startGame = useCallback(() => {
    runtime.sound.unlock();
    clearAllTimers();

    const emptyGrid = Array<FrogCellKind>(16).fill('empty');
    cellsRef.current = emptyGrid;
    scoreRef.current = 0;
    comboRef.current = 0;
    maxComboRef.current = 0;
    startTimeRef.current = performance.now();
    phaseRef.current = 'playing';

    setCells(emptyGrid);
    setScore(0);
    setCombo(0);
    setMaxCombo(0);
    setTimeLeft(ROUND_DURATION_SEC);
    setPhase('playing');
    syncLeds(emptyGrid);

    runtime.sound.play('frog');
    runtime.setMascot('excited', 'Boop frogs! Dodge crabs!');

    // Immediately pop a starter frog so Frame 1 feels alive!
    const first = pickFrogSpawn(emptyGrid, 0);
    if (first) {
      emptyGrid[first.index] = 'frog';
      cellsRef.current = [...emptyGrid];
      setCells([...emptyGrid]);
      syncLeds(emptyGrid);
    }

    spawnTimerRef.current = window.setTimeout(scheduleSpawnLoop, 520);
    clockTimerRef.current = window.setInterval(() => {
      const elapsed = Math.floor((performance.now() - startTimeRef.current) / 1000);
      const remaining = Math.max(0, ROUND_DURATION_SEC - elapsed);
      setTimeLeft(remaining);
      if (remaining <= 0) {
        finishRound();
      }
    }, 200);
  }, [clearAllTimers, finishRound, runtime, scheduleSpawnLoop, syncLeds]);

  const handleBoop = useCallback(
    (uiIndex: number) => {
      runtime.sound.unlock();
      if (phaseRef.current !== 'playing') {
        if (phaseRef.current === 'idle') startGame();
        return;
      }

      if (performance.now() < pinchedUntilRef.current) {
        return;
      }

      const kind = cellsRef.current[uiIndex] ?? 'empty';
      const result = evaluateFrogBoop(kind, scoreRef.current, comboRef.current);

      scoreRef.current = result.nextScore;
      comboRef.current = result.nextCombo;
      const nextBestCombo = Math.max(maxComboRef.current, result.nextCombo);
      maxComboRef.current = nextBestCombo;

      setScore(result.nextScore);
      setCombo(result.nextCombo);
      setMaxCombo(nextBestCombo);

      if (kind !== 'empty') {
        if (cellTimersRef.current[uiIndex]) {
          window.clearTimeout(cellTimersRef.current[uiIndex]);
          delete cellTimersRef.current[uiIndex];
        }
        const next = [...cellsRef.current];
        next[uiIndex] = 'empty';
        cellsRef.current = next;
        setCells(next);
        syncLeds(next);
      }

      if (kind === 'frog') {
        setSplashCell(uiIndex);
        runtime.sound.play('frog', result.nextCombo);
        addPopup(uiIndex, `+${result.scoreDelta}`, '#49e67c');
        runtime.setMascot(
          result.nextCombo >= 4 ? 'cheering' : 'happy',
          result.nextCombo >= 3 ? `Combo x${result.nextCombo}! 🔥` : 'Ribbit! 🐸',
        );
        window.setTimeout(() => setSplashCell((c) => (c === uiIndex ? null : c)), 320);
      } else if (kind === 'gold') {
        setSplashCell(uiIndex);
        runtime.sound.play('sparkle');
        addPopup(uiIndex, `+${result.scoreDelta} 👑`, '#ffd24c');
        runtime.setMascot('cheering', 'CROWN FROG! +30! 👑');
        window.setTimeout(() => setSplashCell((c) => (c === uiIndex ? null : c)), 360);
      } else if (kind === 'crab') {
        pinchedUntilRef.current = performance.now() + 650;
        setWobbleTick((t) => t + 1);
        runtime.sound.play('bonk');
        addPopup(uiIndex, result.scoreDelta ? String(result.scoreDelta) : 'BONK!', '#ff7765');
        runtime.setMascot('oops', 'Pinchy crab! Watch out for RED! 🦀');
        const redFlash = makeBlankFrame().map(() => [235, 32, 52] as const);
        runtime.setFrame(redFlash);
        window.setTimeout(() => {
          if (phaseRef.current === 'playing') {
            syncLeds(cellsRef.current);
          }
        }, 420);
      } else {
        runtime.sound.play('pop', uiIndex);
      }
    },
    [addPopup, runtime, startGame, syncLeds],
  );

  useEffect(() => {
    return runtime.subscribeKeys((ev) => {
      if (!ev.pressed) return;
      handleBoop(ev.uiIndex);
    });
  }, [handleBoop, runtime]);

  // Idle pond preview LEDs
  useEffect(() => {
    if (phase !== 'idle') return;
    const frame = makeBlankFrame();
    frame[5] = [40, 235, 100];
    frame[10] = [40, 235, 100];
    frame[6] = [255, 45, 65];
    frame[9] = [255, 210, 45];
    runtime.setFrame(frame);
    runtime.setMascot('happy', 'Boop the green frogs! 🐸');
  }, [phase, runtime]);

  useEffect(() => {
    return () => {
      clearAllTimers();
      runtime.clearKeys();
    };
  }, [clearAllTimers, runtime]);

  const timePct = (timeLeft / ROUND_DURATION_SEC) * 100;
  // Show the same four characters as the idle preview on the instrument.
  const preview: Record<number, FrogCellKind> = { 5: 'frog', 6: 'crab', 9: 'gold', 10: 'frog' };
  return (
    <div
      key={wobbleTick}
      className={`arcade-stage pond ${wobbleTick > 0 && phase === 'playing' ? 'arcade-stage-wobble' : ''}`}
    >
      <div className="arcade-header">
        <div className="game-row frog-legend">
          <span className="arcade-pill" aria-label="Tap frogs">
            <GamePicture id="frog" />
            <Check strokeWidth={4} />
          </span>
          <span className="arcade-pill" aria-label="Bonus frog">
            <GamePicture id="gold" />
            <Star fill="#ffcf34" />
          </span>
          <span className="arcade-pill" aria-label="Avoid crabs">
            <GamePicture id="crab" />
            <X strokeWidth={4} />
          </span>
        </div>
        <div className="game-row">
          <span className="arcade-pill">
            <Star fill="#ffcf34" /> {score}
          </span>
          {combo >= 2 && (
            <span className="arcade-pill arcade-bounce">
              <Flame fill="#ff7048" />x{combo}
            </span>
          )}
          <span className="arcade-pill">
            <Trophy fill="#ffcf34" />
            {record.bestScore}
          </span>
        </div>
      </div>
      <div className="game-meter" aria-label={`Time left: ${timeLeft} seconds`}>
        <div style={{ width: `${timePct}%`, background: timeLeft <= 7 ? '#ff493e' : '#37ca6d' }} />
      </div>
      <div className="pond-field">
        <div className="arcade-grid-4x4" aria-label="Boop the Frogs Pond Grid">
          {cells.map((kind, idx) => {
            const cell = phase === 'idle' ? (preview[idx] ?? 'empty') : kind;
            return (
              <button
                type="button"
                key={idx}
                className="arcade-tile"
                data-cell={cell}
                onClick={() => handleBoop(idx)}
                aria-label={`Lily pad ${idx + 1}: ${cell}`}
                disabled={phase === 'done'}
              >
                {cell === 'empty' ? (
                  <svg viewBox="0 0 100 100" aria-hidden="true">
                    <path
                      d="M52 48L84 30C64 1 10 15 10 52C10 97 94 97 89 54Z"
                      fill="#72d8a8"
                      stroke="#308879"
                      strokeWidth="3"
                    />
                    <path
                      d="M38 33L49 48 32 54M49 48L58 65"
                      fill="none"
                      stroke="#47b48e"
                      strokeWidth="4"
                      strokeLinecap="round"
                    />
                  </svg>
                ) : (
                  <span className="arcade-bounce">
                    <GamePicture id={cell} />
                  </span>
                )}
                {splashCell === idx && <span className="arcade-ring-burst" />}
                {popups
                  .filter((p) => p.cellIndex === idx)
                  .map((p) => (
                    <span
                      key={p.id}
                      className="arcade-float-pop"
                      style={{ left: '50%', top: '30%', background: p.color }}
                    >
                      {p.text}
                    </span>
                  ))}
              </button>
            );
          })}
        </div>
      </div>
      {phase !== 'playing' && (
        <div className="game-row">
          {phase === 'done' && (
            <span className="arcade-pill">
              Score: {score} <Flame fill="#ff7439" /> Best Combo: x{maxCombo}
            </span>
          )}
          <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
            {phase === 'done' ? <RotateCcw /> : <Play fill="currentColor" />}
            {phase === 'done' ? 'Play Again!' : 'Play!'}
          </button>
        </div>
      )}
    </div>
  );
}
