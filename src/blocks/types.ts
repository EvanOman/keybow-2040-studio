import type { SoundCue } from '../shared/audioTypes';
import type { MascotMood, RGB } from '../shared/types';

export type TickIntervalMs = 250 | 500 | 1000;
export type WaitDurationMs = 200 | 500 | 1000;
export type ScoreDelta = 1 | -1 | 0;

export type HatBlock =
  | { id: string; kind: 'when_key'; keyIndex: number }
  | { id: string; kind: 'when_any_key' }
  | { id: string; kind: 'when_start' }
  | { id: string; kind: 'every_tick'; intervalMs: TickIntervalMs };

export type BlockNode =
  | { id: string; kind: 'light_key'; target: number | 'trigger'; color: RGB }
  | { id: string; kind: 'light_all'; color: RGB }
  | { id: string; kind: 'rainbow_wave'; durationMs: number }
  | { id: string; kind: 'sparkle_burst'; count: number }
  | { id: string; kind: 'clear_all' }
  | { id: string; kind: 'play_sound'; cue: SoundCue }
  | { id: string; kind: 'mascot_react'; mood: MascotMood }
  | { id: string; kind: 'confetti' }
  | { id: string; kind: 'wait'; ms: WaitDurationMs }
  | { id: string; kind: 'repeat'; times: number; children: BlockNode[] }
  | { id: string; kind: 'if_key_pressed'; keyIndex: number; children: BlockNode[] }
  | { id: string; kind: 'random_key_light'; color: RGB | 'random' }
  | { id: string; kind: 'change_score'; delta: ScoreDelta };

export interface BlockRule {
  id: string;
  hat: HatBlock;
  body: BlockNode[];
}

export interface BlockProgram {
  version: 1;
  id: string;
  name: string;
  icon?: string;
  rules: BlockRule[];
}

export const BLOCK_COLORS: readonly { name: string; rgb: RGB }[] = [
  { name: 'Aqua', rgb: [56, 226, 196] },
  { name: 'Pink', rgb: [255, 92, 168] },
  { name: 'Red', rgb: [255, 62, 76] },
  { name: 'Orange', rgb: [255, 146, 36] },
  { name: 'Yellow', rgb: [255, 214, 52] },
  { name: 'Green', rgb: [73, 230, 124] },
  { name: 'Blue', rgb: [66, 148, 255] },
  { name: 'Purple', rgb: [164, 96, 255] },
  { name: 'White', rgb: [255, 250, 245] },
] as const;

export const BLOCK_SOUND_OPTIONS: readonly { cue: SoundCue; icon: string; label: string }[] = [
  { cue: 'boing', icon: '🌀', label: 'Boing' },
  { cue: 'pop', icon: '🫧', label: 'Pop' },
  { cue: 'sparkle', icon: '✨', label: 'Sparkle' },
  { cue: 'frog', icon: '🐸', label: 'Frog' },
  { cue: 'duck', icon: '🦆', label: 'Duck' },
  { cue: 'laser', icon: '⚡', label: 'Laser' },
  { cue: 'zap', icon: '🚨', label: 'Zap' },
  { cue: 'bell', icon: '🔔', label: 'Bell' },
  { cue: 'drum-kick', icon: '🥁', label: 'Drum' },
  { cue: 'rocket', icon: '🚀', label: 'Rocket' },
  { cue: 'giggle', icon: '🤭', label: 'Giggle' },
  { cue: 'cheer', icon: '🎉', label: 'Cheer' },
  { cue: 'bonk', icon: '🔨', label: 'Bonk' },
  { cue: 'win', icon: '🏆', label: 'Win' },
] as const;

export const VALID_SOUND_CUES: ReadonlySet<string> = new Set<SoundCue>([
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
]);

export const BLOCK_MOOD_OPTIONS: readonly { mood: MascotMood; icon: string; label: string }[] = [
  { mood: 'happy', icon: '😊', label: 'Happy' },
  { mood: 'excited', icon: '🤩', label: 'Excited' },
  { mood: 'cheering', icon: '🥳', label: 'Cheer' },
  { mood: 'dancing', icon: '💃', label: 'Dance' },
  { mood: 'oops', icon: '🤪', label: 'Goofy' },
  { mood: 'thinking', icon: '🤔', label: 'Think' },
  { mood: 'sleepy', icon: '😴', label: 'Sleepy' },
] as const;

export const VALID_MASCOT_MOODS: ReadonlySet<string> = new Set<MascotMood>([
  'happy',
  'excited',
  'cheering',
  'oops',
  'thinking',
  'dancing',
  'sleepy',
]);

let idCounter = 1;
export function makeBlockId(prefix = 'blk'): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
}
