import { describe, expect, it, vi } from 'vitest';
import type { SoundCue, SoundEngineAPI } from '../shared/audioTypes';
import type { KeyEvent, LEDFrame, MascotMood } from '../shared/types';
import { exportProgramToCircuitPython } from './circuitpythonExport';
import { BlockProgramRunner, type BlockRuntimeCallbacks } from './engine';
import {
  createStarterProgram,
  MAGIC_RECIPES,
  parseProgram,
  serializeProgram,
  starterProgram,
} from './presets';
import type { BlockProgram } from './types';

function makeMockSound(): SoundEngineAPI & { played: SoundCue[] } {
  const played: SoundCue[] = [];
  let muted = false;
  return {
    played,
    isMuted: () => muted,
    setMuted: (m) => {
      muted = m;
    },
    unlock: () => {},
    play: (cue) => {
      played.push(cue);
    },
    playNote: () => {},
  };
}

function makeKeyEvent(uiIndex: number, pressed = true): KeyEvent {
  return {
    uiIndex,
    hwIndex: uiIndex,
    pressed,
    timestampMs: 100,
    source: 'pointer',
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Magic Blocks Engine, Presets & CircuitPython Export', () => {
  it('starterProgram satisfies Gate V5 clean single-rule contract', () => {
    expect(starterProgram.version).toBe(1);
    expect(starterProgram.rules).toHaveLength(1);
    const rule = starterProgram.rules[0]!;
    expect(rule.hat).toMatchObject({ kind: 'when_key', keyIndex: 0 });
    expect(rule.body).toHaveLength(2);
    expect(rule.body[0]).toMatchObject({ kind: 'light_key', target: 0 });
    expect(rule.body[1]).toMatchObject({ kind: 'play_sound', cue: 'boing' });
  });

  it('executes when_key, light_key, play_sound, and active block callbacks', async () => {
    const sound = makeMockSound();
    const frames: LEDFrame[] = [];
    const activeIds: (string | null)[] = [];
    const cb: BlockRuntimeCallbacks = {
      onFrameChange: (f) => frames.push(f),
      sound,
      onMascotChange: vi.fn(),
      onConfetti: vi.fn(),
      getPressedKeys: () => new Set(),
      onActiveBlock: (id) => activeIds.push(id),
    };

    const runner = new BlockProgramRunner(cb, { sleep: async () => {} });
    runner.start(createStarterProgram());

    // Pressing unrelated key 5 should not trigger Key 1 rule
    runner.handleKeyEvent(makeKeyEvent(5, true));
    await flushMicrotasks();
    expect(sound.played).toEqual([]);

    // Pressing Key 1 (uiIndex 0) triggers light + boing
    runner.handleKeyEvent(makeKeyEvent(0, true));
    await flushMicrotasks();
    expect(sound.played).toEqual(['boing']);
    const lastFrame = frames[frames.length - 1]!;
    expect(lastFrame[0]).toEqual([56, 226, 196]);
    expect(activeIds).toContain('blk_starter_light');
    expect(activeIds).toContain('blk_starter_sound');
    expect(activeIds[activeIds.length - 1]).toBeNull();
    runner.stop();
  });

  it('supports repeat loops, wait, if_key_pressed, mascot, confetti, and change_score', async () => {
    const sound = makeMockSound();
    const moods: MascotMood[] = [];
    const scores: number[] = [];
    const sleepCalls: number[] = [];
    let confettiCount = 0;
    const heldKeys = new Set<number>([3]);

    const program: BlockProgram = {
      version: 1,
      id: 'test-complex',
      name: 'Complex Test',
      rules: [
        {
          id: 'r1',
          hat: { id: 'h1', kind: 'when_start' },
          body: [
            {
              id: 'rep1',
              kind: 'repeat',
              times: 3,
              children: [
                { id: 'sc1', kind: 'change_score', delta: 1 },
                { id: 'w1', kind: 'wait', ms: 200 },
              ],
            },
            {
              id: 'if1',
              kind: 'if_key_pressed',
              keyIndex: 3,
              children: [
                { id: 'cf1', kind: 'confetti' },
                { id: 'ms1', kind: 'mascot_react', mood: 'cheering' },
              ],
            },
            {
              id: 'if2',
              kind: 'if_key_pressed',
              keyIndex: 9, // not held -> skipped
              children: [{ id: 'snd_skip', kind: 'play_sound', cue: 'bonk' }],
            },
            { id: 'sc_dec', kind: 'change_score', delta: -1 },
          ],
        },
      ],
    };

    const runner = new BlockProgramRunner(
      {
        onFrameChange: () => {},
        sound,
        onMascotChange: (m) => moods.push(m),
        onConfetti: () => {
          confettiCount += 1;
        },
        getPressedKeys: () => heldKeys,
        onScoreChange: (s) => scores.push(s),
      },
      {
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      },
    );

    runner.start(program);
    await flushMicrotasks();

    expect(sleepCalls).toEqual([200, 200, 200]);
    expect(confettiCount).toBe(1);
    expect(moods).toEqual(['cheering']);
    expect(sound.played).toEqual([]);
    expect(runner.getScore()).toBe(2); // 0 -> 1 -> 2 -> 3 -> 2
    expect(scores).toEqual([0, 1, 2, 3, 2]);
    runner.stop();
  });

  it('cancels in-flight waits cleanly when stop() is called', async () => {
    const sound = makeMockSound();
    let releaseWait!: () => void;

    const program: BlockProgram = {
      version: 1,
      id: 'test-cancel',
      name: 'Cancel Test',
      rules: [
        {
          id: 'r1',
          hat: { id: 'h1', kind: 'when_start' },
          body: [
            { id: 's1', kind: 'play_sound', cue: 'pop' },
            { id: 'w1', kind: 'wait', ms: 1000 },
            { id: 's2', kind: 'play_sound', cue: 'win' },
          ],
        },
      ],
    };

    const runner = new BlockProgramRunner(
      {
        onFrameChange: () => {},
        sound,
        onMascotChange: () => {},
        onConfetti: () => {},
        getPressedKeys: () => new Set(),
      },
      {
        sleep: (_ms, signal) =>
          new Promise<void>((resolve) => {
            releaseWait = resolve;
            signal.addEventListener('abort', () => resolve(), { once: true });
          }),
      },
    );

    runner.start(program);
    await flushMicrotasks();
    expect(sound.played).toEqual(['pop']);

    // Stop before the wait completes
    runner.stop();
    releaseWait();
    await flushMicrotasks();

    // 'win' MUST NOT fire after cancellation
    expect(sound.played).toEqual(['pop']);
    expect(runner.isRunning()).toBe(false);
  });

  it('enforces hard step safety cap on heavy nested repeats', async () => {
    const sound = makeMockSound();
    let hitCap = false;

    const heavyProgram: BlockProgram = {
      version: 1,
      id: 'heavy',
      name: 'Heavy Loop',
      rules: [
        {
          id: 'r1',
          hat: { id: 'h1', kind: 'when_start' },
          body: [
            {
              id: 'rep_outer',
              kind: 'repeat',
              times: 8,
              children: [
                {
                  id: 'rep_inner',
                  kind: 'repeat',
                  times: 8,
                  children: [{ id: 'snd', kind: 'play_sound', cue: 'tap' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const runner = new BlockProgramRunner(
      {
        onFrameChange: () => {},
        sound,
        onMascotChange: () => {},
        onConfetti: () => {},
        getPressedKeys: () => new Set(),
        onStepLimitHit: () => {
          hitCap = true;
        },
      },
      { maxStepsPerExecution: 20, sleep: async () => {} },
    );

    runner.start(heavyProgram);
    await flushMicrotasks();
    expect(hitCap).toBe(true);
    expect(sound.played.length).toBeLessThan(20);
    runner.stop();
  });

  it('round-trips starter and all 4 Magic Recipes cleanly through JSON serialization', () => {
    const allPrograms = [createStarterProgram(), ...MAGIC_RECIPES];
    expect(MAGIC_RECIPES).toHaveLength(4);

    for (const prog of allPrograms) {
      const json = serializeProgram(prog);
      const parsed = parseProgram(json);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.program).toEqual(prog);
      }
    }
  });

  it('rejects corrupt, malformed, or out-of-range JSON safely', () => {
    expect(parseProgram('{not json')).toMatchObject({ ok: false });
    expect(parseProgram('[]')).toMatchObject({ ok: false });
    expect(parseProgram(JSON.stringify({ version: 99, id: 'x', name: 'x', rules: [] }))).toMatchObject({
      ok: false,
    });
    expect(
      parseProgram(
        JSON.stringify({
          version: 1,
          id: 'bad-key',
          name: 'Bad Key',
          rules: [{ id: 'r1', hat: { id: 'h1', kind: 'when_key', keyIndex: 99 }, body: [] }],
        }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseProgram(
        JSON.stringify({
          version: 1,
          id: 'bad-block',
          name: 'Bad Block',
          rules: [
            {
              id: 'r1',
              hat: { id: 'h1', kind: 'when_any_key' },
              body: [{ id: 'b1', kind: 'play_sound', cue: 'nonexistent_sound' }],
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: false });
  });

  it('generates clean standalone Keybow 2040 CircuitPython code.py', () => {
    // Starter program (UI Key 1 = physical SW3 at rotation 0)
    const starterPy = exportProgramToCircuitPython(createStarterProgram());
    expect(starterPy).toContain('from pmk import PMK');
    expect(starterPy).toContain('from pmk.platform.keybow2040 import Keybow2040 as Hardware');
    expect(starterPy).toContain('if key.number == 3:  # Key 1');
    expect(starterPy).toContain('keys[3].set_led(56, 226, 196)');
    expect(starterPy).toContain('while True:');

    // Recipes with repeat, rainbow_wave, if_key_pressed, every_tick, score
    for (const recipe of MAGIC_RECIPES) {
      const py = exportProgramToCircuitPython(recipe);
      expect(py).toContain(`# Program: ${recipe.name}`);
      expect(py).toContain('keybow.update()');
    }

    const alarmPy = exportProgramToCircuitPython(MAGIC_RECIPES[2]!);
    expect(alarmPy).toContain('for _ in range(4):');
    expect(alarmPy).toContain('keybow.set_all(255, 58, 72)');
    expect(alarmPy).toContain('time.sleep(0.20)');

    const chaserPy = exportProgramToCircuitPython(MAGIC_RECIPES[3]!);
    expect(chaserPy).toContain('if keys[15].pressed:  # Key 4 (SW15)');
    expect(chaserPy).toContain('score = max(0, score + 1)');
  });

  it('supports when_any_key trigger target, rainbow_wave, sparkle_burst, random_key_light, and score reset', async () => {
    const sound = makeMockSound();
    const frames: LEDFrame[] = [];
    const program: BlockProgram = {
      version: 1,
      id: 'all-blocks',
      name: 'All Blocks',
      rules: [
        {
          id: 'r_any',
          hat: { id: 'h_any', kind: 'when_any_key' },
          body: [
            { id: 'b1', kind: 'light_key', target: 'trigger', color: [10, 20, 30] },
            { id: 'b2', kind: 'rainbow_wave', durationMs: 240 },
            { id: 'b3', kind: 'sparkle_burst', count: 3 },
            { id: 'b4', kind: 'random_key_light', color: [255, 128, 0] },
            { id: 'b5', kind: 'change_score', delta: 1 },
            { id: 'b6', kind: 'change_score', delta: 0 },
          ],
        },
      ],
    };

    const runner = new BlockProgramRunner(
      {
        onFrameChange: (f) => frames.push(f),
        sound,
        onMascotChange: () => {},
        onConfetti: () => {},
        getPressedKeys: () => new Set(),
      },
      { sleep: async () => {}, rng: () => 0.25 },
    );

    runner.start(program);
    runner.handleKeyEvent(makeKeyEvent(11, true));
    await flushMicrotasks();

    // First frame after start (blank) + trigger light on key 11
    expect(frames[1]![11]).toEqual([10, 20, 30]);
    // Final frame includes deterministic random_key_light at index floor(0.25 * 16) = 4
    expect(frames[frames.length - 1]![4]).toEqual([255, 128, 0]);
    // Score incremented then reset to 0
    expect(runner.getScore()).toBe(0);
    runner.stop();
  });

  it('runs every_tick intervals and stops them cleanly on stop()', () => {
    vi.useFakeTimers();
    try {
      const sound = makeMockSound();
      const program: BlockProgram = {
        version: 1,
        id: 'tick-test',
        name: 'Ticker',
        rules: [
          {
            id: 'r_tick',
            hat: { id: 'h_tick', kind: 'every_tick', intervalMs: 250 },
            body: [{ id: 'b_snd', kind: 'play_sound', cue: 'drum-kick' }],
          },
        ],
      };

      const runner = new BlockProgramRunner(
        {
          onFrameChange: () => {},
          sound,
          onMascotChange: () => {},
          onConfetti: () => {},
          getPressedKeys: () => new Set(),
        },
        { sleep: async () => {} },
      );

      runner.start(program);
      vi.advanceTimersByTime(760);
      expect(sound.played).toHaveLength(3);

      runner.stop();
      vi.advanceTimersByTime(1000);
      expect(sound.played).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
