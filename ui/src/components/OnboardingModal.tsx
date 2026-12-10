import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, AudioLines, Bot, Check, Globe, MessageSquare,
  MonitorPlay, Rocket, Users,
} from 'lucide-react';
import { useAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import {
  clampOnboardingStep, nextOnboardingStep, ONBOARDING_SOCIAL_ORDER, onboardingSteps,
  prevOnboardingStep, stepMeta, type OnboardingPatch,
} from '../lib/onboarding.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import type {
  Catalog, ConnectorInfo, Item, OnboardingSocial, OnboardingState, OnboardingStepId,
} from '../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph } from './glyphs.tsx';
import { AgentChatStep } from './onboarding/AgentChatStep.tsx';
import { AgentStep } from './onboarding/AgentStep.tsx';
import { PodcastsStep, WebsitesStep, YouTubeStep } from './onboarding/ContentSteps.tsx';
import { LaunchStep } from './onboarding/LaunchStep.tsx';
import { SocialNetworkStep, SocialPickStep } from './onboarding/SocialSteps.tsx';

function stepIcon(id: OnboardingStepId) {
  switch (id) {
    case 'agent': return <Bot size={15} />;
    case 'websites': return <Globe size={15} />;
    case 'podcasts': return <AudioLines size={15} />;
    case 'youtube': return <MonitorPlay size={15} />;
    case 'social-pick': return <Users size={15} />;
    case 'social-bluesky': return <BlueskyGlyph size={14} />;
    case 'social-mastodon': return <MastodonGlyph size={13} />;
    case 'social-x': return <XGlyph size={13} />;
    case 'agent-chat': return <MessageSquare size={15} />;
    case 'launch': return <Rocket size={15} />;
  }
}

/**
 * First-run setup guide rendered in the same two-pane modal style as Settings and Connections.
 * Persists step and social selections to `library_settings` via `PATCH /api/onboarding`.
 * Only Skip setup and the last step's button end it. Escape and the app's shortcuts do nothing here, and opening
 * Settings sets it aside until Settings closes.
 */
