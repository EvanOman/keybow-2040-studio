import { useEffect } from 'react';
import { ArrowLeft, Play, Users } from 'lucide-react';
import type { GameRuntimeAPI, MiniGameDefinition } from '../shared/gameTypes';
import { hslToRgb, makeBlankFrame } from '../shared/types';
import { ARCADE_GAMES } from './registry';
import './arcade.css';
import { GamePicture } from './GamePicture';

export interface ArcadeHubProps {
  runtime: GameRuntimeAPI;
  activeGameId: string | null;
  onSelectGame: (id: string | null) => void;
}

export function ArcadeHub({ runtime, activeGameId, onSelectGame }: ArcadeHubProps) {
  const activeGame: MiniGameDefinition | null = activeGameId
    ? (ARCADE_GAMES.find((g) => g.id === activeGameId) ?? null)
    : null;

  // Gentle twinkling rainbow preview on Keybow while browsing the Arcade Hub
  useEffect(() => {
    if (activeGame) return;
    runtime.setMascot('happy', 'Pick a game!');

    let step = 0;
    const renderWave = () => {
      const frame = makeBlankFrame();
      for (let i = 0; i < 16; i++) {
        frame[i] = hslToRgb((i * 22 + step * 10) % 360, 0.87, 0.61);
      }
      runtime.setFrame(frame);
      step = (step + 1) % 36;
    };

    renderWave();
    const id = window.setInterval(renderWave, 220);
    return () => window.clearInterval(id);
  }, [activeGame, runtime]);

  if (activeGame) {
    const ActiveComponent = activeGame.component;
    return (
      <section className="arcade-root" aria-label={activeGame.title}>
        <div className="arcade-header">
          <button
            type="button"
            className="arcade-btn"
            onClick={() => {
              runtime.sound.unlock();
              runtime.sound.play('tap');
              onSelectGame(null);
            }}
          >
            <ArrowLeft size={20} />
            <span>All Games</span>
          </button>

          <h2 className="game-name">
            <GamePicture id={activeGame.id} />
            {activeGame.title}
          </h2>
        </div>

        <ActiveComponent runtime={runtime} onExit={() => onSelectGame(null)} />
      </section>
    );
  }

  return (
    <section className="arcade-root" aria-label="Arcade Game Launcher">
      <div className="arcade-hub-grid">
        {ARCADE_GAMES.map((game) => (
          <button
            key={game.id}
            type="button"
            className="arcade-card"
            style={{ ['--card-accent' as string]: game.accentColor }}
            onClick={() => {
              runtime.sound.unlock();
              runtime.sound.play('pop', 4);
              onSelectGame(game.id);
            }}
          >
            <span className="game-art">
              <GamePicture id={game.id} />
            </span>
            <strong>{game.title}</strong>
            <span className="game-caption">{game.tagline}</span>
            <span className="game-start">
              {game.players === '1-2P Co-op' && <Users size={17} />} {game.players}
              <Play size={20} fill="currentColor" />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
