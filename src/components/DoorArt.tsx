export function DoorArt({ mode }: { mode: 'lights' | 'arcade' | 'blocks' }) {
  return (
    <svg
      viewBox="0 0 120 96"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {mode === 'lights' ? (
        <g transform="rotate(-12 60 48)">
          <path
            fill="#fff9dc"
            d="M80 81C47 99 12 77 12 49 12 21 41 6 68 10c23 3 36 21 29 35-5 10-24 2-24 12 0 8 20 13 7 24Z"
          />
          <circle cx="38" cy="34" r="9" fill="#ff6249" />
          <circle cx="32" cy="58" r="9" fill="#ffca2d" />
          <circle cx="60" cy="25" r="9" fill="#61d2ac" />
          <ellipse cx="55" cy="65" rx="7" ry="9" fill="#ffe275" />
          <g transform="rotate(35 88 50)">
            <path d="M82 44q-2-37 7-37t7 37Z" fill="#ff6643" />
            <path d="M81 44h16v14H81Z" fill="#fff" />
            <path d="M81 58q-14 18 8 32 0-9 10-14 5-10-2-18Z" fill="#318cef" />
          </g>
        </g>
      ) : mode === 'arcade' ? (
        <g transform="rotate(8 60 48)">
          <path d="M60 29q0-18 18-18h14" fill="none" />
          <path
            d="M26 28q-12 3-18 44-2 17 14 16 8 0 21-18h34q13 18 21 18 16 1 14-16-6-41-18-44Z"
            fill="#65a8fc"
          />
          <path
            d="M26 22q-13 3-18 43-2 17 14 16 8 0 21-18h34q13 18 21 18 16 1 14-16-5-40-18-43Z"
            fill="#fffdf1"
          />
          <path fill="#374f5e" d="M31 32h10v9h9v10h-9v9H31v-9h-9V41h9Z" />
          <circle cx="76" cy="50" r="7" fill="#ffbe29" />
          <circle cx="91" cy="38" r="7" fill="#ff6643" />
        </g>
      ) : (
        <g transform="rotate(-6 60 48)">
          <path fill="#ff6449" d="M11 82V48h10v-9h18v9h15v34Z" />
          <path fill="#ffce38" d="M54 82V48h14v-9h18v9h15v34Z" />
          <path fill="#5fd8ad" d="M30 43V15h13V7h18v8h16v28Z" transform="rotate(16 53 30)" />
          <path d="M19 74h26m17 0h30M89 20l9-7m-4 17 12-1M17 30l-9-6" fill="none" />
        </g>
      )}
    </svg>
  );
}
