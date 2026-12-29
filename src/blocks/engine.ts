import type { SoundEngineAPI } from '../shared/audioTypes';
import {
  clampByte,
  hslToRgb,
  type KeyEvent,
  type LEDFrame,
  makeBlankFrame,
  type MascotMood,
  type RGB,
} from '../shared/types';
import type { BlockNode, BlockProgram, BlockRule } from './types';

export interface BlockRuntimeCallbacks {
  onFrameChange: (frame: LEDFrame) => void;
  sound: SoundEngineAPI;
  onMascotChange: (mood: MascotMood, badge?: string) => void;
  onConfetti: () => void;
  getPressedKeys: () => ReadonlySet<number>;
  onActiveBlock?: (blockId: string | null, ruleId?: string) => void;
  onScoreChange?: (score: number) => void;
  onStepLimitHit?: (ruleId: string) => void;
}

export interface BlockRunnerOptions {
  /** Hard safety cap on block steps per single rule execution to prevent freezes */
  maxStepsPerExecution?: number;
  /** Maximum simultaneous runs of a single rule */
  maxConcurrencyPerRule?: number;
  /** Maximum nesting depth for repeat / if blocks */
  maxDepth?: number;
  /** Optional deterministic RNG for tests */
  rng?: () => number;
  /** Optional injectable cancellable sleep for fast deterministic tests */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const DEFAULT_MAX_STEPS = 240;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_MAX_DEPTH = 6;

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function clampKey(idx: number): number {
  if (!Number.isFinite(idx)) return 0;
  return Math.max(0, Math.min(15, Math.trunc(idx)));
}

function clampRgb(rgb: RGB): RGB {
  return [clampByte(rgb[0]), clampByte(rgb[1]), clampByte(rgb[2])] as const;
}

interface ExecutionState {
  steps: number;
  triggerKey: number | null;
  signal: AbortSignal;
  ruleId: string;
}

export class BlockProgramRunner {
  private readonly cb: BlockRuntimeCallbacks;
  private readonly maxSteps: number;
  private readonly maxConcurrency: number;
  private readonly maxDepth: number;
  private readonly rng: () => number;
  private readonly sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;

  private program: BlockProgram | null = null;
  private running = false;
  private abortController: AbortController | null = null;
  private intervals = new Set<ReturnType<typeof setInterval>>();
  private activePerRule = new Map<string, number>();
  private frame: LEDFrame = makeBlankFrame();
  private score = 0;

  constructor(callbacks: BlockRuntimeCallbacks, options: BlockRunnerOptions = {}) {
    this.cb = callbacks;
    this.maxSteps = Math.max(10, options.maxStepsPerExecution ?? DEFAULT_MAX_STEPS);
    this.maxConcurrency = Math.max(1, options.maxConcurrencyPerRule ?? DEFAULT_MAX_CONCURRENCY);
    this.maxDepth = Math.max(1, options.maxDepth ?? DEFAULT_MAX_DEPTH);
    this.rng = options.rng ?? Math.random;
    this.sleepFn = options.sleep ?? defaultSleep;
  }

  start(program: BlockProgram): void {
    this.stop();
    this.program = program;
    this.running = true;
    this.abortController = new AbortController();
    this.frame = makeBlankFrame();
    this.score = 0;
    this.cb.onScoreChange?.(0);
    this.emitFrame();

    const signal = this.abortController.signal;

    for (const rule of program.rules) {
      if (rule.hat.kind === 'when_start') {
        void this.launchRule(rule, null, signal);
      } else if (rule.hat.kind === 'every_tick') {
        const ms = Math.max(120, rule.hat.intervalMs);
        const handle = setInterval(() => {
          if (!this.running || signal.aborted) return;
          void this.launchRule(rule, null, signal);
        }, ms);
        this.intervals.add(handle);
      }
    }
  }

  stop(): void {
    this.running = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    for (const handle of this.intervals) {
      clearInterval(handle);
    }
    this.intervals.clear();
    this.activePerRule.clear();
    this.cb.onActiveBlock?.(null);
  }

  handleKeyEvent(ev: KeyEvent): void {
    if (!this.running || !ev.pressed || !this.program || !this.abortController) return;
    const signal = this.abortController.signal;
    if (signal.aborted) return;

    for (const rule of this.program.rules) {
      if (rule.hat.kind === 'when_any_key') {
        void this.launchRule(rule, ev.uiIndex, signal);
      } else if (rule.hat.kind === 'when_key' && rule.hat.keyIndex === ev.uiIndex) {
        void this.launchRule(rule, ev.uiIndex, signal);
      }
    }
  }

  /**
   * Utility for awaiting all currently scheduled rule runs in tests or scripted flows.
   */
  isRunning(): boolean {
    return this.running;
  }

  getScore(): number {
    return this.score;
  }

  getFrame(): LEDFrame {
    return this.frame.map((c) => [...c] as unknown as RGB);
  }

