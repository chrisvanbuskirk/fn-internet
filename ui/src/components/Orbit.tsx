import { useId } from 'react';

const BOLTS = [
  // Upper-left & lower-right fire together; upper-right & lower-left alternate 0.6s later.
  { points: '478,310 398,228 406,262 314,198 392,302 386,270', dx: -22, dy: -16, begin: '0s' },
  { points: '546,310 626,228 618,262 710,198 632,302 638,270', dx: 22, dy: -16, begin: '0.6s' },
  { points: '474,358 374,394 394,412 316,464 424,420 404,404', dx: -22, dy: 12, begin: '0.6s' },
  { points: '550,358 650,394 630,412 708,464 600,420 620,404', dx: 22, dy: 12, begin: '0s' },
] as const;

/**
 * The app's broadcast tower icon, from design/app-icon.svg, with its beacon pulsing and lightning bolts
 * crackling outward while the agent works. Slightly bolder than the full-size icon because this draws small.
 */
export function Orbit({ size = 22 }: { size?: number }) {
  const id = useId();
  const field = `${id}-field`;
  const glow = `${id}-glow`;
  const tower = `${id}-tower`;
  const beacon = `${id}-beacon`;
  const bolt = `${id}-bolt`;
  const frame = `${id}-frame`;
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg className="orbit" viewBox="100 100 824 824" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id={field} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1d2b44" />
          <stop offset="56%" stopColor="#121c2e" />
          <stop offset="100%" stopColor="#090e18" />
        </linearGradient>
        <radialGradient id={glow} cx="512" cy="336" r="200" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffd166" stopOpacity=".58" />
          <stop offset="45%" stopColor="#f5a623" stopOpacity=".22" />
          <stop offset="100%" stopColor="#f5a623" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={tower} x1="512" y1="354" x2="512" y2="778" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f3eee2" />
          <stop offset="100%" stopColor="#c9c1ae" />
        </linearGradient>
        <radialGradient id={beacon} cx="504" cy="326" r="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff8cc" />
          <stop offset="50%" stopColor="#ffc53d" />
          <stop offset="100%" stopColor="#eb8c16" />
        </radialGradient>
        <linearGradient id={bolt} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffe57f" />
          <stop offset="55%" stopColor="#ffb82e" />
          <stop offset="100%" stopColor="#f08c18" />
        </linearGradient>
        <clipPath id={frame}>
          <polygon points="476,420 548,420 656,776 368,776" />
        </clipPath>
      </defs>

      <rect x="100" y="100" width="824" height="824" rx="186" fill={`url(#${field})`} />

      <circle cx="512" cy="336" r="200" fill={`url(#${glow})`}>
        {!still && <animate attributeName="opacity" values="0.45;1;0.45" dur="1.2s" repeatCount="indefinite" />}
      </circle>

      <path d="M196 814 Q512 728 828 814 Q512 758 196 814 Z" fill="#7c8ca3" />

      <g fill={`url(#${tower})`}>
        <polygon points="505,352 519,352 528,424 496,424" />
        <polygon points="476,420 548,420 554,442 470,442" />
        <polygon points="476,420 500,420 400,776 368,776" />
        <polygon points="524,420 548,420 656,776 624,776" />
        <polygon points="446,536 578,536 584,558 440,558" />
        <polygon points="414,644 610,644 616,668 408,668" />
      </g>

      <g clipPath={`url(#${frame})`} stroke={`url(#${tower})`} strokeLinecap="butt" fill="none">
        <line x1="487" y1="438" x2="562" y2="540" strokeWidth="20" />
        <line x1="537" y1="438" x2="462" y2="540" strokeWidth="20" />
        <line x1="458" y1="552" x2="592" y2="650" strokeWidth="22" />
        <line x1="566" y1="552" x2="432" y2="650" strokeWidth="22" />
        <line x1="426" y1="662" x2="632" y2="770" strokeWidth="24" />
        <line x1="598" y1="662" x2="392" y2="770" strokeWidth="24" />
      </g>

      <circle cx="512" cy="336" r="30" fill={`url(#${beacon})`}>
        {!still && <animate attributeName="r" values="28;34;28" dur="1.2s" repeatCount="indefinite" />}
      </circle>

      {BOLTS.map((b, i) => (
        <polygon key={i} points={b.points} fill={`url(#${bolt})`}>
          {!still && (
            <>
              <animate attributeName="opacity" values="0.25;1;1;0.35;0.25" keyTimes="0;0.14;0.38;0.62;1" dur="1.2s" begin={b.begin} repeatCount="indefinite" />
              <animateTransform
                attributeName="transform"
                type="translate"
                values={`0 0;${b.dx} ${b.dy};${Math.round(b.dx * 0.4)} ${Math.round(b.dy * 0.4)};0 0`}
                keyTimes="0;0.18;0.52;1"
                dur="1.2s"
                begin={b.begin}
                repeatCount="indefinite"
              />
            </>
          )}
        </polygon>
      ))}
    </svg>
  );
}
