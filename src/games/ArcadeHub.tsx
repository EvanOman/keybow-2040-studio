import { useEffect } from 'react';
import { ArrowLeft, Play, Sparkles, Users } from 'lucide-react';
import type { GameRuntimeAPI, MiniGameDefinition } from '../shared/gameTypes';
import { hslToRgb, makeBlankFrame } from '../shared/types';
import { ARCADE_GAMES } from './registry';
import './arcade.css';

export interface ArcadeHubProps {
  runtime: GameRuntimeAPI;
  activeGameId: string | null;
  onSelectGame: (id: string | null) => void;
}

export function ArcadeHub({ runtime, activeGameId, onSelectGame }: ArcadeHubProps) {
  const activeGame: MiniGameDefinition | null =
    activeGameId ? (ARCADE_GAMES.find((g) => g.id === activeGameId) ?? null) : null;

  // Gentle twinkling rainbow preview on Keybow while browsing the Arcade Hub
  useEffect(() => {
    if (activeGame) return;
    runtime.setMascot('happy', 'Pick a game to play! 🎮');

    let step = 0;
    const renderWave = () => {
      const frame = makeBlankFrame();
      for (let i = 0; i < 16; i++) {
        frame[i] = hslToRgb((i * 22 + step * 10) % 360, 0.9, 0.42);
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

          <div
            className="arcade-pill"
            style={{
              fontSize: 19,
              borderColor: `${activeGame.accentColor}88`,
              color: activeGame.accentColor,
            }}
          >
            <span style={{ fontSize: 22 }}>{activeGame.icon}</span>
            <span>{activeGame.title}</span>
          </div>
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
            {/* Soft corner glow */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: -28,
                right: -28,
                width: 112,
                height: 112,
                borderRadius: '50%',
                background: `radial-gradient(circle, ${game.accentColor}44, transparent 70%)`,
                pointerEvents: 'none',
              }}
            />

            <div
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 20,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 34,
                  background: `linear-gradient(135deg, ${game.accentColor}38, ${game.secondaryColor}28)`,
                  border: `2px solid ${game.accentColor}88`,
                }}
              >
                {game.icon}
              </span>

              <span
                className="arcade-pill"
                style={{
                  fontSize: 12,
                  padding: '5px 10px',
                  color: game.accentColor,
                  borderColor: `${game.accentColor}55`,
                }}
              >
                {game.players === '1-2P Co-op' ? (
                  <Users size={13} />
                ) : (
                  <Sparkles size={13} />
                )}
                <span>{game.players}</span>
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 21, fontWeight: 900, lineHeight: 1.15 }}>{game.title}</span>
              <span style={{ fontSize: 14, color: 'var(--text-muted, #b8b3de)', lineHeight: 1.35 }}>
                {game.tagline}
              </span>
            </div>

            <div
              style={{
                marginTop: 'auto',
                paddingTop: 6,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                color: game.accentColor,
                fontWeight: 900,
                fontSize: 15,
              }}
            >
              <Play size={16} fill="currentColor" />
              <span>Play</span>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}
