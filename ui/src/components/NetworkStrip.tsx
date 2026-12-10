import type { ReactNode } from 'react';
import { NETWORK_NAMES, type Network } from '../lib/people.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph } from './glyphs.tsx';

const GLYPHS = { x: XGlyph, bluesky: BlueskyGlyph, mastodon: MastodonGlyph } as const;

/** A network's mark, for wherever a post or a person says which one it's from. */
export function NetworkGlyph({ network, size = 12 }: { network: Network; size?: number }) {
  const Glyph = GLYPHS[network];
  return <Glyph size={size} />;
}

/**
 * What belongs to one network, shown while People is narrowed to it: whose account it is, and its own Collect and Settings.
 * A network is a filter in People, so this is where each one's own controls live.
 */
export function NetworkStrip({ network, detail, below, children }: { network: Network; detail?: ReactNode; below?: ReactNode; children?: ReactNode }) {
  return (
    <div className="net-strip">
      <div className="net-strip-row">
        <p className="net-strip-name"><NetworkGlyph network={network} size={14} /><strong>{NETWORK_NAMES[network]}</strong>{detail && <span>· {detail}</span>}</p>
        <div className="actions">{children}</div>
      </div>
      {below && <div className="net-strip-row">{below}</div>}
    </div>
  );
}
