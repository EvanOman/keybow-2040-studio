import type { SoundCue } from '../shared/audioTypes';
import type { RGB } from '../shared/types';

/* ============================================================================
 * Storage Keys & Validators
 * ========================================================================== */

export const STORAGE_KEYS = {
  lightning: 'keybow.game.lightning.v1',
  frogs: 'keybow.game.frogs.v1',
  echo: 'keybow.game.echo.v1',
  rocket: 'keybow.game.rocket.v1',
  critter: 'keybow.game.critter.v1',
} as const;

export interface LightningRecord {
  bestMs: number | null;
  bestAvgMs: number | null;
}

export interface FrogsRecord {
  bestScore: number;
  bestStreak: number;
}

export interface EchoRecord {
  bestRound: number;
}

export interface RocketRecord {
  launches: number;
}

export interface CritterRecord {
  foundTotal: number;
  fewestGuesses: number | null;
}

export function isLightningRecord(v: unknown): v is LightningRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    (o.bestMs === null || typeof o.bestMs === 'number') &&
    (o.bestAvgMs === null || typeof o.bestAvgMs === 'number')
  );
}

export function isFrogsRecord(v: unknown): v is FrogsRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.bestScore === 'number' && typeof o.bestStreak === 'number';
}

export function isEchoRecord(v: unknown): v is EchoRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.bestRound === 'number';
}

export function isRocketRecord(v: unknown): v is RocketRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.launches === 'number';
}

export function isCritterRecord(v: unknown): v is CritterRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.foundTotal === 'number' &&
    (o.fewestGuesses === null || typeof o.fewestGuesses === 'number')
  );
}

/* ============================================================================
 * 1. Lightning Zap (Reaction Time)
 * ========================================================================== */

export type ReactionTier = 'supersonic' | 'lightning' | 'quick' | 'steady';

export interface ReactionTierInfo {
  tier: ReactionTier;
  label: string;
  emoji: string;
  color: string;
  needlePct: number; // 0..100 (100 = fastest!)
}

export function classifyReactionMs(ms: number): ReactionTierInfo {
  const safeMs = Math.max(0, Math.round(ms));
  if (safeMs < 280) {
    return {
      tier: 'supersonic',
      label: 'Super Sonic!',
      emoji: '🚀',
      color: '#38e2c4',
      needlePct: Math.min(100, Math.max(82, 100 - (safeMs / 280) * 18)),
    };
  }
  if (safeMs < 450) {
    return {
      tier: 'lightning',
      label: 'Lightning Fast!',
      emoji: '⚡',
      color: '#ffd24c',
      needlePct: Math.max(58, 82 - ((safeMs - 280) / 170) * 24),
    };
  }
  if (safeMs < 700) {
    return {
      tier: 'quick',
      label: 'Quick Flash!',
      emoji: '✨',
      color: '#9d7bff',
      needlePct: Math.max(30, 58 - ((safeMs - 450) / 250) * 28),
    };
  }
  return {
    tier: 'steady',
    label: 'Nice Catch!',
    emoji: '🌟',
    color: '#ff8cc6',
    needlePct: Math.max(8, 30 - Math.min(22, ((safeMs - 700) / 800) * 22)),
  };
}

export function pickNextTargetKey(prevKey: number | null, rng: () => number = Math.random): number {
  const pool: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (i !== prevKey) pool.push(i);
  }
  const idx = Math.floor(rng() * pool.length) % pool.length;
  return pool[idx] ?? 0;
}

export type LightningPhase = 'idle' | 'charging' | 'go' | 'false-start' | 'round-hit' | 'summary';

export type LightningPressEval =
  | { outcome: 'ignore' }
  | { outcome: 'false-start' }
  | { outcome: 'wrong-key' }
  | { outcome: 'hit'; reactionMs: number; tierInfo: ReactionTierInfo };

export function evaluateLightningPress(
  phase: LightningPhase,
  targetKey: number | null,
  pressedKey: number,
  elapsedMs: number,
): LightningPressEval {
  if (phase === 'charging') {
    return { outcome: 'false-start' };
  }
  if (phase === 'go') {
    if (targetKey !== null && pressedKey === targetKey) {
      const clamped = Math.max(40, Math.round(elapsedMs));
      return {
        outcome: 'hit',
        reactionMs: clamped,
        tierInfo: classifyReactionMs(clamped),
      };
    }
    return { outcome: 'wrong-key' };
  }
  return { outcome: 'ignore' };
}

