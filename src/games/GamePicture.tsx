import type { MonsterRowId } from './gameLogic';
import './stages.css';

const ink = '#182e36';
const cream = '#fffdf1';
const yellow = '#ffcf34';
const tomato = '#ff493e';

function Eyes({ y = 47, spread = 16 }: { y?: number; spread?: number }) {
  return (
    <g stroke="none">
      {[-spread, spread].map((offset) => (
        <g key={offset} transform={`translate(${50 + offset} ${y})`}>
          <ellipse rx="5" ry="7" fill={ink} />
          <circle cx="1.5" cy="-2.5" r="1.7" fill="white" />
        </g>
      ))}
    </g>
  );
}

function Frog({ gold }: { gold: boolean }) {
  return (
    <>
      <path
        d="M14 56C9 25 30 17 45 32Q50 31 55 32C70 17 91 25 86 56C107 98 -7 98 14 56Z"
        fill={gold ? yellow : '#4ddd5c'}
      />
      <ellipse cx="50" cy="69" rx="24" ry="12" fill={gold ? '#fff4aa' : '#c9fb8d'} stroke="none" />
      {[31, 69].map((x) => (
        <g key={x}>
          <circle cx={x} cy="44" r="12.5" fill="white" strokeWidth="2.8" />
          <ellipse cx={x === 31 ? 23 : 77} cy="64" rx="6" ry="3.5" stroke="none" fill="#ff8f73" />
        </g>
      ))}
      <Eyes y={44} spread={19} />
      <path d="M36 63Q50 79 64 63" fill="none" />
      {gold && <path d="M39 32L34 11 44 18 50 5 56 18 66 11 61 32Z" fill="#ffb022" />}
    </>
  );
}

function Crab() {
  return (
    <g fill={tomato}>
      <path
        d="M31 59L16 48M28 68H13L6 76M32 77H24L18 86M69 59L84 48M72 68H87L94 76M68 77H76L82 86"
        fill="none"
        strokeWidth="6"
      />
      <path d="M10 19L15 32 25 22C46 62 0 59 4 33Z M90 19L85 32 75 22C54 62 100 59 96 33Z" />
      <rect x="19" y="45" width="62" height="38" rx="19" />
      <circle cx="37" cy="40" r="11" fill="white" />
      <circle cx="63" cy="40" r="11" fill="white" />
      <Eyes y={41} spread={13} />
      <path d="M39 69Q50 58 61 69M29 26L42 31M71 26L58 31" fill="none" />
    </g>
  );
}

function Firefly({ lit }: { lit: boolean }) {
  return (
    <>
      <path d="M41 35Q41 24 31 21M59 35Q59 24 69 21" fill="none" />
      <circle cx="30" cy="20" r="3" fill={ink} />
      <circle cx="70" cy="20" r="3" fill={ink} />
      <path
        d="M50 57C-5 -6 -14 68 34 63C0 75 35 97 50 57C65 97 100 75 66 63C114 68 105 -6 50 57Z"
        fill={lit ? 'white' : '#a1c1c6'}
      />
      <ellipse cx="50" cy="69" rx="16" ry="20" fill={lit ? yellow : '#7fa9b4'} />
      <path d="M35 67H65" strokeWidth="6" />
      <rect x="28" y="29" width="44" height="31" rx="15" fill={cream} />
      {lit ? (
        <Eyes y={44} spread={10} />
      ) : (
        <path d="M35 45Q40 51 45 45M55 45Q60 51 65 45" fill="none" />
      )}
      {lit && (
        <path
          d="M12 18V7L22 4V14M12 18h-3M22 14h-3M87 15v10M82 20h10"
          strokeWidth="5"
          fill="none"
        />
      )}
    </>
  );
}