export function OnboardingModal({
  initialState,
  onPersist,
  onSuspendToSettings,
  onComplete,
  onSetAside,
  onSkip,
}: {
  initialState: OnboardingState;
  onPersist(patch: OnboardingPatch): void;
  onSuspendToSettings(section: SettingsSection): void;
  onComplete(): void;
  /** Sets setup aside, still in progress, and opens a place in the app if one is given. */
  onSetAside(destination?: { hash: string; item?: string }): void;
  onSkip(): void;
}) {
  const { epoch, fail, homeFrame, loadSources, loadStatus, server, sources } = useApp();
  const agentStatus = useAgentStatus();
  const agentReady = agentStatus.available && agentStatus.runtimes.some(r => r.ready);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const [selectedSocial, setSelectedSocial] = useState<OnboardingSocial[]>(initialState.selectedSocial);
  const [step, setStep] = useState<OnboardingStepId>(() => initialState.step ?? 'agent');
  const [visited, setVisited] = useState<ReadonlySet<OnboardingStepId>>(() => new Set([initialState.step ?? 'agent']));
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  // A file import stops if its step goes away, so setup holds still until it ends or is stopped.
  const [importing, setImporting] = useState(false);

  // Sync server-persisted selections if initialState settles after mount.
  const initialSocialKey = initialState.selectedSocial.join(',');
  useEffect(() => {
    setSelectedSocial(initialState.selectedSocial);
  }, [initialSocialKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep 'agent-chat' visible when the user is already on or resuming it so async status loading
  // or a transient status drop never kicks them back to Step 1.
  const includeAgentChat = agentReady || step === 'agent-chat';
  const flowContext = useMemo(() => ({ selectedSocial, agentReady: includeAgentChat }), [selectedSocial, includeAgentChat]);
  const steps = useMemo(() => onboardingSteps(flowContext), [flowContext]);
  const activeStep = clampOnboardingStep(step, flowContext);
  const activeMeta = stepMeta(activeStep);
  const prev = prevOnboardingStep(activeStep, flowContext);
  const next = nextOnboardingStep(activeStep, flowContext);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Mark onboarding in_progress once opened so adding sources mid-flow keeps the guide open.
  const markedStarted = useRef(false);
  useEffect(() => {
    if (markedStarted.current) return;
    markedStarted.current = true;
    if (initialState.status !== 'in_progress') {
      onPersist({ status: 'in_progress', step: activeStep });
    }
  }, [activeStep, initialState.status, onPersist]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [activeStep]);

  const loadCatalog = useCallback(async () => {
    if (server.state !== 'running') return;
    await Promise.all([
      api<Catalog>('/catalog').then(setCatalog).catch(fail),
      api<{ items: ConnectorInfo[] }>('/connectors').then(res => setConnectors(res.items)).catch(fail),
    ]);
  }, [fail, server.state]);

  useEffect(() => { void loadCatalog(); }, [loadCatalog, epoch]);

  const onContentChanged = useCallback(async () => {
    await Promise.all([loadCatalog(), loadStatus(), loadSources()]);
  }, [loadCatalog, loadSources, loadStatus]);

  const goTo = useCallback((target: OnboardingStepId) => {
    if (importing) return;
    setStep(target);
    setVisited(prevSet => {
      const copy = new Set(prevSet);
      copy.add(activeStep);
      copy.add(target);
      return copy;
    });
    onPersist({ status: 'in_progress', step: target });
  }, [activeStep, importing, onPersist]);

  const toggleSocial = useCallback((network: OnboardingSocial) => {
    const has = selectedSocial.includes(network);
    const updated = has
      ? selectedSocial.filter(id => id !== network)
      : ONBOARDING_SOCIAL_ORDER.filter(id => id === network || selectedSocial.includes(id));
    setSelectedSocial(updated);
    onPersist({ status: 'in_progress', selectedSocial: updated });
  }, [onPersist, selectedSocial]);

  const openCitedItem = useCallback((item: Item) => {
    onSetAside({ hash: `source/${encodeURIComponent(item.sourceId)}`, item: item.id });
  }, [onSetAside]);
  const setAsideHere = useCallback(() => onSetAside(), [onSetAside]);

  const websitesCount = sources.filter(s => s.connectorId === 'rss').length;
  const podcastsCount = sources.filter(s => s.connectorId === 'podcast').length;
  const youtubeCount = sources.filter(s => s.connectorId === 'youtube').length;
  const socialCount = sources.filter(s => s.connectorId === 'x' || s.connectorId === 'bluesky' || s.connectorId === 'mastodon').length;
  const stepIndex = steps.findIndex(entry => entry.id === activeStep);

  const continueLabel = activeStep === 'launch'
    ? (homeFrame?.available ? 'Open Home' : 'Open Today')
    : activeStep === 'agent' && !agentReady
      ? 'Continue without an agent'
      : 'Continue';

  return (
    <div className="sheet-backdrop settings-backdrop onboarding-backdrop" role="presentation">
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="sheet settings-modal onboarding-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <aside className="settings-nav onboarding-nav" aria-label="Setup steps">
          <div className="settings-nav-head">
            <h1 id={titleId}>fn internet</h1>
            <p className="hint onboarding-nav-sub">Library setup</p>
          </div>

          <div className="settings-nav-scroll">
            <div className="settings-nav-group">
              <p className="settings-nav-label">Steps</p>
              {steps.map((entry, idx) => {
                const isCurrent = entry.id === activeStep;
                const isDone = !isCurrent && idx < stepIndex && visited.has(entry.id);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className={`settings-nav-item${isCurrent ? ' is-active' : ''}`}
                    aria-current={isCurrent ? 'step' : undefined}
                    disabled={importing && !isCurrent}
                    onClick={() => goTo(entry.id)}
                  >
                    <span className="settings-nav-icon" aria-hidden="true">
                      {isDone ? <Check size={14} className="onboarding-step-done" /> : stepIcon(entry.id)}
                    </span>
                    <span className="settings-nav-text">{entry.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="onboarding-rail-foot">
            <div className="onboarding-tally" aria-live="polite">
              <p className="settings-nav-label">In your library</p>
              <p className="hint">
                {sources.length === 0
                  ? 'No sources added yet'
                  : [
                      websitesCount ? plural(websitesCount, 'website') : null,
                      podcastsCount ? plural(podcastsCount, 'podcast') : null,
                      youtubeCount ? plural(youtubeCount, 'channel') : null,
                      socialCount ? plural(socialCount, 'social account') : null,
                    ].filter(Boolean).join(' · ')}
              </p>
            </div>
            <button type="button" className="text-btn onboarding-skip-all" disabled={importing} onClick={onSkip}>
              Skip setup
            </button>
          </div>
        </aside>

        <div className="settings-pane">
          <header className="settings-pane-head">
            <div className="settings-pane-title">
              <h2>{activeMeta.label}</h2>
              <p>{activeMeta.description}</p>
            </div>
            <span className="hint onboarding-step-counter">
              Step {stepIndex + 1} of {steps.length}
            </span>
          </header>

          <div ref={bodyRef} className={`settings-pane-body${activeStep === 'agent-chat' ? ' is-chat' : ''}`}>
            {activeStep === 'agent' && (
              <AgentStep
                agentStatus={agentStatus}
                onSuspendToSettings={onSuspendToSettings}
              />
            )}
            {activeStep === 'websites' && (
              <WebsitesStep catalog={catalog} connectors={connectors} onChanged={onContentChanged} onImporting={setImporting} />
            )}
            {activeStep === 'podcasts' && (
              <PodcastsStep catalog={catalog} connectors={connectors} onChanged={onContentChanged} onImporting={setImporting} />
            )}
            {activeStep === 'youtube' && (
              <YouTubeStep
                catalog={catalog}
                connectors={connectors}
                onChanged={onContentChanged}
                onSuspendToSettings={onSuspendToSettings}
              />
            )}
            {activeStep === 'social-pick' && (
              <SocialPickStep selected={selectedSocial} onToggle={toggleSocial} />
            )}
            {activeStep === 'social-bluesky' && (
              <SocialNetworkStep network="bluesky" onSuspendToSettings={onSuspendToSettings} onSetAside={setAsideHere} />
            )}
            {activeStep === 'social-mastodon' && (
              <SocialNetworkStep network="mastodon" onSuspendToSettings={onSuspendToSettings} onSetAside={setAsideHere} />
            )}
            {activeStep === 'social-x' && (
              <SocialNetworkStep network="x" onSuspendToSettings={onSuspendToSettings} onSetAside={setAsideHere} />
            )}
            {activeStep === 'agent-chat' && (
              <AgentChatStep agentStatus={agentStatus} catalog={catalog} onOpenItem={openCitedItem} />
            )}
            {activeStep === 'launch' && (
              <LaunchStep agentStatus={agentStatus} />
            )}
          </div>

          <footer className="onboarding-foot">
            <div>
              {prev && (
                <button type="button" className="btn" disabled={importing} onClick={() => goTo(prev)}>
                  <ArrowLeft size={14} />Back
                </button>
              )}
            </div>
            {importing && <p className="hint onboarding-foot-note" role="status">Importing. Wait for it to finish, or stop it.</p>}
            <div className="onboarding-foot-right">
              {next && (
                <button type="button" className="btn" disabled={importing} onClick={() => goTo(next)}>
                  Skip step
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                disabled={importing}
                onClick={() => {
                  if (next) goTo(next);
                  else onComplete();
                }}
              >
                {continueLabel}
                {next && <ArrowRight size={14} />}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