export function summarizeLightningRun(timesMs: readonly number[]): {
  fastestMs: number;
  averageMs: number;
  bestTier: ReactionTierInfo;
} {
  if (timesMs.length === 0) {
    return { fastestMs: 0, averageMs: 0, bestTier: classifyReactionMs(999) };
  }
  const fastestMs = Math.min(...timesMs);
  const averageMs = Math.round(timesMs.reduce((a, b) => a + b, 0) / timesMs.length);
  return {
    fastestMs,
    averageMs,
    bestTier: classifyReactionMs(fastestMs),
  };
}

/* ============================================================================
 * 2. Boop the Frogs! (Green vs Red Whack-A-Mole)
 * ========================================================================== */

export type FrogCellKind = 'empty' | 'frog' | 'gold' | 'crab';

export interface FrogBoopResult {
  kind: FrogCellKind;
  scoreDelta: number;
  nextScore: number;
  nextCombo: number;
  isPenalty: boolean;
}

export function evaluateFrogBoop(
  kind: FrogCellKind,
  currentScore: number,
  currentCombo: number,
): FrogBoopResult {
  if (kind === 'frog') {
    const bonus = Math.min(20, currentCombo * 2);
    const delta = 10 + bonus;
    return {
      kind,
      scoreDelta: delta,
      nextScore: currentScore + delta,
      nextCombo: currentCombo + 1,
      isPenalty: false,
    };
  }
  if (kind === 'gold') {
    const bonus = Math.min(30, currentCombo * 3);
    const delta = 30 + bonus;
    return {
      kind,
      scoreDelta: delta,
      nextScore: currentScore + delta,
      nextCombo: currentCombo + 1,
      isPenalty: false,
    };
  }
  if (kind === 'crab') {
    const nextScore = Math.max(0, currentScore - 15);
    return {
      kind,
      scoreDelta: nextScore - currentScore,
      nextScore,
      nextCombo: 0,
      isPenalty: true,
    };
  }
  // Pressing an empty lily pad breaks combo so blind mashing cannot keep streaks
  return {
    kind: 'empty',
    scoreDelta: 0,
    nextScore: currentScore,
    nextCombo: 0,
    isPenalty: false,
  };
}

export function computeFrogPace(
  elapsedSec: number,
  totalSec = 35,
): { spawnIntervalMs: number; entityLifetimeMs: number; maxActive: number; crabChance: number } {
  const t = Math.max(0, Math.min(1, elapsedSec / Math.max(1, totalSec)));
  return {
    spawnIntervalMs: Math.round(920 - t * 340), // 920ms -> 580ms
    entityLifetimeMs: Math.round(2300 - t * 650), // 2.3s -> 1.65s
    maxActive: t < 0.35 ? 3 : t < 0.72 ? 4 : 5,
    crabChance: 0.24 + t * 0.14, // 24% -> 38% crabs so blind mashing gets pinched!
  };
}

export function pickFrogSpawn(
  cells: readonly FrogCellKind[],
  elapsedSec: number,
  rng: () => number = Math.random,
): { index: number; kind: Exclude<FrogCellKind, 'empty'> } | null {
  const emptyIndices: number[] = [];
  let activeFrogs = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 'empty') emptyIndices.push(i);
    if (cells[i] === 'frog' || cells[i] === 'gold') activeFrogs++;
  }
  if (emptyIndices.length === 0) return null;

  const index = emptyIndices[Math.floor(rng() * emptyIndices.length) % emptyIndices.length]!;
  const pace = computeFrogPace(elapsedSec);
  const roll = rng();

  // Always guarantee at least 1 frog/gold on the pond if none are out
  if (activeFrogs === 0) {
    return { index, kind: roll < 0.15 ? 'gold' : 'frog' };
  }
  if (roll < pace.crabChance) {
    return { index, kind: 'crab' };
  }
  if (roll < pace.crabChance + 0.12) {
    return { index, kind: 'gold' };
  }
  return { index, kind: 'frog' };
}

/* ============================================================================
 * 3. Glow-Echo (Musical Simon Says)
 * ========================================================================== */

export function appendEchoStep(
  sequence: readonly number[],
  rng: () => number = Math.random,
): number[] {
  const nextKey = Math.floor(rng() * 16) % 16;
  return [...sequence, nextKey];
}

export type EchoInputEval =
  | { outcome: 'step-ok'; nextIndex: number }
  | { outcome: 'round-complete' }
  | { outcome: 'wrong-note' };

