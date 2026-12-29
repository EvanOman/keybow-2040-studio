import type { MascotMood, RGB } from '../shared/types';
import './BeepMascot.css';

export interface BeepMascotProps {
  mood: MascotMood;
  accentRgb?: RGB;
  badgeIcon?: string;
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  onClick?: () => void;
  note?: number;
}

function Meadow() {
  return (
    <svg
      className="meadow"
      viewBox="0 0 540 400"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <g fill="none" strokeWidth="15">
        {['#ff7150', '#ffce38', '#fff7cf', '#39bd95'].map((c, i) => (
          <circle key={c} cx="110" cy="250" r={188 - 15 * i} stroke={c} />
        ))}
      </g>
      <g fill="#fffdf1">
        <path d="M-5 92q3-28 40-25c-2-52 79-58 85-4q36-5 40 29Z" />
        <path d="M347 137q0-23 33-24c-7-45 63-56 66-9q31-6 36 33Z" />
        <path d="M-9 188q0-22 34-20c8-47 61-32 63 1q27-2 32 19Z" />
      </g>
      <g
        transform="translate(448 54)"
        fill="#ffcd28"
        stroke="#ffb11b"
        strokeWidth="6"
        strokeLinecap="round"
      >
        {Array.from({ length: 10 }, (_, i) => (
          <path key={i} transform={`rotate(${36 * i})`} d="M0 -36v-8" />
        ))}
        <circle r="28" stroke="none" />
      </g>
      <path fill="#44b58c" d="M0 314Q400 166 540 204V400H0Z" />
      <path fill="#aadb62" d="M0 219Q170 214 540 352V400H0Z" />
      <path fill="#77cf82" d="M0 380Q370 248 540 262V400H0Z" />
      {[
        [70, 262, 1],
        [467, 249, 0.81],
        [512, 257, 0.62],
      ].map(([x, y, s]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
          <ellipse cy="-52" rx="27" ry="48" fill="#158767" />
          <path
            d="M0 0V-58m0 30-12-13m12 1 12-13"
            stroke="#195043"
            strokeWidth="6"
            strokeLinecap="round"
          />
        </g>
      ))}
      {[
        [18, 322, 0.7],
        [95, 355, 1],
        [128, 336, 0.56],
        [414, 322, 0.85],
        [451, 345, 1.1],
        [503, 313, 0.68],
        [341, 381, 0.5],
        [33, 385, 0.8],
      ].map(([x, y, s], i) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
          <path
            d="M0 0v24q-17 0-18-14Q-9 9 0 19q6-11 16-10-1 13-16 15"
            fill="#158767"
            stroke="#158767"
            strokeWidth="3"
          />
          {[0, 72, 144, 216, 288].map((a) => (
            <circle
              key={a}
              transform={`rotate(${a})`}
              cy="-10"
              r="8"
              fill={i % 3 === 1 ? '#ff6951' : '#fffdf1'}
            />
          ))}
          <circle r="7" fill="#ffcf34" />
        </g>
      ))}
    </svg>
  );
}

