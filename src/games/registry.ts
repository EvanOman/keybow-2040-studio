import type { MiniGameDefinition } from '../shared/gameTypes';
import { BeatMonsterJamGame } from './BeatMonsterJamGame';
import { BoopTheFrogsGame } from './BoopTheFrogsGame';
import { CritterHideSeekGame } from './CritterHideSeekGame';
import { GlowEchoGame } from './GlowEchoGame';
import { LightningZapGame } from './LightningZapGame';
import { RocketFuelCoopGame } from './RocketFuelCoopGame';

export const ARCADE_GAMES: MiniGameDefinition[] = [
  {
    id: 'lightning-zap',
    title: 'Lightning Zap',
    tagline: 'Hit the flash.',
    players: '1P',
    accentColor: '#ffbf27',
    secondaryColor: '#ffd24c',
    icon: '⚡',
    difficulty: 'easy',
    component: LightningZapGame,
  },
  {
    id: 'boop-the-frogs',
    title: 'Boop the Frogs!',
    tagline: 'Dodge the crabs.',
    players: '1P',
    accentColor: '#b4f143',
    secondaryColor: '#ff5566',
    icon: '🐸',
    difficulty: 'easy',
    component: BoopTheFrogsGame,
  },
  {
    id: 'glow-echo',
    title: 'Glow-Echo',
    tagline: 'Repeat the pattern.',
    players: '1P',
    accentColor: '#46e1ff',
    secondaryColor: '#38e2c4',
    icon: '🎵',
    difficulty: 'medium',
    component: GlowEchoGame,
  },
  {
    id: 'rocket-fuel-coop',
    title: 'Rocket Fuel Co-op',
    tagline: 'Hold both hearts.',
    players: '1-2P Co-op',
    accentColor: '#ff7244',
    secondaryColor: '#4169e1',
    icon: '🚀',
    difficulty: 'easy',
    component: RocketFuelCoopGame,
  },
  {
    id: 'critter-hide-seek',
    title: 'Critter Hide & Seek',
    tagline: 'Track the heat.',
    players: '1P',
    accentColor: '#6ce5b2',
    secondaryColor: '#3a80ff',
    icon: '🐾',
    difficulty: 'easy',
    component: CritterHideSeekGame,
  },
  {
    id: 'beat-monster-jam',
    title: 'Beat Monster Jam',
    tagline: 'Record a loop.',
    players: 'Free Play',
    accentColor: '#79a7ff',
    secondaryColor: '#ff6249',
    icon: '🥁',
    difficulty: 'creative',
    component: BeatMonsterJamGame,
  },
];