export function evaluateEchoInput(
  sequence: readonly number[],
  inputIndex: number,
  pressedKey: number,
): EchoInputEval {
  if (inputIndex < 0 || inputIndex >= sequence.length) {
    return { outcome: 'wrong-note' };
  }
  if (sequence[inputIndex] !== pressedKey) {
    return { outcome: 'wrong-note' };
  }
  if (inputIndex + 1 >= sequence.length) {
    return { outcome: 'round-complete' };
  }
  return { outcome: 'step-ok', nextIndex: inputIndex + 1 };
}

/* ============================================================================
 * 4. Rocket Fuel Co-op (1-2P Cooperative)
 * ========================================================================== */

export const FUEL_SINGLE_GAIN = 10;
export const FUEL_TANDEM_GAIN = 20;
export const ROCKET_GOAL_FUEL = 100;

export function pickTandemPair(
  exclude: ReadonlySet<number>,
  rng: () => number = Math.random,
): [number, number] | null {
  const leftCols: number[] = [];
  const rightCols: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (exclude.has(i)) continue;
    const col = i % 4;
    if (col <= 1) leftCols.push(i);
    else rightCols.push(i);
  }
  if (leftCols.length > 0 && rightCols.length > 0) {
    const a = leftCols[Math.floor(rng() * leftCols.length) % leftCols.length]!;
    const b = rightCols[Math.floor(rng() * rightCols.length) % rightCols.length]!;
    return [a, b];
  }
  const all = [...leftCols, ...rightCols];
  if (all.length < 2) return null;
  const idxA = Math.floor(rng() * all.length) % all.length;
  const a = all[idxA]!;
  const rest = all.filter((k) => k !== a);
  const b = rest[Math.floor(rng() * rest.length) % rest.length]!;
  return [a, b];
}

/**
 * Checks whether BOTH keys of a tandem super-cell are activated together:
 * either held down simultaneously OR tapped within a friendly 450ms co-op sync window.
 * Pressing just one key NEVER triggers the tandem!
 */
export function checkTandemSync(
  pair: readonly [number, number] | null,
  pressedKeys: ReadonlySet<number>,
  recentTapMs: Readonly<Record<number, number>>,
  nowMs: number,
  syncWindowMs = 450,
): boolean {
  if (!pair) return false;
  const [a, b] = pair;
  if (a === b) return false;
  const aActive =
    pressedKeys.has(a) || (recentTapMs[a] !== undefined && nowMs - recentTapMs[a] <= syncWindowMs);
  const bActive =
    pressedKeys.has(b) || (recentTapMs[b] !== undefined && nowMs - recentTapMs[b] <= syncWindowMs);
  return aActive && bActive;
}

/* ============================================================================
 * 5. Critter Hide & Seek (Hot & Cold Treasure Hunt)
 * ========================================================================== */

export type HeatLevel = 'found' | 'hot' | 'warm' | 'cool' | 'cold';

export interface CritterHeatInfo {
  distance: number;
  heat: HeatLevel;
  label: string;
  emoji: string;
  rgb: RGB;
  hex: string;
  cue: SoundCue;
  progressPct: number;
}

export function manhattanDistance4x4(a: number, b: number): number {
  const rowA = Math.floor(a / 4);
  const colA = a % 4;
  const rowB = Math.floor(b / 4);
  const colB = b % 4;
  return Math.abs(rowA - rowB) + Math.abs(colA - colB);
}

export function classifyCritterHeat(guessKey: number, secretKey: number): CritterHeatInfo {
  const distance = manhattanDistance4x4(guessKey, secretKey);
  if (distance === 0) {
    return {
      distance,
      heat: 'found',
      label: 'FOUND IT!',
      emoji: '🎉',
      rgb: [255, 220, 60],
      hex: '#ffdc3c',
      cue: 'win',
      progressPct: 100,
    };
  }
  if (distance === 1) {
    return {
      distance,
      heat: 'hot',
      label: 'Super Hot!',
      emoji: '🔥',
      rgb: [255, 92, 16],
      hex: '#ff5c10',
      cue: 'hot',
      progressPct: 84,
    };
  }
  if (distance === 2) {
    return {
      distance,
      heat: 'warm',
      label: 'Warm!',
      emoji: '☀️',
      rgb: [255, 206, 40],
      hex: '#ffce28',
      cue: 'warm',
      progressPct: 58,
    };
  }
  if (distance === 3) {
    return {
      distance,
      heat: 'cool',
      label: 'Cool',
      emoji: '🌊',
      rgb: [34, 214, 198],
      hex: '#22d6c6',
      cue: 'cold',
      progressPct: 34,
    };
  }
  return {
    distance,
    heat: 'cold',
    label: 'Icy Cold!',
    emoji: '❄️',
    rgb: [58, 128, 255],
    hex: '#3a80ff',
    cue: 'cold',
    progressPct: 14,
  };
}

