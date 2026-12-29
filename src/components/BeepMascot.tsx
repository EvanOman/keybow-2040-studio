import React, { useEffect, useId, useState } from 'react';
import { clampByte, type MascotMood, type RGB } from '../shared/types';

export interface BeepMascotProps {
  mood: MascotMood;
  accentRgb?: RGB;
  badgeIcon?: string;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
}

const STYLE_ID = 'beep-mascot-component-styles';

const BEEP_MASCOT_CSS = `
@keyframes beep-float {
  0%, 100% { transform: translateY(0px); }
  50% { transform: translateY(-4px); }
}

@keyframes beep-excited-hop {
  0%, 100% { transform: translateY(0px) scale(1, 1); }
  35% { transform: translateY(-9px) scale(0.96, 1.05); }
  65% { transform: translateY(0px) scale(1.06, 0.94); }
}

@keyframes beep-dance-groove {
  0%, 100% { transform: translateY(0px) rotate(-4deg); }
  25% { transform: translateY(-6px) rotate(0deg); }
  50% { transform: translateY(0px) rotate(4deg); }
  75% { transform: translateY(-6px) rotate(0deg); }
}

@keyframes beep-giggle-boing {
  0% { transform: scale(1, 1); }
  22% { transform: scale(1.16, 0.84) translateY(5px); }
  48% { transform: scale(0.92, 1.12) translateY(-10px); }
  72% { transform: scale(1.05, 0.96) translateY(0px); }
  100% { transform: scale(1, 1); }
}

@keyframes beep-blink {
  0%, 92%, 100% { transform: scaleY(1); }
  96% { transform: scaleY(0.12); }
}

@keyframes beep-dizzy-spin {
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
}

@keyframes beep-zzz-rise {
  0% { transform: translate(0px, 2px) scale(0.75); opacity: 0; }
  30% { opacity: 0.95; }
  100% { transform: translate(10px, -16px) scale(1.15); opacity: 0; }
}

@keyframes beep-sparkle-pop {
  0% { transform: scale(0.4) rotate(0deg); opacity: 0; }
  45% { transform: scale(1.15) rotate(20deg); opacity: 1; }
  100% { transform: scale(0.5) rotate(45deg); opacity: 0; }
}

.beep-root {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: transparent;
  border: none;
  padding: 4px;
  cursor: pointer;
  color: var(--text-main, #f8f7ff);
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.beep-root:focus-visible .beep-svg-wrap {
  box-shadow: 0 0 0 3px #38e2c4;
  border-radius: 22px;
}

.beep-svg-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.beep-body-idle {
  animation: beep-float 3s ease-in-out infinite;
}

.beep-body-excited,
.beep-body-cheering {
  animation: beep-excited-hop 0.72s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.beep-body-dancing {
  animation: beep-dance-groove 0.85s ease-in-out infinite;
}

.beep-body-giggle {
  animation: beep-giggle-boing 0.52s cubic-bezier(0.22, 1, 0.36, 1) 1 !important;
}

.beep-eye-blink {
  transform-box: fill-box;
  transform-origin: center;
  animation: beep-blink 4.2s ease-in-out infinite;
}

.beep-spiral {
  transform-box: fill-box;
  transform-origin: center;
  animation: beep-dizzy-spin 1.8s linear infinite;
}

.beep-zzz-1 {
  animation: beep-zzz-rise 2.2s ease-out infinite;
}

.beep-zzz-2 {
  animation: beep-zzz-rise 2.2s ease-out 0.9s infinite;
}

.beep-badge {
  position: absolute;
  top: -6px;
  right: -10px;
  min-width: 30px;
  height: 30px;
  padding: 0 7px;
  border-radius: 999px;
  background: linear-gradient(145deg, #2d275c 0%, #1d193d 100%);
  border: 2px solid rgba(255, 255, 255, 0.25);
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  line-height: 1;
  pointer-events: none;
  z-index: 3;
}

.beep-label {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.01em;
  line-height: 1.25;
  padding: 5px 12px;
  border-radius: 14px;
  background: rgba(38, 33, 76, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #f8f7ff;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.3);
  max-width: 248px;
  text-align: center;
  white-space: normal;
  word-wrap: break-word;
}

.beep-giggle-pop {
  position: absolute;
  top: -12px;
  left: 50%;
  transform: translateX(-50%);
  font-size: 18px;
  pointer-events: none;
  animation: beep-sparkle-pop 0.55s ease-out forwards;
  z-index: 4;
}
`;