  private emitFrame(): void {
    this.cb.onFrameChange(this.frame.map((c) => [...c] as unknown as RGB));
  }

  private async launchRule(
    rule: BlockRule,
    triggerKey: number | null,
    signal: AbortSignal,
  ): Promise<void> {
    const activeCount = this.activePerRule.get(rule.id) ?? 0;
    if (activeCount >= this.maxConcurrency) {
      return;
    }
    this.activePerRule.set(rule.id, activeCount + 1);

    const execState: ExecutionState = {
      steps: 0,
      triggerKey,
      signal,
      ruleId: rule.id,
    };

    try {
      this.cb.onActiveBlock?.(rule.hat.id, rule.id);
      await this.executeNodes(rule.body, execState, 0);
    } finally {
      const remaining = (this.activePerRule.get(rule.id) ?? 1) - 1;
      if (remaining <= 0) {
        this.activePerRule.delete(rule.id);
      } else {
        this.activePerRule.set(rule.id, remaining);
      }
      if (!signal.aborted && this.activePerRule.size === 0) {
        this.cb.onActiveBlock?.(null);
      }
    }
  }

  private async executeNodes(
    nodes: readonly BlockNode[],
    state: ExecutionState,
    depth: number,
  ): Promise<void> {
    if (depth > this.maxDepth) return;

    for (const node of nodes) {
      if (state.signal.aborted || !this.running) return;
      state.steps += 1;
      if (state.steps > this.maxSteps) {
        this.cb.onStepLimitHit?.(state.ruleId);
        return;
      }

      this.cb.onActiveBlock?.(node.id, state.ruleId);

      switch (node.kind) {
        case 'light_key': {
          const idx =
            node.target === 'trigger'
              ? clampKey(state.triggerKey ?? 0)
              : clampKey(node.target);
          this.frame[idx] = clampRgb(node.color);
          this.emitFrame();
          break;
        }

        case 'light_all': {
          const rgb = clampRgb(node.color);
          this.frame = Array.from({ length: 16 }, () => rgb);
          this.emitFrame();
          break;
        }

        case 'clear_all': {
          this.frame = makeBlankFrame();
          this.emitFrame();
          break;
        }

        case 'rainbow_wave': {
          const totalMs = Math.max(200, Math.min(4000, node.durationMs));
          const stepMs = 60;
          const frames = Math.max(3, Math.round(totalMs / stepMs));
          for (let f = 0; f < frames; f++) {
            if (state.signal.aborted || !this.running) return;
            const next = makeBlankFrame();
            for (let k = 0; k < 16; k++) {
              const r = Math.floor(k / 4);
              const c = k % 4;
              const hue = ((r + c) * 32 + f * 24) % 360;
              next[k] = hslToRgb(hue, 0.96, 0.54);
            }
            this.frame = next;
            this.emitFrame();
            await this.sleepFn(stepMs, state.signal);
          }
          break;
        }

        case 'sparkle_burst': {
          const count = Math.max(1, Math.min(16, Math.round(node.count)));
          for (let s = 0; s < count; s++) {
            if (state.signal.aborted || !this.running) return;
            const key = Math.min(15, Math.floor(this.rng() * 16));
            const hue = Math.floor(this.rng() * 360);
            this.frame[key] = hslToRgb(hue, 0.96, 0.56);
            this.emitFrame();
            await this.sleepFn(75, state.signal);
          }
          break;
        }

        case 'play_sound': {
          this.cb.sound.play(node.cue, state.triggerKey ?? undefined);
          break;
        }

        case 'mascot_react': {
          this.cb.onMascotChange(node.mood);
          break;
        }

        case 'confetti': {
          this.cb.onConfetti();
          break;
        }

        case 'wait': {
          const ms = Math.max(50, Math.min(3000, node.ms));
          await this.sleepFn(ms, state.signal);
          break;
        }

        case 'repeat': {
          const times = Math.max(1, Math.min(8, Math.round(node.times)));
          for (let i = 0; i < times; i++) {
            if (state.signal.aborted || !this.running) return;
            await this.executeNodes(node.children, state, depth + 1);
            if (state.steps > this.maxSteps) return;
          }
          break;
        }

        case 'if_key_pressed': {
          const pressed = this.cb.getPressedKeys();
          if (pressed.has(clampKey(node.keyIndex))) {
            await this.executeNodes(node.children, state, depth + 1);
          }
          break;
        }

        case 'random_key_light': {
          const key = Math.min(15, Math.floor(this.rng() * 16));
          const rgb =
            node.color === 'random'
              ? hslToRgb(Math.floor(this.rng() * 360), 0.95, 0.55)
              : clampRgb(node.color);
          this.frame[key] = rgb;
          this.emitFrame();
          break;
        }

        case 'change_score': {
          if (node.delta === 0) {
            this.score = 0;
          } else {
            this.score = Math.max(0, this.score + node.delta);
          }
          this.cb.onScoreChange?.(this.score);
          break;
        }
      }
    }
  }
}
