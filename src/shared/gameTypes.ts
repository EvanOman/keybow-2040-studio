import type { ComponentType } from 'react';
import type { SoundEngineAPI } from './audioTypes';
import type { KeyEvent, LEDFrame, MascotMood, RGB } from './types';

export interface GameRuntimeAPI {
  setFrame: (frame: LEDFrame) => void;
  setKeyColor: (uiIndex: number, rgb: RGB) => void;
  clearKeys: () => void;
  sound: SoundEngineAPI;
  setMascot: (mood: MascotMood, bubble?: string) => void;
  triggerConfetti: (originX?: number, originY?: number) => void;
  subscribeKeys: (handler: (ev: KeyEvent) => void) => () => void;
  getPressedKeys: () => ReadonlySet<number>;
}

export interface MiniGameProps {
  runtime: GameRuntimeAPI;
  onExit: () => void;
}

export interface MiniGameDefinition {
  id: string;
  title: string;
  tagline: string;
  players: '1P' | '1-2P Co-op' | 'Free Play';
  accentColor: string;
  secondaryColor: string;
  /** Pure icon / emoji visual badge for zero-text recognition */
  icon: string;
  difficulty: 'easy' | 'medium' | 'creative';
  component: ComponentType<MiniGameProps>;
}
