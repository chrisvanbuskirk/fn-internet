import { useState } from 'react';
import { apiBase } from '../../lib/api.ts';
import { monogram } from '../../lib/format.ts';
import type { CatalogEntry, OnboardingKind } from '../../lib/types.ts';

const TONES = ['#5b6b8c', '#7a5c8c', '#3f7d6b', '#a0623c', '#8c5b5b', '#4d7a99', '#6b7f3f', '#8a6d2f'] as const;

function colorFor(name: string): string {
  let sum = 0;
  for (const ch of name) sum += ch.charCodeAt(0);
  return TONES[sum % TONES.length]!;
}

function shortMonogram(name: string): string {
  return monogram(name.replace(/^The\s+/i, '')) || 'FN';
}

export function WizardIcon({
  name,
  size = 20,
}: {
  name: 'globe' | 'mic' | 'play' | 'people' | 'spark' | 'check' | 'plus' | 'back' | 'file' | 'server';
  size?: number;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'globe' && <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" />
      </>}
      {name === 'mic' && <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>}
      {name === 'play' && <>
        <rect x="3" y="5" width="18" height="14" rx="4" />
        <path d="M10 9.5v5l4.5-2.5z" fill="currentColor" />
      </>}
      {name === 'people' && <>
        <circle cx="9" cy="8" r="3.5" />
        <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
        <circle cx="17.5" cy="9" r="2.5" />
        <path d="M17.5 14.2a5 5 0 0 1 4 4.8" />
      </>}
      {name === 'spark' && <>
        <path d="M11 4l1.7 4.8L17.5 10.5l-4.8 1.7L11 17l-1.7-4.8L4.5 10.5l4.8-1.7z" />
        <path d="M18.5 15.5v4M16.5 17.5h4" />
      </>}
      {name === 'check' && <path d="M5 12.5l4.5 4.5L19 7.5" />}
      {name === 'plus' && <path d="M12 5v14M5 12h14" />}
      {name === 'back' && <path d="M15 5l-7 7 7 7" />}
      {name === 'server' && <>
        <rect x="3.5" y="4" width="17" height="7" rx="2.5" />
        <rect x="3.5" y="13" width="17" height="7" rx="2.5" />
        <path d="M7.5 7.5h.01M7.5 16.5h.01M11.5 7.5h5M11.5 16.5h5" />
      </>}
      {name === 'file' && <>
        <path d="M7 3h7l5 5v13H7z" />
        <path d="M14 3v5h5" />
      </>}
    </svg>
  );
}

export function KindIcon({ kind, size = 26 }: { kind: OnboardingKind; size?: number }) {
  const map: Record<OnboardingKind, 'globe' | 'mic' | 'play' | 'people'> = {
    websites: 'globe',
    podcasts: 'mic',
    youtube: 'play',
    people: 'people',
  };
  return <WizardIcon name={map[kind]} size={size} />;
}

export function WelcomeIllustration() {
  return (
    <svg
      className="wiz-pic"
      viewBox="0 0 300 150"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g className="wiz-s-soft">
        <rect x="6" y="12" width="52" height="36" rx="10" />
        <rect x="6" y="57" width="52" height="36" rx="10" />
        <rect x="6" y="102" width="52" height="36" rx="10" />
      </g>
      <circle cx="32" cy="30" r="9" />
      <path d="M23 30h18M32 21c3.5 3 3.5 15 0 18M32 21c-3.5 3-3.5 15 0 18" />
      <rect x="28" y="64" width="8" height="13" rx="4" />
      <path d="M24 74a8 8 0 0 0 16 0M32 82v3" />
      <path d="M28 113v14l11-7z" fill="currentColor" />
      <g className="wiz-s-dim" strokeDasharray="3 6">
        <path d="M66 30c44 0 40 45 84 45" />
        <path d="M66 75h84" />
        <path d="M66 120c44 0 40-45 84-45" />
      </g>
      <rect className="wiz-s-card" x="156" y="10" width="138" height="130" rx="14" />
      <rect className="wiz-s-fill" x="170" y="24" width="110" height="34" rx="7" />
      <g className="wiz-s-dim">
        <path d="M170 72h110M170 84h82M170 104h110M170 116h64" />
      </g>
    </svg>
  );
}

export function ReadyIllustration() {
  return (
    <svg
      className="wiz-pic"
      viewBox="0 0 300 150"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect className="wiz-s-soft" x="102" y="28" width="120" height="104" rx="12" />
      <rect className="wiz-s-card" x="88" y="16" width="120" height="104" rx="12" />
      <rect className="wiz-s-fill" x="102" y="30" width="92" height="26" rx="6" />
      <g className="wiz-s-dim">
        <path d="M102 70h92M102 82h70M102 98h92" />
      </g>
      <circle cx="208" cy="114" r="20" fill="var(--ok)" stroke="var(--bg)" strokeWidth={4} />
      <path d="M199 114l6 6 12-13" stroke="var(--bg)" strokeWidth={3} />
    </svg>
  );
}

export function WizardNameAvatar({ name }: { name: string }) {
  return (
    <span className="wiz-mono" style={{ background: colorFor(name) }} aria-hidden="true">
      {shortMonogram(name)}
    </span>
  );
}

export function WizardTileAvatar({ entry }: { entry: CatalogEntry }) {
  const [broken, setBroken] = useState(false);
  if (entry.hasIcon && !broken) {
    return (
      <span className="wiz-mono wiz-mono-img" aria-hidden="true">
        <img
          src={`${apiBase()}/api/v1/catalog/${encodeURIComponent(entry.id)}/icon`}
          alt=""
          loading="lazy"
          crossOrigin="anonymous"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      </span>
    );
  }
  return <WizardNameAvatar name={entry.name} />;
}
