import type { SoundCue } from '../shared/audioTypes';
import { clampByte, type MascotMood, type RGB } from '../shared/types';
import {
  type BlockNode,
  type BlockProgram,
  type BlockRule,
  type HatBlock,
  type ScoreDelta,
  type TickIntervalMs,
  VALID_MASCOT_MOODS,
  VALID_SOUND_CUES,
  type WaitDurationMs,
} from './types';

/**
 * Gate V5 Clean Entry Starter Program:
 * Exactly 1 welcoming rule: When [Key 1] Pressed -> Light [Key 1] + Play Boing.
 */
export const starterProgram: BlockProgram = {
  version: 1,
  id: 'starter-boing',
  name: 'My First Magic Button',
  icon: '✨',
  rules: [
    {
      id: 'rule_starter_1',
      hat: { id: 'hat_starter_1', kind: 'when_key', keyIndex: 0 },
      body: [
        { id: 'blk_starter_light', kind: 'light_key', target: 0, color: [56, 226, 196] },
        { id: 'blk_starter_sound', kind: 'play_sound', cue: 'boing' },
      ],
    },
  ],
};

export function createStarterProgram(): BlockProgram {
  return JSON.parse(JSON.stringify(starterProgram)) as BlockProgram;
}

export const MAGIC_RECIPES: readonly BlockProgram[] = [
  {
    version: 1,
    id: 'recipe-rainbow-ripple',
    name: 'Rainbow Ripple',
    icon: '🌈',
    rules: [
      {
        id: 'rule_rr_1',
        hat: { id: 'hat_rr_1', kind: 'when_any_key' },
        body: [
          { id: 'blk_rr_1', kind: 'light_key', target: 'trigger', color: [255, 214, 52] },
          { id: 'blk_rr_2', kind: 'play_sound', cue: 'sparkle' },
          { id: 'blk_rr_3', kind: 'rainbow_wave', durationMs: 700 },
          { id: 'blk_rr_4', kind: 'sparkle_burst', count: 5 },
          { id: 'blk_rr_5', kind: 'mascot_react', mood: 'excited' },
        ],
      },
    ],
  },
  {
    version: 1,
    id: 'recipe-dance-party',
    name: 'Dance Party',
    icon: '🪩',
    rules: [
      {
        id: 'rule_dp_1',
        hat: { id: 'hat_dp_1', kind: 'every_tick', intervalMs: 500 },
        body: [
          { id: 'blk_dp_1', kind: 'random_key_light', color: 'random' },
          { id: 'blk_dp_2', kind: 'random_key_light', color: 'random' },
          { id: 'blk_dp_3', kind: 'mascot_react', mood: 'dancing' },
        ],
      },
      {
        id: 'rule_dp_2',
        hat: { id: 'hat_dp_2', kind: 'when_any_key' },
        body: [
          { id: 'blk_dp_4', kind: 'play_sound', cue: 'drum-kick' },
          { id: 'blk_dp_5', kind: 'confetti' },
          { id: 'blk_dp_6', kind: 'change_score', delta: 1 },
        ],
      },
    ],
  },
  {
    version: 1,
    id: 'recipe-secret-alarm',
    name: 'Secret Alarm',
    icon: '🚨',
    rules: [
      {
        id: 'rule_sa_1',
        hat: { id: 'hat_sa_1', kind: 'when_key', keyIndex: 0 },
        body: [
          { id: 'blk_sa_1', kind: 'mascot_react', mood: 'oops' },
          {
            id: 'blk_sa_2',
            kind: 'repeat',
            times: 4,
            children: [
              { id: 'blk_sa_3', kind: 'light_all', color: [255, 58, 72] },
              { id: 'blk_sa_4', kind: 'play_sound', cue: 'zap' },
              { id: 'blk_sa_5', kind: 'wait', ms: 200 },
              { id: 'blk_sa_6', kind: 'clear_all' },
              { id: 'blk_sa_7', kind: 'wait', ms: 200 },
            ],
          },
          { id: 'blk_sa_8', kind: 'play_sound', cue: 'giggle' },
        ],
      },
    ],
  },
  {
    version: 1,
    id: 'recipe-color-chaser',
    name: 'Color Chaser',
    icon: '☄️',
    rules: [
      {
        id: 'rule_cc_1',
        hat: { id: 'hat_cc_1', kind: 'when_key', keyIndex: 0 },
        body: [
          { id: 'blk_cc_1', kind: 'clear_all' },
          { id: 'blk_cc_2', kind: 'light_key', target: 0, color: [255, 92, 168] },
          { id: 'blk_cc_3', kind: 'play_sound', cue: 'pop' },
          { id: 'blk_cc_4', kind: 'wait', ms: 200 },
          { id: 'blk_cc_5', kind: 'light_key', target: 1, color: [255, 214, 52] },
          { id: 'blk_cc_6', kind: 'wait', ms: 200 },
          { id: 'blk_cc_7', kind: 'light_key', target: 2, color: [73, 230, 124] },
          { id: 'blk_cc_8', kind: 'wait', ms: 200 },
          { id: 'blk_cc_9', kind: 'light_key', target: 3, color: [56, 226, 196] },
          { id: 'blk_cc_10', kind: 'change_score', delta: 1 },
          {
            id: 'blk_cc_11',
            kind: 'if_key_pressed',
            keyIndex: 3,
            children: [
              { id: 'blk_cc_12', kind: 'confetti' },
              { id: 'blk_cc_13', kind: 'play_sound', cue: 'win' },
              { id: 'blk_cc_14', kind: 'mascot_react', mood: 'cheering' },
            ],
          },
        ],
      },
    ],
  },
];

