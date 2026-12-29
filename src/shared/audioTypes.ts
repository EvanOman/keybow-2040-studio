export type SoundCue =
  | 'tap'
  | 'boing'
  | 'frog'
  | 'bonk'
  | 'zap'
  | 'laser'
  | 'duck'
  | 'bell'
  | 'drum-kick'
  | 'drum-snare'
  | 'drum-hat'
  | 'drum-tom'
  | 'giggle'
  | 'rocket'
  | 'sparkle'
  | 'cheer'
  | 'countdown'
  | 'hot'
  | 'warm'
  | 'cold'
  | 'win'
  | 'pop';

export interface SoundEngineAPI {
  isMuted(): boolean;
  setMuted(muted: boolean): void;
  unlock(): void;
  play(cue: SoundCue, pitchIndex?: number): void;
  playNote(keyIndex: number, style?: 'marimba' | 'synth' | 'bell' | 'bass'): void;
}