/* ============================================================================
 * 6. Beat Monster Jam (8-Step Groove Sequencer)
 * ========================================================================== */

export type MonsterRowId = 'dino' | 'frog' | 'cat' | 'bot';
export type TempoPreset = 'slow' | 'medium' | 'fast';

export const BEAT_STEPS = 8;

export const TEMPO_BPMS: Readonly<Record<TempoPreset, number>> = {
  slow: 92,
  medium: 120,
  fast: 148,
};

export interface BeatKeyAction {
  uiIndex: number;
  row: number;
  monster: MonsterRowId;
  rgb: RGB;
  hex: string;
  emoji: string;
  sound:
    | { kind: 'cue'; cue: SoundCue; pitchIndex?: number }
    | { kind: 'note'; keyIndex: number; style: 'marimba' | 'synth' | 'bell' | 'bass' };
}

export function getBeatKeyAction(uiIndex: number): BeatKeyAction {
  const safeIdx = Math.max(0, Math.min(15, Math.round(uiIndex)));
  const row = Math.floor(safeIdx / 4);
  const col = safeIdx % 4;

  if (row === 0) {
    // Row 0: Kick Dino (Kick + Punchy Bass)
    if (col === 0) {
      return {
        uiIndex: safeIdx,
        row,
        monster: 'dino',
        rgb: [255, 86, 118],
        hex: '#ff5676',
        emoji: '🥁',
        sound: { kind: 'cue', cue: 'drum-kick', pitchIndex: 0 },
      };
    }
    return {
      uiIndex: safeIdx,
      row,
      monster: 'dino',
      rgb: [255, 114, 92],
      hex: '#ff725c',
      emoji: '🦖',
      sound: { kind: 'note', keyIndex: col + 2, style: 'bass' },
    };
  }

  if (row === 1) {
    // Row 1: Snare Frog (Snare, Hi-Hat, High Tom, Low Tom)
    const cues: readonly SoundCue[] = ['drum-snare', 'drum-hat', 'drum-tom', 'drum-tom'];
    const emojis = ['💥', '✨', '🪘', '🐸'] as const;
    return {
      uiIndex: safeIdx,
      row,
      monster: 'frog',
      rgb: [72, 232, 126],
      hex: '#48e87e',
      emoji: emojis[col] ?? '🐸',
      sound: { kind: 'cue', cue: cues[col] ?? 'drum-snare', pitchIndex: col * 3 },
    };
  }

  if (row === 2) {
    // Row 2: Marimba Cat (Sparkling Pentatonic Melody)
    const noteKeys = [5, 7, 8, 10] as const;
    return {
      uiIndex: safeIdx,
      row,
      monster: 'cat',
      rgb: [56, 226, 220],
      hex: '#38e2dc',
      emoji: '🎵',
      sound: { kind: 'note', keyIndex: noteKeys[col] ?? 5, style: 'marimba' },
    };
  }

  // Row 3: Silly Bot (Funny Kid SFX!)
  const sillyCues: readonly SoundCue[] = ['duck', 'boing', 'laser', 'giggle'];
  const sillyEmojis = ['🦆', '🌀', '⚡', '🤭'] as const;
  return {
    uiIndex: safeIdx,
    row,
    monster: 'bot',
    rgb: [255, 206, 62],
    hex: '#ffce3e',
    emoji: sillyEmojis[col] ?? '🤖',
    sound: { kind: 'cue', cue: sillyCues[col] ?? 'duck', pitchIndex: col },
  };
}

export function createEmptyLoopPattern(): boolean[][] {
  return Array.from({ length: BEAT_STEPS }, () => Array.from({ length: 16 }, () => false));
}

export function toggleLoopStep(
  pattern: readonly (readonly boolean[])[],
  step: number,
  uiIndex: number,
): boolean[][] {
  const safeStep = ((step % BEAT_STEPS) + BEAT_STEPS) % BEAT_STEPS;
  const safeKey = Math.max(0, Math.min(15, Math.round(uiIndex)));
  return pattern.map((row, s) =>
    s === safeStep ? row.map((val, k) => (k === safeKey ? !val : val)) : [...row],
  );
}