function ensureStylesInjected(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = BEEP_MASCOT_CSS;
  document.head.appendChild(style);
}

const DIMENSIONS: Record<'sm' | 'md' | 'lg', number> = {
  sm: 68,
  md: 96,
  lg: 132,
};

export function BeepMascot({
  mood,
  accentRgb = [56, 226, 196] as const,
  badgeIcon,
  label,
  size = 'md',
  onClick,
}: BeepMascotProps) {
  ensureStylesInjected();

  const uid = useId().replace(/:/g, '');
  const antennaGradId = `beep-ant-${uid}`;
  const shellGradId = `beep-shell-${uid}`;
  const visorGradId = `beep-visor-${uid}`;

  const [giggling, setGiggling] = useState(false);

  useEffect(() => {
    if (!giggling) return;
    const t = window.setTimeout(() => setGiggling(false), 540);
    return () => window.clearTimeout(t);
  }, [giggling]);

  const r = clampByte(accentRgb[0]);
  const g = clampByte(accentRgb[1]);
  const b = clampByte(accentRgb[2]);
  const accentCss = `rgb(${r}, ${g}, ${b})`;
  const accentGlow = `rgba(${r}, ${g}, ${b}, 0.65)`;
  const px = DIMENSIONS[size];

  const handleTap = () => {
    setGiggling(true);
    onClick?.();
  };

  const bodyAnimClass = giggling
    ? 'beep-body-giggle'
    : mood === 'excited'
      ? 'beep-body-excited'
      : mood === 'cheering'
        ? 'beep-body-cheering'
        : mood === 'dancing'
          ? 'beep-body-dancing'
          : 'beep-body-idle';

  const eyeColor = mood === 'oops' ? '#ffd24c' : mood === 'cheering' ? '#49e67c' : accentCss;
  const showRosyCheeks =
    mood === 'happy' || mood === 'excited' || mood === 'cheering' || mood === 'dancing' || giggling;

  const armsRaised = mood === 'cheering' || mood === 'excited' || giggling;
  const tiltDeg = mood === 'oops' ? -6 : mood === 'thinking' ? 5 : 0;

  return (
    <button
      type="button"
      className="beep-root"
      onClick={handleTap}
      aria-label={`Beep the Glow-Bot, feeling ${mood}${label ? `: ${label}` : ''}`}
      title="Boop Beep!"
    >
      <div className="beep-svg-wrap" style={{ width: px, height: px }}>
        {giggling && (
          <span className="beep-giggle-pop" aria-hidden="true">
            ✨
          </span>
        )}

        {badgeIcon && (
          <span className="beep-badge" aria-hidden="true">
            {badgeIcon}
          </span>
        )}

        <svg
          width={px}
          height={px}
          viewBox="0 0 120 120"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={bodyAnimClass}
          style={{ overflow: 'visible' }}
        >
          <defs>
            <radialGradient id={antennaGradId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
              <stop offset="45%" stopColor={accentCss} stopOpacity="0.95" />
              <stop offset="100%" stopColor={accentCss} stopOpacity="0" />
            </radialGradient>
            <linearGradient id={shellGradId} x1="20" y1="24" x2="100" y2="108" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#f3f4ff" />
              <stop offset="55%" stopColor="#cfd5f5" />
              <stop offset="100%" stopColor="#949cd0" />
            </linearGradient>
            <linearGradient id={visorGradId} x1="28" y1="42" x2="92" y2="82" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#1b1838" />
              <stop offset="100%" stopColor="#0c0a1c" />
            </linearGradient>
          </defs>

          {/* Soft floor shadow */}
          <ellipse cx="60" cy="112" rx="30" ry="6" fill="rgba(6, 4, 18, 0.42)" />

          <g transform={`rotate(${tiltDeg} 60 66)`}>
            {/* Glowing Antenna */}
            <circle cx="60" cy="16" r="15" fill={`url(#${antennaGradId})`} opacity="0.72" />
            <path
              d="M60 32 C60 26, 60 23, 60 19"
              stroke="#9da6da"
              strokeWidth="4.5"
              strokeLinecap="round"
            />
            <circle
              cx="60"
              cy="15"
              r="7.5"
              fill={accentCss}
              stroke="#ffffff"
              strokeWidth="2"
              style={{ filter: `drop-shadow(0 0 6px ${accentGlow})` }}
            />
            <circle cx="57.5" cy="12.5" r="2.2" fill="#ffffff" opacity="0.88" />

            {/* Cute side headphone pods / arms */}
            <g transform={armsRaised ? 'rotate(-36 22 68)' : mood === 'dancing' ? 'rotate(-18 22 68)' : ''}>
              <rect x="11" y="57" width="12" height="24" rx="6" fill="#6b5ce7" stroke="#312966" strokeWidth="2.5" />
              <rect x="13" y="62" width="4" height="12" rx="2" fill={accentCss} opacity="0.8" />
            </g>
            <g transform={armsRaised ? 'rotate(36 98 68)' : mood === 'dancing' ? 'rotate(18 98 68)' : ''}>
              <rect x="97" y="57" width="12" height="24" rx="6" fill="#6b5ce7" stroke="#312966" strokeWidth="2.5" />
              <rect x="103" y="62" width="4" height="12" rx="2" fill={accentCss} opacity="0.8" />
            </g>

            {/* Stubby Toy Feet */}
            <rect x="37" y="96" width="16" height="11" rx="5.5" fill="#5246b5" stroke="#2c2463" strokeWidth="2.5" />
            <rect x="67" y="96" width="16" height="11" rx="5.5" fill="#5246b5" stroke="#2c2463" strokeWidth="2.5" />

            {/* Rounded Robot Chassis */}
            <rect
              x="22"
              y="32"
              width="76"
              height="68"
              rx="28"
              fill={`url(#${shellGradId})`}
              stroke="#3b3478"
              strokeWidth="3"
            />
            {/* Top highlight rim */}
            <path
              d="M36 37 H84"
              stroke="#ffffff"
              strokeWidth="3.5"
              strokeLinecap="round"
              opacity="0.7"
            />

            {/* Belly Power Button */}
            <circle cx="60" cy="90" r="4" fill={accentCss} opacity="0.9" />
            <circle cx="48" cy="90" r="2.2" fill="#8b92c7" />
            <circle cx="72" cy="90" r="2.2" fill="#8b92c7" />

            {/* Curved Dark Glass Visor */}
            <rect
              x="30"
              y="43"
              width="60"
              height="39"
              rx="16"
              fill={`url(#${visorGradId})`}
              stroke="#4f46a3"
              strokeWidth="2.5"
            />
            {/* Visor glass glare */}
            <path
              d="M37 49 Q47 45 58 47"
              stroke="#ffffff"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.22"
            />

            {/* Rosy Cheeks */}
            {showRosyCheeks && (
              <>
                <ellipse cx="38" cy="70" rx="4.5" ry="2.8" fill="#ff5ca8" opacity="0.55" />
                <ellipse cx="82" cy="70" rx="4.5" ry="2.8" fill="#ff5ca8" opacity="0.55" />
              </>
            )}

            {/* Expressive Eyes by Mood */}
            {mood === 'happy' && !giggling && (
              <g className="beep-eye-blink">
                <rect x="42" y="54" width="10" height="13" rx="5" fill={eyeColor} />
                <circle cx="45" cy="57.5" r="2.2" fill="#ffffff" />
                <rect x="68" y="54" width="10" height="13" rx="5" fill={eyeColor} />
                <circle cx="71" cy="57.5" r="2.2" fill="#ffffff" />
              </g>
            )}

            {(mood === 'excited' || giggling) && (
              <g>
                {/* Sparkling Star Eyes */}
                <path
                  d="M47 51 L49.5 57.5 L56 60 L49.5 62.5 L47 69 L44.5 62.5 L38 60 L44.5 57.5 Z"
                  fill="#ffd24c"
                />
                <path
                  d="M73 51 L75.5 57.5 L82 60 L75.5 62.5 L73 69 L70.5 62.5 L64 60 L70.5 57.5 Z"
                  fill="#ffd24c"
                />
              </g>
            )}

            {mood === 'cheering' && !giggling && (
              <g>
                <path
                  d="M40 62 Q47 52 54 62"
                  stroke={eyeColor}
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  fill="none"
                />
                <path
                  d="M66 62 Q73 52 80 62"
                  stroke={eyeColor}
                  strokeWidth="4.2"
                  strokeLinecap="round"
                  fill="none"
                />
              </g>
            )}

            {mood === 'oops' && !giggling && (
              <g>
                <g className="beep-spiral">
                  <path
                    d="M47 60 m-6 0 a6 6 0 1 0 12 0 a4 4 0 1 0 -8 0 a2 2 0 1 0 4 0"
                    stroke="#ffd24c"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    fill="none"
                  />
                </g>
                <g className="beep-spiral">
                  <path
                    d="M73 60 m-6 0 a6 6 0 1 0 12 0 a4 4 0 1 0 -8 0 a2 2 0 1 0 4 0"
                    stroke="#ff5ca8"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    fill="none"
                  />
                </g>
              </g>
            )}

            {mood === 'thinking' && !giggling && (
              <g>
                <circle cx="49" cy="57" r="5.5" fill={eyeColor} />
                <circle cx="51" cy="55.5" r="2" fill="#ffffff" />
                <circle cx="75" cy="57" r="5.5" fill={eyeColor} />
                <circle cx="77" cy="55.5" r="2" fill="#ffffff" />
                {/* Thoughtful raised brow */}
                <path d="M67 49 Q74 46 80 50" stroke={eyeColor} strokeWidth="2.5" strokeLinecap="round" />
              </g>
            )}

            {mood === 'dancing' && !giggling && (
              <g>
                <path
                  d="M40 61 Q47 53 54 61"
                  stroke="#ff5ca8"
                  strokeWidth="4"
                  strokeLinecap="round"
                  fill="none"
                />
                <rect x="68" y="54" width="10" height="12" rx="5" fill={eyeColor} />
                <circle cx="71" cy="57.5" r="2.2" fill="#ffffff" />
              </g>
            )}

            {mood === 'sleepy' && !giggling && (
              <g>
                <path d="M41 61 Q47 65 53 61" stroke="#9d7bff" strokeWidth="3.5" strokeLinecap="round" />
                <path d="M67 61 Q73 65 79 61" stroke="#9d7bff" strokeWidth="3.5" strokeLinecap="round" />
              </g>
            )}

            {/* Expressive Mouth */}
            {(mood === 'happy' || mood === 'dancing') && !giggling && (
              <path
                d="M53 71 Q60 77 67 71"
                stroke="#ffffff"
                strokeWidth="3"
                strokeLinecap="round"
                fill="none"
              />
            )}
            {(mood === 'excited' || mood === 'cheering' || giggling) && (
              <path
                d="M51 69 Q60 80 69 69 Z"
                fill="#ff5ca8"
                stroke="#ffffff"
                strokeWidth="2"
                strokeLinejoin="round"
              />
            )}
            {mood === 'oops' && !giggling && (
              <path
                d="M52 73 Q56 69 60 73 Q64 77 68 73"
                stroke="#ffd24c"
                strokeWidth="2.8"
                strokeLinecap="round"
                fill="none"
              />
            )}
            {mood === 'thinking' && !giggling && (
              <path
                d="M56 73 H65"
                stroke="#b8b3de"
                strokeWidth="3"
                strokeLinecap="round"
              />
            )}
            {mood === 'sleepy' && !giggling && (
              <circle cx="60" cy="73" r="3.2" fill="#9d7bff" opacity="0.85" />
            )}

            {/* Ambient mood extras */}
            {mood === 'cheering' && (
              <>
                <path d="M18 30 L20 35 L25 37 L20 39 L18 44 L16 39 L11 37 L16 35 Z" fill="#ffd24c" />
                <path d="M102 26 L104 31 L109 33 L104 35 L102 40 L100 35 L95 33 L100 31 Z" fill="#38e2c4" />
              </>
            )}

            {mood === 'dancing' && (
              <g fill="#ffd24c">
                <text x="10" y="34" fontSize="15" fontWeight="bold">♪</text>
                <text x="98" y="30" fontSize="15" fontWeight="bold" fill="#ff5ca8">♫</text>
              </g>
            )}

            {mood === 'sleepy' && (
              <g fill="#b8b3de" fontWeight="800">
                <text x="88" y="34" fontSize="12" className="beep-zzz-1">z</text>
                <text x="96" y="25" fontSize="15" className="beep-zzz-2">Z</text>
              </g>
            )}
          </g>
        </svg>
      </div>

      {label && <span className="beep-label">{label}</span>}
    </button>
  );
}
