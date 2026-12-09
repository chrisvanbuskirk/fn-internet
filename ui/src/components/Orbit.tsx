import { useId } from 'react';

// Larger than in the app's icon, because this draws far smaller and the moon is the point of it.
const MOON = { fill: '#ff6b3d', r: 70 };
const RING = 'M318 0A318 104 0 1 1-318 0A318 104 0 1 1 318 0';

function Moon({ still }: { still: boolean }) {
  // Where it sits in the app's icon, for anyone who has asked for less motion.
  if (still) return <circle cx="249" cy="65" {...MOON} />;
  return <circle {...MOON}><animateMotion dur="2.2s" repeatCount="indefinite" path={RING} /></circle>;
}

/**
 * The app's icon, from design/app-icon.svg, with its moon going around the ring while the agent works. It's drawn twice,
 * clipped to the ring's far and near halves, so it passes behind the planet and in front of it.
 */
export function Orbit({ size = 22 }: { size?: number }) {
  const id = useId();
  const field = `${id}-field`;
  const planet = `${id}-planet`;
  const far = `${id}-far`;
  const near = `${id}-near`;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg className="orbit" viewBox="100 100 824 824" width={size} height={size} aria-hidden="true">
      <defs>
        <linearGradient id={field} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#25382a" /><stop offset="1" stopColor="#0e150f" /></linearGradient>
        <radialGradient id={planet} cx=".36" cy=".3" r=".85"><stop offset="0" stopColor="#f1ffa6" /><stop offset=".55" stopColor="#d3ee6c" /><stop offset="1" stopColor="#8fb13a" /></radialGradient>
        <clipPath id={far}><rect x="-512" y="-512" width="1024" height="512" /></clipPath>
        <clipPath id={near}><rect x="-512" y="0" width="1024" height="512" /></clipPath>
      </defs>
      <rect x="100" y="100" width="824" height="824" rx="186" fill={`url(#${field})`} />
      <g transform="translate(512 512) rotate(-27)">
        <ellipse rx="318" ry="104" fill="none" stroke="#e7f7a6" strokeOpacity=".5" strokeWidth="20" />
        <g clipPath={`url(#${far})`}><Moon still={still} /></g>
        <circle r="166" transform="rotate(27)" fill={`url(#${planet})`} />
        <g clipPath={`url(#${near})`}>
          <ellipse rx="318" ry="104" fill="none" stroke="#f3ffc4" strokeWidth="26" />
          <Moon still={still} />
        </g>
      </g>
    </svg>
  );
}
