export function DoorArt({ mode }: { mode: 'lights' | 'arcade' | 'blocks' }) {
  return (
    <svg
      viewBox="0 0 80 70"
      fill="none"
      stroke="currentColor"
      strokeWidth="4.4"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {mode === 'lights' ? (
        <>
          <path d="M30 46C30 39 21 38 21 26a19 19 0 1 1 38 0c0 12-9 13-9 20Z" fill="#fff8cc" />
          <path d="M30 53h20m-17 7h14m-8 6h2M40 45V33l-7-7m7 7 7-7M10 27H4m66 0h6M14 11 9 6m57 5 5-5M14 43l-5 5m57-5 5 5" />
        </>
      ) : mode === 'arcade' ? (
        <>
          <path
            d="M22 12h36q10 0 13 16l5 20c2 11-11 17-18 9L47 46H33L22 57c-7 8-20 2-18-9l5-20Q12 12 22 12Z"
            fill="#fff"
          />
          <path d="M17 31h16m-8-8v16" strokeWidth="6" />
          <circle cx="53" cy="34" r="5" fill="#ff592d" strokeWidth="3" />
          <circle cx="64" cy="25" r="5" fill="#44e2f0" strokeWidth="3" />
          <path d="M20 6h10m20 0h10" strokeWidth="4" />
        </>
      ) : (
        <>
          {[
            [25, 3],
            [8, 32],
            [42, 32],
          ].map(([x, y], i) => (
            <g key={i} transform={`translate(${x},${y})`} strokeWidth="3.5">
              <path d="M15 0 30 8v16L15 32 0 24V8Z" fill={['#fff', '#fff', '#ffae63'][i]} />
              <path d="M0 8l15 8 15-8M15 16v16" />
              <path d="M15 16v16l15-8V8Z" fill="currentColor" opacity=".24" />
            </g>
          ))}
        </>
      )}
    </svg>
  );
}
