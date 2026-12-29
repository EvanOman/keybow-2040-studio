import { describe, expect, it } from 'vitest';
import { createSoundEngine, PENTATONIC_FREQS, soundEngine } from '../audio';
import type { SoundCue } from '../shared/audioTypes';
import { ARCADE_GAMES } from './registry';
import {
  appendEchoStep,
  BEAT_STEPS,
  checkTandemSync,
  classifyCritterHeat,
  classifyReactionMs,
  computeFrogPace,
  createEmptyLoopPattern,
  evaluateEchoInput,
  evaluateFrogBoop,
  evaluateLightningPress,
  FUEL_SINGLE_GAIN,
  FUEL_TANDEM_GAIN,
  getBeatKeyAction,
  manhattanDistance4x4,
  pickFrogSpawn,
  pickNextTargetKey,
  pickTandemPair,
  ROCKET_GOAL_FUEL,
  summarizeLightningRun,
  TEMPO_BPMS,
  toggleLoopStep,
  type FrogCellKind,
} from './gameLogic';

describe('soundEngine (headless safety & API contract)', () => {
  const ALL_CUES: SoundCue[] = [
    'tap',
    'boing',
    'frog',
    'bonk',
    'zap',
    'laser',
    'duck',
    'bell',
    'drum-kick',
    'drum-snare',
    'drum-hat',
    'drum-tom',
    'giggle',
    'rocket',
    'sparkle',
    'cheer',
    'countdown',
    'hot',
    'warm',
    'cold',
    'win',
    'pop',
  ];

  it('plays every SoundCue and pentatonic note safely in Node without AudioContext', () => {
    const engine = createSoundEngine();
    expect(engine.isMuted()).toBe(false);
    expect(() => engine.unlock()).not.toThrow();

    for (const cue of ALL_CUES) {
      expect(() => engine.play(cue, 2)).not.toThrow();
    }

    expect(PENTATONIC_FREQS).toHaveLength(16);
    const styles = ['marimba', 'synth', 'bell', 'bass'] as const;
    for (let k = 0; k < 16; k++) {
      for (const style of styles) {
        expect(() => engine.playNote(k, style)).not.toThrow();
      }
    }
  });

  it('toggles mute cleanly on both fresh instances and singleton', () => {
    const engine = createSoundEngine();
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    expect(() => engine.play('frog')).not.toThrow();
    engine.setMuted(false);
    expect(engine.isMuted()).toBe(false);
    expect(typeof soundEngine.play).toBe('function');
  });
});

describe('ARCADE_GAMES registry', () => {
  it('registers all 6 original games with unique IDs and valid components', () => {
    expect(ARCADE_GAMES).toHaveLength(6);
    const ids = new Set(ARCADE_GAMES.map((g) => g.id));
    expect(ids.size).toBe(6);
    expect(ids).toEqual(
      new Set([
        'lightning-zap',
        'boop-the-frogs',
        'glow-echo',
        'rocket-fuel-coop',
        'critter-hide-seek',
        'beat-monster-jam',
      ]),
    );
    for (const game of ARCADE_GAMES) {
      expect(typeof game.component).toBe('function');
      expect(game.icon.length).toBeGreaterThan(0);
      expect(game.title.length).toBeGreaterThan(0);
    }
  });
});

describe('1. Lightning Zap logic & anti-accidental-win', () => {
  it('classifies reaction times into kid-friendly speedometer tiers', () => {
    expect(classifyReactionMs(210).tier).toBe('supersonic');
    expect(classifyReactionMs(360).tier).toBe('lightning');
    expect(classifyReactionMs(590).tier).toBe('quick');
    expect(classifyReactionMs(920).tier).toBe('steady');
  });

  it('triggers false-start when pressing during charging (anti-accidental-win)', () => {
    const res = evaluateLightningPress('charging', null, 5, 0);
    expect(res.outcome).toBe('false-start');
  });

  it('rejects wrong keys during go and records exact hit on target key', () => {
    expect(evaluateLightningPress('go', 7, 3, 250).outcome).toBe('wrong-key');
    const hit = evaluateLightningPress('go', 7, 7, 245);
    expect(hit.outcome).toBe('hit');
    if (hit.outcome === 'hit') {
      expect(hit.reactionMs).toBe(245);
      expect(hit.tierInfo.tier).toBe('supersonic');
    }
  });

  it('never repeats the previous target key and summarizes 5-round runs accurately', () => {
    for (let prev = 0; prev < 16; prev++) {
      const next = pickNextTargetKey(prev, () => 0.35);
      expect(next).not.toBe(prev);
      expect(next).toBeGreaterThanOrEqual(0);
      expect(next).toBeLessThan(16);
    }
    const summary = summarizeLightningRun([320, 260, 410, 290, 370]);
    expect(summary.fastestMs).toBe(260);
    expect(summary.averageMs).toBe(330);
    expect(summary.bestTier.tier).toBe('supersonic');
  });
});

