import { memo } from 'react';
import { AudioLines, RefreshCw } from 'lucide-react';
import { PENTATONIC_FREQS } from '../audio';
import type { MascotMood, RGB } from '../shared/types';
import './BeepMascot.css';

export interface BeepMascotProps {
  mood: MascotMood;
  accentRgb?: RGB;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
  note?: { keyIndex: number; serial: number };
  voice?: string;
}

// The side traces vary with the key and retrigger on every pad strike.
// These are illustrations, independent of the sound engine's mute state.
const Trace = memo(function Trace({ pitch }: { pitch: number }) {
  const bars = Array.from({ length: 29 }, (_, n) => {
    const envelope = Math.sin((n * Math.PI) / 28);
    const height = 4 + 94 * envelope * Math.abs(Math.sin(n * (0.33 + pitch * 0.022)));
    return <rect key={n} x={n * 6} width="3.8" y={60 - height / 2} height={height} rx="1" />;
  });
  return (
    <svg aria-hidden="true" className="scope-trace" viewBox="0 0 620 120" fill="currentColor">
      <g>{bars}</g>
      <g transform="translate(620 0) scale(-1 1)">{bars}</g>
    </svg>
  );
});

function Visor({ mood }: { mood: MascotMood }) {
  const cheering = mood === 'cheering' || mood === 'excited';
  return (
    <g stroke="none" fill="currentColor">
      <g className="pixel-eyes">
        {[0, 1].map((i) => (
          <g key={i} transform={`translate(${i ? 207 : 113} 106) scale(${i ? -1 : 1} 1)`}>
            {cheering ? (
              <path d="M-16 6h7V-6h6v-6h7v6h7V6h7v9H4V3H-3v12h-13Z" />
            ) : mood === 'dancing' ? (
              <path d="M-18-10H15V9H8v7H-8V9h-7Z" />
            ) : mood === 'oops' ? (
              <path d="M-14-14h9v8H5v-8h9v10H7v9h7v9H4V7h-9v7h-9V4h7v-9h-7Z" />
            ) : mood === 'sleepy' || (mood === 'thinking' && i) ? (
              <rect x="-12" y="3" width="24" height="7" />
            ) : (
              <path d="M-6-16H6v4h4v25H6v4H-6v-4h-4v-25h4Z" />
            )}
          </g>
        ))}
      </g>
      {mood === 'oops' ? (
        <rect x="151" y="118" width="18" height="13" />
      ) : mood === 'thinking' ? (
        <path d="M145 126h19v-6h10v12h-29Z" />
      ) : (
        <path
          d={cheering ? 'M140 115h40v13h-7v7h-26v-7h-7Z' : 'M140 117h8v6h24v-6h8v9h-7v5h-26v-5h-7Z'}
        />
      )}
    </g>
  );
}

const PocketBot = memo(function PocketBot({ mood }: { mood: MascotMood }) {
  return (
    <svg
      viewBox="0 0 320 272"
      className="beep-bot"
      aria-hidden="true"
      fill="#f7f8ef"
      stroke="#0c151d"
      strokeWidth="5"
      strokeLinejoin="round"
    >
      <g className="bot-float">
        {/* Vented jet pack and twin thrusters */}
        {[0, 1].map((i) => (
          <g key={i} transform={`translate(${i ? 320 : 0} 0) scale(${i ? -1 : 1} 1)`}>
            <path d="M100 177H80l-10 12v31h37" fill="#46555c" />
            <path d="M107 211l-6 22 34 5 5-17" fill="#8499a0" />
            <path d="M106 239l7 16 6-8 5 14 7-20Z" fill="currentColor" stroke="none" className="jet" />
            <g className="bot-arm">
              <path d="M93 185 62 173 55 153" strokeWidth="20" fill="none" />
              <path d="M71 166 52 181l-19-12-4-21 9-9 10 17 9-6-9-16 11-2 15 14Z" fill="#ff6738" />
            </g>
          </g>
        ))}
        <path d="M95 160H225L217 208 196 229H124L103 208Z" fill="#99aab2" />
        <path d="M99 166H221L210 202 192 219H128L110 202Z" />
        <path d="M136 181h48v24h-48Z" fill="#223341" strokeWidth="3" />
        <path d="M146 188v10m9-10v10m9-10v10m9-10v10" stroke="currentColor" strokeWidth="5" />
        <g className="bot-head">
          <path d="M110 59 90 24" stroke="#dae4dc" strokeWidth="8" />
          <circle cx="88" cy="20" r="11" fill="#ff5a2b" stroke="#fdf8e9" strokeWidth="3" />
          <path
            d="M45 131V83Q45 37 100 37H220Q275 37 275 83V131"
            fill="none"
            stroke="#72808a"
            strokeWidth="12"
          />
          <rect x="51" y="48" width="218" height="129" rx="41" fill="#a3b5bf" />
          <rect x="51" y="44" width="218" height="121" rx="39" />
          <path d="M129 46l8 11h46l8-11" fill="#65727d" strokeWidth="3" />
          <rect x="67" y="66" width="186" height="85" rx="25" fill="#11242e" />
          <path d="M76 94q0-18 18-18h35" fill="none" stroke="#38505b" strokeWidth="4" />
          <Visor mood={mood} />
          {[0, 1].map((i) => (
            <g key={i} transform={`translate(${i ? 320 : 0} 0) scale(${i ? -1 : 1} 1)`}>
              <path d="M55 75H35L24 86V123L35 136H55Z" fill="#ff5a2b" />
              <path d="M36 92v27M44 92v27" strokeWidth="3" />
            </g>
          ))}
        </g>
      </g>
    </svg>
  );
});

export function BeepMascot({
  mood,
  accentRgb,
  label,
  size = 'md',
  onClick,
  note,
  voice,
}: BeepMascotProps) {
  const large = size === 'lg';
  // Bass sounds two octaves below the key's reference pitch in soundEngine.
  const hz = note && PENTATONIC_FREQS[note.keyIndex] / (voice === 'bass' ? 4 : 1);
  const striking = mood === 'excited' && note;
  const color =
    mood === 'oops' ? '#ff724d' : striking && accentRgb ? `rgb(${accentRgb.join(',')})` : '#57f6ef';
  return (
    <button
      type="button"
      className={`beep-root beep-${size}`}
      data-mood={mood}
      aria-label={
        large
          ? `Beep · ${voice} · Change instrument`
          : `Beep the Glow-Bot, feeling ${mood}${label ? `: ${label}` : ''}`
      }
      onClick={onClick}
    >
      {large && (
        <span className="scope-header" aria-hidden="true">
          <b>
            <i /> BEEP
          </b>
          <span>4×4 / RGB</span>
        </span>
      )}
      <span className="bot-stage" key={large ? `${voice}-${note?.serial}` : label} style={{ color }}>
        {large && <Trace pitch={note?.keyIndex ?? 4} />}
        <PocketBot mood={mood} />
      </span>
      {large ? (
        <span className="scope-footer" aria-hidden="true">
          <b>
            <RefreshCw size={16} /> {voice}
          </b>
          {hz ? <span>{hz.toFixed(1)} Hz</span> : <AudioLines size={24} />}
        </span>
      ) : (
        label && <span className="beep-message">{label}</span>
      )}
    </button>
  );
}
