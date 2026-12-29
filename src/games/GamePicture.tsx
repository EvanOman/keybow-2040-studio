import type { MonsterRowId } from './gameLogic';
import './stages.css';

const ink = '#111c27';
const gold = '#ffcd23';
const coral = '#ff4939';

// Hand-drawn on a 24-unit grid. Both the cartridge and the board use the
// same silhouettes, with animated states changing just the active pixels.
function Frog({ bonus }: { bonus: boolean }) {
  return (
    <>
      <path d="M2 10V6H4V4H9V6H15V4H20V6H22V10H23V17H21V19H18V21H6V19H3V17H1V10Z" />
      <path
        fill={bonus ? gold : '#68ef57'}
        d="M3 11V6H9V8H15V6H21V11H22V16H20V18H17V19H7V18H4V16H2V11Z"
      />
      <path fill={bonus ? '#ffef9b' : '#d3ff90'} d="M6 14H18V18H17V19H7V18H6Z" />
      <path fill="white" d="M4 7H9V12H4ZM15 7H20V12H15Z" />
      <path d="M6 8H9V11H6ZM15 8H18V11H15ZM6 13H8V15H16V13H18V16H16V17H8V16H6Z" />
      <path fill={bonus ? '#e47b12' : '#119854'} d="M3 13H5V15H3ZM19 13H21V15H19Z" />
      {bonus && (
        <path fill={gold} stroke={ink} strokeWidth="0.8" d="M8 7V2L10.5 4L12 1L13.5 4L16 2V7Z" />
      )}
    </>
  );
}
function Crab() {
  return (
    <>
      <path d="M0 4H4V8H5V5H7V11H17V5H19V8H20V4H24V12H21V14H23V16H24V19H21V17H19V19H21V22H17V20H7V22H3V19H5V17H3V19H0V16H1V14H3V12H0Z" />
      <path
        fill={coral}
        d="M1 5H3V9H5V7H6V10H5V11H2V10H1ZM23 5H21V9H19V7H18V10H19V11H22V10H23ZM4 11H20V16H18V18H6V16H4ZM2 15H4V16H2ZM20 15H22V16H20ZM5 19H7V20H5ZM17 19H19V20H17Z"
      />
      <path d="M7 7H11V9H13V7H17V13H7ZM9 15H15V16H9ZM7 16H9V17H7ZM15 16H17V17H15Z" />
      <path fill="white" d="M8 9H10V12H8ZM14 9H16V12H14Z" />
    </>
  );
}
function Firefly({ lit }: { lit: boolean }) {
  return (
    <>
      <path d="M6 2H8V4H10V6H14V4H16V2H18V5H16V7H17V9H19V7H24V14H22V16H19V18H17V20H15V23H9V20H7V18H5V16H2V14H0V7H5V9H7V7H8V5H6Z" />
      <path
        fill={lit ? '#f7ffff' : '#78949f'}
        d="M1 8H4V10H6V12H8V15H3V13H1ZM23 8H20V10H18V12H16V15H21V13H23Z"
      />
      <path fill={lit ? gold : '#497682'} d="M8 14H16V18H14V21H10V18H8ZM7 2H9V4H7ZM15 2H17V4H15Z" />
      <path d="M8 16H16V17H8Z" />
      <path fill={lit ? '#61ffef' : '#98b4c3'} d="M9 8H11V12H9ZM13 8H15V12H13Z" />
      {lit && (
        <path
          fill="white"
          d="M2 2H3V1H4V2H5V3H4V4H3V3H2ZM19 3H21V1H22V3H24V4H22V6H21V4H19ZM11 18H13V20H11Z"
        />
      )}
    </>
  );
}
function Rocket({ flame }: { flame: number }) {
  return (
    <>
      <g transform={`translate(12 17) scale(1 ${flame})`}>
        <path fill="#ff6330" d="M-3 0H3V5H1V7H-1V5H-3Z" />
        <path fill={gold} d="M-1 1H1V5H-1Z" />
      </g>
      <path d="M10 1H14V3H16V6H17V11H19V13H21V20H17V18H7V20H3V13H5V11H7V6H8V3H10Z" />
      <path fill="#fff" d="M8 6H16V16H8Z" />
      <path fill="#b3cae3" d="M14 6H16V16H14Z" />
      <path
        fill={coral}
        d="M11 2H13V4H15V6H9V4H11ZM7 12V17H5V18H4V14H6V12ZM17 12V17H19V18H20V14H18V12Z"
      />
      <path d="M9 8H15V13H9Z" />
      <path fill="#46e3fb" d="M10 9H14V12H10Z" />
      <path fill="white" d="M10 9H12V10H10Z" />
    </>
  );
}
function Puppy() {
  return (
    <>
      <path d="M3 2H7V4H9V5H15V4H17V2H21V8H23V16H20V19H17V22H7V19H4V16H1V8H3Z" />
      <path fill="#e89938" d="M4 4H6V6H9V7H15V6H18V4H20V9H21V15H19V18H5V15H3V9H4Z" />
      <path d="M5 6H6V7H7V9H5ZM19 6H18V7H17V9H19ZM6 10H9V14H6ZM15 10H18V14H15Z" />
      <path fill="white" d="M11 7H13V13H16V15H18V18H16V20H8V18H6V15H8V13H11Z" />
      <path d="M9 14H15V16H14V17H10V16H9ZM10 18H14V20H10Z" />
      <path fill={coral} d="M11 19H13V21H11Z" />
    </>
  );
}
function Monster({ id, singing }: { id: MonsterRowId; singing: boolean }) {
  const body = id === 'dino' ? coral : id === 'bot' ? gold : '#44e2f0';
  return (
    <>
      <path d="M3 8H5V6H19V8H21V11H24V16H21V19H18V22H14V19H10V22H6V19H3V16H0V11H3Z" />
      <path fill={body} d="M5 8H19V10H20V17H4V10H5Z" />
      {id === 'bot' ? (
        <path d="M11 7V4H9V1H15V4H13V7Z" />
      ) : (
        <>
          <path d="M3 9V2H6V4H9V8H15V4H18V2H21V9Z" />
          <path fill={gold} d="M4 4H5V6H7V8H4ZM20 4H19V6H17V8H20Z" />
        </>
      )}
      <path d="M6 9H18V14H6Z" />
      <path fill="#fff" d="M7 10H10V12H7ZM14 10H17V12H14Z" />
      {singing ? (
        <path fill="white" d="M9 15H15V18H9ZM1 10H3V13H1ZM21 10H23V13H21Z" />
      ) : (
        <path d="M9 15H15V16H9Z" />
      )}
    </>
  );
}
function Bolt() {
  return (
    <>
      <path d="M10 0H21V3H19V6H17V9H21V12H19V14H17V16H15V18H13V20H11V22H9V24H5V21H6V18H7V15H2V12H4V9H6V6H8V3H10Z" />
      <path
        fill={gold}
        d="M11 2H18V3H17V6H15V9H14V11H18V12H17V13H15V15H13V17H11V19H9V21H8V18H9V15H10V13H5V12H6V9H8V6H10V3H11Z"
      />
      <path fill="#fff" d="M11 3H14V4H12V6H11V8H9V6H11Z" />
    </>
  );
}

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
      viewBox="0 0 24 24"
      width="100%"
      height="100%"
      aria-hidden="true"
      fill={ink}
      shapeRendering="crispEdges"
    >
      {id === 'lightning-zap' && <Bolt />}
      {(id === 'boop-the-frogs' || id === 'frog' || id === 'gold') && <Frog bonus={id === 'gold'} />}
      {id === 'crab' && <Crab />}
      {id === 'glow-echo' && <Firefly lit={lit} />}
      {id === 'rocket-fuel-coop' && <Rocket flame={flame} />}
      {id === 'critter-hide-seek' && <Puppy />}
      {id === 'beat-monster-jam' && <Monster id="dino" singing />}
      {(id === 'dino' || id === 'bot' || id === 'cat') && <Monster id={id} singing={lit} />}
    </svg>
  );
}
