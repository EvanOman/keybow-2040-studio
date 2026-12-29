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
    tagline: 'Wait for the flash, then zap it fast!',
    players: '1P',
    accentColor: '#ffda52',
    secondaryColor: '#ffd24c',
    icon: '⚡',
    difficulty: 'easy',
    component: LightningZapGame,
  },
  {
    id: 'boop-the-frogs',
    title: 'Boop the Frogs!',
    tagline: 'Boop green frogs, dodge spicy red crabs!',
    players: '1P',
    accentColor: '#7de9ae',
    secondaryColor: '#ff5566',
    icon: '🐸',
    difficulty: 'easy',
    component: BoopTheFrogsGame,
  },
  {
    id: 'glow-echo',
    title: 'Glow-Echo',
    tagline: 'Watch and copy the musical fireflies!',
    players: '1P',
    accentColor: '#92d7ff',
    secondaryColor: '#38e2c4',
    icon: '🎵',
    difficulty: 'medium',
    component: GlowEchoGame,
  },
  {
    id: 'rocket-fuel-coop',
    title: 'Rocket Fuel Co-op',
    tagline: 'Team up on purple keys to blast off!',
    players: '1-2P Co-op',
    accentColor: '#ff9873',
    secondaryColor: '#4169e1',
    icon: '🚀',
    difficulty: 'easy',
    component: RocketFuelCoopGame,
  },
  {
    id: 'critter-hide-seek',
    title: 'Critter Hide & Seek',
    tagline: 'Sniff out the glowing puppy — hot or cold!',
    players: '1P',
    accentColor: '#ffcb96',
    secondaryColor: '#3a80ff',
    icon: '🐾',
    difficulty: 'easy',
    component: CritterHideSeekGame,
  },
  {
    id: 'beat-monster-jam',
    title: 'Beat Monster Jam',
    tagline: 'Make silly beats & loop your own groove!',
    players: 'Free Play',
    accentColor: '#86e0dc',
    secondaryColor: '#ff6249',
    icon: '🥁',
    difficulty: 'creative',
    component: BeatMonsterJamGame,
  },
];
