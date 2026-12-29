import { useCallback, useEffect, useRef, useState } from 'react';
import { Flame, Play, RotateCcw, Trophy } from 'lucide-react';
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

function FrogSvg({ gold = false }: { gold?: boolean }) {
  const body = gold ? '#ffd24c' : '#49e67c';
  const belly = gold ? '#fff4be' : '#b7ffcb';
  const cheek = gold ? '#ff8b3d' : '#ff7ab3';
  return (
    <svg viewBox="0 0 64 64" width="84%" height="84%" aria-hidden="true">
      {gold && (
        <polygon
          points="20,16 25,6 32,13 39,6 44,16"
          fill="#ffe26a"
          stroke="#ff9b21"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
      )}
      <circle cx="22" cy="22" r="9" fill={body} />
      <circle cx="42" cy="22" r="9" fill={body} />
      <circle cx="22" cy="22" r="5" fill="#ffffff" />
      <circle cx="42" cy="22" r="5" fill="#ffffff" />
      <circle cx="23" cy="22" r="2.6" fill="#131126" />
      <circle cx="41" cy="22" r="2.6" fill="#131126" />
      <ellipse cx="32" cy="39" rx="22" ry="16" fill={body} />
      <ellipse cx="32" cy="43" rx="14" ry="9" fill={belly} />
      <circle cx="17" cy="38" r="3.6" fill={cheek} opacity="0.8" />
      <circle cx="47" cy="38" r="3.6" fill={cheek} opacity="0.8" />
      <path
        d="M 22 39 Q 32 48 42 39"
        fill="none"
        stroke="#131126"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function CrabSvg() {
  return (
    <svg viewBox="0 0 64 64" width="84%" height="84%" aria-hidden="true">
      {/* Claws */}
      <path d="M 14 28 C 6 18 12 10 20 18" fill="none" stroke="#ff4b5c" strokeWidth="6" strokeLinecap="round" />
      <path d="M 50 28 C 58 18 52 10 44 18" fill="none" stroke="#ff4b5c" strokeWidth="6" strokeLinecap="round" />
      {/* Legs */}
      <line x1="12" y1="44" x2="6" y2="52" stroke="#ff4b5c" strokeWidth="4" strokeLinecap="round" />
      <line x1="52" y1="44" x2="58" y2="52" stroke="#ff4b5c" strokeWidth="4" strokeLinecap="round" />
      {/* Shell */}
      <ellipse cx="32" cy="38" rx="20" ry="14" fill="#ff4b5c" />
      <ellipse cx="32" cy="35" rx="15" ry="9" fill="#ff6b78" />
      {/* Grumpy eyes */}
      <circle cx="24" cy="34" r="4.5" fill="#ffffff" />
      <circle cx="40" cy="34" r="4.5" fill="#ffffff" />
      <circle cx="24" cy="34" r="2.2" fill="#131126" />
      <circle cx="40" cy="34" r="2.2" fill="#131126" />
      <line x1="18" y1="28" x2="29" y2="31" stroke="#131126" strokeWidth="3" strokeLinecap="round" />
      <line x1="46" y1="28" x2="35" y2="31" stroke="#131126" strokeWidth="3" strokeLinecap="round" />
      <path
        d="M 25 45 Q 32 41 39 45"
        fill="none"
        stroke="#131126"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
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
    runtime.setMascot('excited', 'Boop GREEN frogs! Dodge RED crabs! 🐸');

    // Immediately pop 2 starter frogs so Frame 1 feels alive!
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
        addPopup(uiIndex, 'BONK! -15 🦀', '#ff5566');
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

  return (
    <div
      key={`frogs-${wobbleTick}`}
      className={`arcade-stage ${wobbleTick > 0 && phase === 'playing' ? 'arcade-stage-wobble' : ''}`}
      style={{
        background:
          'radial-gradient(circle at 50% 25%, rgba(28, 128, 122, 0.34), rgba(16, 26, 52, 0.96) 72%)',
      }}
    >
      {/* Top HUD: Icon Legend + Score + Combo + Trophy */}
      <div className="arcade-header">
        {/* Zero-Reading Visual Rule Legend */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div className="arcade-pill" style={{ borderColor: '#49e67c88', color: '#49e67c' }}>
            <span>🐸 ✅</span>
          </div>
          <div className="arcade-pill" style={{ borderColor: '#ffd24c88', color: '#ffd24c' }}>
            <span>👑 ⭐</span>
          </div>
          <div className="arcade-pill" style={{ borderColor: '#ff556688', color: '#ff5566' }}>
            <span>🦀 ❌</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="arcade-pill" style={{ fontSize: 19, color: '#ffffff' }}>
            <span>⭐ {score}</span>
          </div>
          {combo >= 2 && (
            <div
              className="arcade-pill arcade-bounce"
              style={{ color: '#ff9b42', borderColor: '#ff9b4288' }}
            >
              <Flame size={17} fill="currentColor" />
              <span>x{combo}</span>
            </div>
          )}
          <div className="arcade-pill" style={{ color: '#ffd24c' }}>
            <Trophy size={16} />
            <span>{record.bestScore}</span>
          </div>
        </div>
      </div>

      {/* Visual Pond Timer Bar */}
      <div
        style={{
          height: 12,
          borderRadius: 999,
          background: 'rgba(255,255,255,0.1)',
          overflow: 'hidden',
        }}
        aria-label={`Time left: ${timeLeft} seconds`}
      >
        <div
          style={{
            width: `${timePct}%`,
            height: '100%',
            borderRadius: 999,
            background:
              timeLeft <= 7
                ? 'linear-gradient(90deg, #ff5566, #ff9b42)'
                : 'linear-gradient(90deg, #38e2c4, #49e67c)',
            transition: 'width 220ms linear',
          }}
        />
      </div>

      {/* 4x4 Lily-Pad Pond Grid */}
      <div style={{ position: 'relative' }}>
        <div className="arcade-grid-4x4" aria-label="Boop the Frogs Pond Grid">
          {cells.map((cell, idx) => {
            const isFrog = cell === 'frog';
            const isGold = cell === 'gold';
            const isCrab = cell === 'crab';
            const isSplash = splashCell === idx;
            const cellPopups = popups.filter((p) => p.cellIndex === idx);

            return (
              <button
                key={idx}
                type="button"
                className={`arcade-tile ${cell !== 'empty' ? 'arcade-bounce' : ''}`}
                onClick={() => handleBoop(idx)}
                style={{
                  borderRadius: '26px',
                  background: isFrog
                    ? 'radial-gradient(circle, rgba(73, 230, 124, 0.42), rgba(20, 88, 62, 0.85))'
                    : isGold
                      ? 'radial-gradient(circle, rgba(255, 210, 76, 0.5), rgba(112, 82, 18, 0.85))'
                      : isCrab
                        ? 'radial-gradient(circle, rgba(255, 75, 92, 0.46), rgba(98, 22, 36, 0.85))'
                        : 'radial-gradient(circle, rgba(38, 128, 118, 0.3), rgba(18, 52, 66, 0.72))',
                  borderColor: isFrog
                    ? '#49e67c'
                    : isGold
                      ? '#ffd24c'
                      : isCrab
                        ? '#ff5566'
                        : 'rgba(72, 198, 178, 0.28)',
                  boxShadow: isFrog
                    ? '0 0 22px rgba(73, 230, 124, 0.5)'
                    : isGold
                      ? '0 0 26px rgba(255, 210, 76, 0.65)'
                      : isCrab
                        ? '0 0 22px rgba(255, 85, 102, 0.55)'
                        : 'none',
                }}
                aria-label={`Lily pad ${idx + 1}: ${cell}`}
              >
                {isFrog && <FrogSvg />}
                {isGold && <FrogSvg gold />}
                {isCrab && <CrabSvg />}
                {cell === 'empty' && (
                  <span style={{ opacity: 0.26, fontSize: 22 }} aria-hidden="true">
                    🪷
                  </span>
                )}
                {isSplash && (
                  <span className="arcade-ring-burst" style={{ color: '#38e2c4' }} />
                )}
                {cellPopups.map((p) => (
                  <span
                    key={p.id}
                    className="arcade-float-pop"
                    style={{ left: '50%', top: '30%', color: p.color }}
                  >
                    {p.text}
                  </span>
                ))}
              </button>
            );
          })}
        </div>

        {/* Clean Start / Play Again Overlay (centered cleanly inside 1280x800) */}
        {phase !== 'playing' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              background: 'rgba(19, 17, 38, 0.72)',
              backdropFilter: 'blur(4px)',
              borderRadius: 24,
              zIndex: 5,
            }}
          >
            {phase === 'done' && (
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                <div className="arcade-pill" style={{ fontSize: 18, color: '#49e67c' }}>
                  <span>🐸 Score: {score}</span>
                </div>
                <div className="arcade-pill" style={{ fontSize: 18, color: '#ffd24c' }}>
                  <span>🔥 Best Combo: x{maxCombo}</span>
                </div>
              </div>
            )}
            <button type="button" className="arcade-btn arcade-btn-primary" onClick={startGame}>
              {phase === 'done' ? <RotateCcw size={20} /> : <Play size={22} fill="currentColor" />}
              <span>{phase === 'done' ? 'Play Again!' : 'Play!'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