export function serializeProgram(program: BlockProgram): string {
  return JSON.stringify(program, null, 2);
}

export type ParseProgramResult =
  | { ok: true; program: BlockProgram }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseRgb(v: unknown): RGB | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return [clampByte(v[0] as number), clampByte(v[1] as number), clampByte(v[2] as number)] as const;
}

function isValidKeyIndex(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 15;
}

function parseHat(raw: unknown): HatBlock | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.kind !== 'string') {
    return null;
  }
  switch (raw.kind) {
    case 'when_key':
      if (!isValidKeyIndex(raw.keyIndex)) return null;
      return { id: raw.id, kind: 'when_key', keyIndex: raw.keyIndex };
    case 'when_any_key':
      return { id: raw.id, kind: 'when_any_key' };
    case 'when_start':
      return { id: raw.id, kind: 'when_start' };
    case 'every_tick': {
      const ms = raw.intervalMs;
      if (ms !== 250 && ms !== 500 && ms !== 1000) return null;
      return { id: raw.id, kind: 'every_tick', intervalMs: ms as TickIntervalMs };
    }
    default:
      return null;
  }
}

function parseNode(raw: unknown, depth = 0): BlockNode | null {
  if (depth > 8 || !isRecord(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.kind !== 'string') {
    return null;
  }
  switch (raw.kind) {
    case 'light_key': {
      const target = raw.target;
      if (target !== 'trigger' && !isValidKeyIndex(target)) return null;
      const color = parseRgb(raw.color);
      if (!color) return null;
      return { id: raw.id, kind: 'light_key', target, color };
    }
    case 'light_all': {
      const color = parseRgb(raw.color);
      if (!color) return null;
      return { id: raw.id, kind: 'light_all', color };
    }
    case 'rainbow_wave': {
      if (typeof raw.durationMs !== 'number' || !Number.isFinite(raw.durationMs) || raw.durationMs < 100) {
        return null;
      }
      return {
        id: raw.id,
        kind: 'rainbow_wave',
        durationMs: Math.min(5000, Math.round(raw.durationMs)),
      };
    }
    case 'sparkle_burst': {
      if (typeof raw.count !== 'number' || !Number.isFinite(raw.count) || raw.count < 1) return null;
      return {
        id: raw.id,
        kind: 'sparkle_burst',
        count: Math.min(20, Math.round(raw.count)),
      };
    }
    case 'clear_all':
      return { id: raw.id, kind: 'clear_all' };
    case 'play_sound': {
      if (typeof raw.cue !== 'string' || !VALID_SOUND_CUES.has(raw.cue)) return null;
      return { id: raw.id, kind: 'play_sound', cue: raw.cue as SoundCue };
    }
    case 'mascot_react': {
      if (typeof raw.mood !== 'string' || !VALID_MASCOT_MOODS.has(raw.mood)) return null;
      return { id: raw.id, kind: 'mascot_react', mood: raw.mood as MascotMood };
    }
    case 'confetti':
      return { id: raw.id, kind: 'confetti' };
    case 'wait': {
      if (raw.ms !== 200 && raw.ms !== 500 && raw.ms !== 1000) return null;
      return { id: raw.id, kind: 'wait', ms: raw.ms as WaitDurationMs };
    }
    case 'repeat': {
      if (typeof raw.times !== 'number' || !Number.isInteger(raw.times) || raw.times < 2 || raw.times > 8) {
        return null;
      }
      if (!Array.isArray(raw.children)) return null;
      const children: BlockNode[] = [];
      for (const ch of raw.children) {
        const parsed = parseNode(ch, depth + 1);
        if (!parsed) return null;
        children.push(parsed);
      }
      return { id: raw.id, kind: 'repeat', times: raw.times, children };
    }
    case 'if_key_pressed': {
      if (!isValidKeyIndex(raw.keyIndex) || !Array.isArray(raw.children)) return null;
      const children: BlockNode[] = [];
      for (const ch of raw.children) {
        const parsed = parseNode(ch, depth + 1);
        if (!parsed) return null;
        children.push(parsed);
      }
      return { id: raw.id, kind: 'if_key_pressed', keyIndex: raw.keyIndex, children };
    }
    case 'random_key_light': {
      if (raw.color === 'random') {
        return { id: raw.id, kind: 'random_key_light', color: 'random' };
      }
      const color = parseRgb(raw.color);
      if (!color) return null;
      return { id: raw.id, kind: 'random_key_light', color };
    }
    case 'change_score': {
      if (raw.delta !== 1 && raw.delta !== -1 && raw.delta !== 0) return null;
      return { id: raw.id, kind: 'change_score', delta: raw.delta as ScoreDelta };
    }
    default:
      return null;
  }
}

export function isValidBlockProgram(value: unknown): value is BlockProgram {
  if (!isRecord(value)) return false;
  if (value.version !== 1) return false;
  if (typeof value.id !== 'string' || !value.id) return false;
  if (typeof value.name !== 'string' || !value.name) return false;
  if (!Array.isArray(value.rules)) return false;

  for (const r of value.rules) {
    if (!isRecord(r) || typeof r.id !== 'string' || !r.id) return false;
    if (!parseHat(r.hat)) return false;
    if (!Array.isArray(r.body)) return false;
    for (const node of r.body) {
      if (!parseNode(node, 0)) return false;
    }
  }
  return true;
}

export function parseProgram(raw: string): ParseProgramResult {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'That text is not valid JSON.' };
  }
  if (!isRecord(decoded)) {
    return { ok: false, error: 'Program must be a JSON object.' };
  }
  if (decoded.version !== 1) {
    return { ok: false, error: 'Unsupported program version (expected version 1).' };
  }
  if (typeof decoded.id !== 'string' || !decoded.id.trim()) {
    return { ok: false, error: 'Program is missing an id.' };
  }
  if (typeof decoded.name !== 'string' || !decoded.name.trim()) {
    return { ok: false, error: 'Program is missing a name.' };
  }
  if (!Array.isArray(decoded.rules)) {
    return { ok: false, error: 'Program rules must be a list.' };
  }

  const rules: BlockRule[] = [];
  for (let i = 0; i < decoded.rules.length; i++) {
    const rawRule = decoded.rules[i];
    if (!isRecord(rawRule) || typeof rawRule.id !== 'string' || !rawRule.id) {
      return { ok: false, error: `Rule ${i + 1} is malformed.` };
    }
    const hat = parseHat(rawRule.hat);
    if (!hat) {
      return { ok: false, error: `Rule ${i + 1} has an invalid Event Hat.` };
    }
    if (!Array.isArray(rawRule.body)) {
      return { ok: false, error: `Rule ${i + 1} body must be a list of blocks.` };
    }
    const body: BlockNode[] = [];
    for (let j = 0; j < rawRule.body.length; j++) {
      const node = parseNode(rawRule.body[j], 0);
      if (!node) {
        return { ok: false, error: `Rule ${i + 1}, block ${j + 1} is invalid.` };
      }
      body.push(node);
    }
    rules.push({ id: rawRule.id, hat, body });
  }

  return {
    ok: true,
    program: {
      version: 1,
      id: decoded.id.trim(),
      name: decoded.name.trim(),
      icon: typeof decoded.icon === 'string' ? decoded.icon : undefined,
      rules,
    },
  };
}