function Rocket({ flame }: { flame: number }) {
  return (
    <>
      <g transform={`translate(50 72) scale(1 ${flame})`}>
        <path d="M-11 0Q-13 13 0 26Q13 13 11 0Z" fill="#ff852f" />
        <path d="M-6 2L0 17 6 2Z" fill={yellow} stroke="none" />
      </g>
      <path d="M36 45Q14 56 18 80L35 69H65L82 80Q86 56 64 45Z" fill={tomato} />
      <path d="M34 74Q19 32 50 5Q81 32 66 74Z" fill={cream} />
      <path d="M33 27Q40 13 50 5Q60 13 67 27Z" fill={tomato} />
      <circle cx="50" cy="46" r="12" fill="#69d5ff" />
      <path d="M45 44L48 41" stroke="white" />
      <rect x="34" y="67" width="32" height="8" rx="3" fill={yellow} />
      <path d="M11 32h10M16 27v10M78 20h12M84 14v12" />
    </>
  );
}

function Puppy() {
  return (
    <>
      <rect x="16" y="17" width="68" height="67" rx="30" fill="#f8b54b" />
      <path
        d="M29 21C21 3 -6 55 8 62C22 69 35 37 29 21ZM71 21C79 3 106 55 92 62C78 69 65 37 71 21Z"
        fill="#b96832"
      />
      <path d="M43 67V77C43 88 57 88 57 77V67Z" fill="#ff7662" />
      <path d="M50 56C29 40 23 84 50 69C77 84 71 40 50 56Z" fill={cream} />
      <ellipse cx="50" cy="58" rx="7" ry="4" fill={ink} />
      <path d="M50 59V68" />
      <Eyes y={44} spread={12} />
    </>
  );
}

function Monster({ id, singing }: { id: MonsterRowId; singing: boolean }) {
  return (
    <>
      <path
        d="M12 50L24 62M88 50L76 62M34 75L31 85H25M66 75L69 85H75"
        fill="none"
        strokeWidth="6"
      />
      {id === 'dino' && (
        <>
          <path d="M19 41L14 17 37 24 50 5 63 24 86 17 81 41Z" fill={yellow} />
          <rect x="17" y="22" width="66" height="56" rx="23" fill="#ff6b54" />
          <path d="M32 56L39 67 46 56M54 56L61 67 68 56" fill={cream} strokeWidth="2" />
        </>
      )}
      {id === 'cat' && (
        <path d="M20 38L21 13 42 29H58L79 13 80 38C102 93 -2 93 20 38Z" fill="#44dcd7" />
      )}
      {id === 'bot' && (
        <>
          <path d="M50 13V28" />
          <circle cx="50" cy="12" r="7" fill={tomato} />
          <rect x="16" y="24" width="68" height="53" rx="13" fill={yellow} />
        </>
      )}
      <Eyes y={44} spread={14} />
      {singing ? (
        <ellipse cx="50" cy="60" rx="8" ry="9" fill={ink} />
      ) : (
        <path d={id === 'dino' ? 'M32 56H68' : 'M40 58Q50 70 60 58'} fill="none" />
      )}
    </>
  );
}

function Bolt() {
  return (
    <g transform="rotate(10 50 50)">
      <path d="M48 10H81L58 42H79L32 95 41 57H19Z" fill="#ff8b28" />
      <path d="M44 6H77L54 38H75L28 91 37 53H15Z" fill={yellow} />
      <path d="M48 16L36 34" stroke={cream} strokeWidth="6" />
      <path d="M11 19L22 27M8 33L16 36M77 67L88 74M72 73L78 84" fill="none" />
    </g>
  );
}

// The same silhouettes teach the launcher, rules and live targets.
export function GamePicture({
  id,
  lit = true,
  flame = 1,
}: {
  id: string;
  lit?: boolean;
  flame?: number;
}) {
  return (
    <svg
      viewBox="0 0 100 100"
      width="100%"
      height="100%"
      aria-hidden="true"
      fill="none"
      stroke={ink}
      strokeWidth="3.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {id === 'lightning-zap' && <Bolt />}
      {(id === 'boop-the-frogs' || id === 'frog' || id === 'gold') && <Frog gold={id === 'gold'} />}
      {id === 'crab' && <Crab />}
      {id === 'glow-echo' && <Firefly lit={lit} />}
      {id === 'rocket-fuel-coop' && <Rocket flame={flame} />}
      {id === 'critter-hide-seek' && <Puppy />}
      {id === 'beat-monster-jam' && <Monster id="dino" singing />}
      {(id === 'dino' || id === 'bot' || id === 'cat') && <Monster id={id} singing={lit} />}
    </svg>
  );
}
