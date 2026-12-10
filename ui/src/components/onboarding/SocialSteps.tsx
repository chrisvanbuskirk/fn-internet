import { Check, Settings } from 'lucide-react';
import type { SettingsSection } from '../../lib/settings-nav.ts';
import type { OnboardingSocial } from '../../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph } from '../glyphs.tsx';
import { ActionRow, Section } from '../form.tsx';
import { BlueskyPage, MastodonPage } from '../../views/ConnectionDetail.tsx';

const NETWORKS: Array<{
  id: OnboardingSocial;
  name: string;
  tag: string;
  summary: string;
}> = [
  {
    id: 'bluesky',
    name: 'Bluesky',
    tag: 'Public handle',
    summary: 'Read posts from the people you follow on Bluesky, or add people from starter packs with no password or API key.',
  },
  {
    id: 'mastodon',
    name: 'Mastodon',
    tag: 'Server + token',
    summary: 'Connect your Mastodon server using an application access token from Preferences → Development.',
  },
  {
    id: 'x',
    name: 'X',
    tag: 'Paid API · Settings',
    summary: 'Uses your own paid X API credentials on the X settings page.',
  },
];

function networkGlyph(id: OnboardingSocial) {
  if (id === 'bluesky') return <BlueskyGlyph size={16} />;
  if (id === 'mastodon') return <MastodonGlyph size={15} />;
  return <XGlyph size={14} />;
}

export function SocialPickStep({
  selected,
  onToggle,
}: {
  selected: readonly OnboardingSocial[];
  onToggle(network: OnboardingSocial): void;
}) {
  return (
    <div className="settings-pane-column">
      <Section
        title="Which social networks do you want to read here?"
        footer="Select any networks you want to set up now. Leaving all unselected skips straight ahead."
      >
        <div className="onboarding-social-grid">
          {NETWORKS.map(net => {
            const checked = selected.includes(net.id);
            return (
              <button
                key={net.id}
                type="button"
                className={`onboarding-social-card${checked ? ' is-selected' : ''}`}
                aria-pressed={checked}
                onClick={() => onToggle(net.id)}
              >
                <span className="onboarding-social-head">
                  <span className={`tile tile-glyph tile-${net.id}`} aria-hidden="true">{networkGlyph(net.id)}</span>
                  <span className="onboarding-social-title">
                    <strong>{net.name}</strong>
                    <span className="hint">{net.tag}</span>
                  </span>
                  <span className={`onboarding-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                    {checked && <Check size={13} />}
                  </span>
                </span>
                <span className="hint onboarding-social-desc">{net.summary}</span>
              </button>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

export function SocialNetworkStep({
  network,
  onSuspendToSettings,
  onSetAside,
}: {
  network: OnboardingSocial;
  onSuspendToSettings(section: SettingsSection): void;
  /** Sets setup aside, still in progress, before a reading link opens a place in the app under it. */
  onSetAside(): void;
}) {
  if (network === 'bluesky') {
    return (
      <div className="settings-pane-column">
        <BlueskyPage embedded onNavigate={onSetAside} />
      </div>
    );
  }
  if (network === 'mastodon') {
    return (
      <div className="settings-pane-column">
        <MastodonPage embedded onNavigate={onSetAside} />
      </div>
    );
  }
  return (
    <div className="settings-pane-column">
      <Section title="X" footer="Returns you to this step when you close Settings.">
        <div className="form-sub">
          <p className="hint">X uses your own paid X API credentials and spend controls on the X settings page.</p>
        </div>
        <ActionRow icon={Settings} onClick={() => onSuspendToSettings('account-x')}>Open X settings</ActionRow>
      </Section>
    </div>
  );
}