function Notes({ color }: { color: string }) {
  return (
    <svg
      className="beep-notes"
      viewBox="0 0 400 300"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinejoin="round"
      fill={color}
      aria-hidden="true"
    >
      {[
        [68, 126, -18],
        [313, 74, 12],
        [344, 206, 25],
      ].map(([x, y, r]) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${r})`}>
          <path d="M0 0v-37l25 6v14L0-24" />
          <ellipse cx="-10" rx="11" ry="9" />
        </g>
      ))}
      <path
        fill="#fff"
        d="M50 178q3 16 17 19-14 2-17 19-3-17-17-19 14-3 17-19M274 24q2 14 14 16-12 2-14 16-2-14-14-16 12-2 14-16"
      />
    </svg>
  );
}

export function BeepMascot({
  mood,
  accentRgb = [255, 87, 54],
  label,
  badgeIcon,
  size = 'md',
  onClick,
  note = 0,
}: BeepMascotProps) {
  const big = size === 'lg';
  const jumping = ['cheering', 'excited', 'dancing'].includes(mood);
  const accent = `rgb(${accentRgb.join(',')})`;
  return (
    <button
      type="button"
      className={`beep-root beep-${size}`}
      data-mood={mood}
      aria-label={`Beep the Glow-Bot, feeling ${mood}${label ? `: ${label}` : ''}`}
      onClick={onClick}
    >
      {big && (
        <>
          <Meadow />
          <span className="beep-shadow" />
          {jumping && <Notes key={note} color={accent} />}
        </>
      )}
      <svg
        key={note}
        className="beep-bot"
        viewBox="0 0 270 272"
        fill="#ffbe26"
        stroke="currentColor"
        strokeWidth="5.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <g className="beep-body">
          <path d="M114 212v22m42-22v22" strokeWidth="18" />
          <path fill="#fc5937" d="M125 250H76q0-25 28-25 24 0 21 25Zm20 0h49q0-25-28-25-24 0-21 25Z" />
          <g fill="none" strokeWidth="17">
            <path d="M98 174Q70 177 59 202" />
            <path d="M175 174q42 27 58-13" />
          </g>
          <g fill="#ff603f">
            <path d="M42 190q7-10 20-2l12 10q11 13-5 17l-2 8q-5 11-20 0-14-10-5-33Z" />
          </g>
          <rect x="87" y="142" width="96" height="78" rx="25" />
          <rect x="103" y="175" width="64" height="28" rx="10" fill="#fffdf1" strokeWidth="4" />
          {[accent, '#ffbc22', '#2ec69a'].map((c, i) => (
            <circle key={i} cx={118 + i * 17} cy="189" r="6" fill={c} stroke="none" />
          ))}
          <g className="beep-head">
            <path d="M135 60V28" strokeWidth="9" />
            <circle cx="135" cy="24" r="14" fill={accent} />
            <circle cx="131" cy="20" r="4" fill="white" stroke="none" />
            <rect x="26" y="81" width="218" height="53" rx="18" fill="#ff5b37" />
            <rect x="41" y="46" width="188" height="117" rx="47" />
            <path d="M63 75q9-17 32-17h13" fill="none" stroke="#fff7c0" strokeWidth="7" />
            <rect x="57" y="68" width="156" height="81" rx="35" fill="#fffdf1" strokeWidth="4" />
            <g fill="#ff856e" stroke="none">
              <ellipse cx="81" cy="123" rx="11" ry="7" />
              <ellipse cx="189" cy="123" rx="11" ry="7" />
            </g>
            <g className="beep-eyes">
              {[99, 171].map((x) => (
                <g key={x} transform={`translate(${x} 103)`}>
                  {jumping || mood === 'sleepy' ? (
                    <path
                      d={jumping ? 'M-10 3Q0-15 10 3' : 'M-10 0Q0 10 10 0'}
                      fill="none"
                      strokeWidth="7"
                    />
                  ) : (
                    <>
                      <ellipse rx="9" ry="14" fill="currentColor" stroke="none" />
                      <circle cx="-2" cy="-6" r="3" fill="white" stroke="none" />
                    </>
                  )}
                </g>
              ))}
            </g>
            {mood === 'oops' || mood === 'thinking' ? (
              <circle cx="135" cy="122" r="6" fill="currentColor" />
            ) : jumping ? (
              <path d="M115 113h40q-2 24-20 24t-20-24Z" fill="#ff715a" />
            ) : (
              <path d="M122 116q13 17 26 0" fill="none" />
            )}
          </g>
          <g fill="#ff603f">
            {' '}
            <g className="beep-hand">
              <path d="M218 166q-15-8-12-26 2-11 13-3l4-17q3-10 12-5 5 1 4 14 14-17 20-4 4 7-9 29-11 20-32 12Z" />
            </g>
          </g>
        </g>
      </svg>
      {!big && (label || badgeIcon) && <span className="beep-message">{label || badgeIcon}</span>}
    </button>
  );
}