describe('2. Boop the Frogs logic & anti-accidental-win', () => {
  it('rewards green frogs (+10 + combo) and gold crown frogs (+30 + combo)', () => {
    const first = evaluateFrogBoop('frog', 0, 0);
    expect(first.scoreDelta).toBe(10);
    expect(first.nextScore).toBe(10);
    expect(first.nextCombo).toBe(1);
    expect(first.isPenalty).toBe(false);

    const gold = evaluateFrogBoop('gold', first.nextScore, first.nextCombo);
    expect(gold.scoreDelta).toBe(33);
    expect(gold.nextScore).toBe(43);
    expect(gold.nextCombo).toBe(2);
  });

  it('penalizes spicy red crabs (-15 floor 0, combo reset) and breaks streak on empty mashing', () => {
    const bonk = evaluateFrogBoop('crab', 22, 4);
    expect(bonk.isPenalty).toBe(true);
    expect(bonk.nextScore).toBe(7);
    expect(bonk.nextCombo).toBe(0);

    const floorBonk = evaluateFrogBoop('crab', 10, 2);
    expect(floorBonk.nextScore).toBe(0);
    expect(floorBonk.nextCombo).toBe(0);

    const emptyMash = evaluateFrogBoop('empty', 20, 5);
    expect(emptyMash.nextScore).toBe(20);
    expect(emptyMash.nextCombo).toBe(0);
  });

  it('ramps adaptive pace smoothly and always guarantees frogs on an empty pond', () => {
    const early = computeFrogPace(0, 35);
    const late = computeFrogPace(35, 35);
    expect(late.spawnIntervalMs).toBeLessThan(early.spawnIntervalMs);
    expect(late.maxActive).toBeGreaterThanOrEqual(early.maxActive);

    const emptyBoard = Array<FrogCellKind>(16).fill('empty');
    const firstSpawn = pickFrogSpawn(emptyBoard, 10, () => 0.01);
    expect(firstSpawn).not.toBeNull();
    expect(firstSpawn?.kind === 'frog' || firstSpawn?.kind === 'gold').toBe(true);
  });
});

describe('3. Glow-Echo musical Simon Says logic', () => {
  it('starts at 1 note, advances step-by-step, and rejects wrong notes', () => {
    const seq1 = appendEchoStep([], () => 0.25);
    expect(seq1).toHaveLength(1);
    const seq2 = appendEchoStep(seq1, () => 0.75);
    expect(seq2).toHaveLength(2);

    const wrongKey = (seq2[0]! + 1) % 16;
    expect(evaluateEchoInput(seq2, 0, wrongKey).outcome).toBe('wrong-note');

    const step0 = evaluateEchoInput(seq2, 0, seq2[0]!);
    expect(step0).toEqual({ outcome: 'step-ok', nextIndex: 1 });

    const step1 = evaluateEchoInput(seq2, 1, seq2[1]!);
    expect(step1).toEqual({ outcome: 'round-complete' });
  });
});

describe('4. Rocket Fuel Co-op logic', () => {
  it('picks tandem pairs across opposite halves of the 4x4 pad', () => {
    const pair = pickTandemPair(new Set([0, 15]), () => 0.5);
    expect(pair).not.toBeNull();
    if (pair) {
      expect(pair[0]).not.toBe(pair[1]);
      expect(pair[0] % 4).toBeLessThanOrEqual(1);
      expect(pair[1] % 4).toBeGreaterThanOrEqual(2);
    }
    expect(FUEL_SINGLE_GAIN).toBe(10);
    expect(FUEL_TANDEM_GAIN).toBe(20);
    expect(ROCKET_GOAL_FUEL).toBe(100);
  });

  it('requires BOTH keys for a tandem super-cell (1 key never triggers)', () => {
    const pair: [number, number] = [1, 14];
    // Pressing only 1 key fails
    expect(checkTandemSync(pair, new Set([1]), { 1: 1000 }, 1050)).toBe(false);
    // Holding both simultaneously succeeds
    expect(checkTandemSync(pair, new Set([1, 14]), {}, 1050)).toBe(true);
    // Tapping both within friendly 450ms co-op sync window succeeds
    expect(checkTandemSync(pair, new Set(), { 1: 1000, 14: 1320 }, 1350, 450)).toBe(true);
    // Tapping too far apart fails
    expect(checkTandemSync(pair, new Set(), { 1: 1000, 14: 1900 }, 1950, 450)).toBe(false);
  });
});

describe('5. Critter Hide & Seek Manhattan heat calculation', () => {
  it('computes exact 4x4 Manhattan distances and maps all 5 heat tiers', () => {
    expect(manhattanDistance4x4(0, 0)).toBe(0);
    expect(manhattanDistance4x4(0, 1)).toBe(1);
    expect(manhattanDistance4x4(0, 5)).toBe(2);
    expect(manhattanDistance4x4(0, 6)).toBe(3);
    expect(manhattanDistance4x4(0, 15)).toBe(6);

    expect(classifyCritterHeat(5, 5).heat).toBe('found');
    expect(classifyCritterHeat(4, 5).heat).toBe('hot');
    expect(classifyCritterHeat(0, 5).heat).toBe('warm');
    expect(classifyCritterHeat(3, 5).heat).toBe('cool');
    expect(classifyCritterHeat(15, 5).heat).toBe('cold');
  });
});

describe('6. Beat Monster Jam mapping & 8-step sequencer', () => {
  it('maps rows 0..3 cleanly to dino, frog, cat, and bot', () => {
    expect(getBeatKeyAction(0).monster).toBe('dino');
    expect(getBeatKeyAction(5).monster).toBe('frog');
    expect(getBeatKeyAction(9).monster).toBe('cat');
    expect(getBeatKeyAction(14).monster).toBe('bot');
    expect(TEMPO_BPMS.slow).toBeLessThan(TEMPO_BPMS.medium);
    expect(TEMPO_BPMS.medium).toBeLessThan(TEMPO_BPMS.fast);
  });

  it('toggles 8-step loop cells immutably', () => {
    const empty = createEmptyLoopPattern();
    expect(empty).toHaveLength(BEAT_STEPS);
    expect(empty[0]).toHaveLength(16);

    const toggled = toggleLoopStep(empty, 3, 12);
    expect(empty[3]![12]).toBe(false);
    expect(toggled[3]![12]).toBe(true);

    const untoggled = toggleLoopStep(toggled, 3, 12);
    expect(untoggled[3]![12]).toBe(false);
  });
});
