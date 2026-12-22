import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import {
  clampOnboardingStep, KIND_META, nextOnboardingStep, ONBOARDING_KIND_ORDER,
  onboardingSteps, prevOnboardingStep, type OnboardingPatch, type WizardStepId,
} from '../lib/onboarding.ts';
import type { Catalog, ConnectorInfo, Item, OnboardingKind, OnboardingState, PublicSource } from '../lib/types.ts';
import { PickContentStep } from './onboarding/ContentSteps.tsx';
import { FinishStep, type WizardCollectTarget } from './onboarding/FinishStep.tsx';
import { HelperStep } from './onboarding/HelperStep.tsx';
import { PeopleStep } from './onboarding/PeopleStep.tsx';
import { KindIcon, WelcomeIllustration, WizardIcon } from './onboarding/WizardIcons.tsx';

/**
 * Full-window first-run onboarding wizard.
 * Replaces the app shell until it finishes or is skipped. Persists step and chosen kinds to `library_settings`
 * via `PATCH /api/onboarding`. Only Skip setup and the Finish button end it.
 */
export function OnboardingModal({
  initialState,
  onPersist,
  onComplete,
  onSetAside,
  onSkip,
}: {
  initialState: OnboardingState;
  onPersist(patch: OnboardingPatch): void;
  onComplete(): void;
  /** Sets setup aside, still in progress, and opens a cited item in the app. */
  onSetAside(destination?: { hash: string; item?: string }): void;
  onSkip(): void;
}) {
  const { epoch, fail, loadSources, loadStatus, server, sources } = useApp();
  const agentStatus = useAgentStatus();
  const agentReady = agentStatus.available && agentStatus.runtimes.some(r => r.ready);
  const stageRef = useRef<HTMLElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Persist baseline source IDs across wizard resumes in this browser session so opening Settings/Connections
  // or navigating away mid-wizard never forgets sources added earlier in the same setup flow.
  const baselineSourceIdsRef = useRef<ReadonlySet<string>>((() => {
    const key = 'fn.onboarding.baselineIds';
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return new Set(parsed.filter((v): v is string => typeof v === 'string'));
      }
      const ids = sources.map(source => source.id);
      sessionStorage.setItem(key, JSON.stringify(ids));
      return new Set(ids);
    } catch {
      return new Set(sources.map(source => source.id));
    }
  })());

  const [selectedKinds, setSelectedKinds] = useState<OnboardingKind[]>(initialState.selectedKinds ?? []);
  const [step, setStep] = useState<WizardStepId>(() =>
    clampOnboardingStep(initialState.step, { selectedKinds: initialState.selectedKinds ?? [] }),
  );
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [importing, setImporting] = useState(false);

  // Tracks catalog tiles toggled in this wizard session (entryId -> sourceId) so tapping again undoes them.
  const [wizardCatalogSources, setWizardCatalogSources] = useState<Record<string, string>>({});
  const [blueskyCount, setBlueskyCount] = useState(0);
  const [mastodonCount, setMastodonCount] = useState(0);

  // Frozen snapshot of targets collected on the Finish screen, and whether Finish is done collecting.
  const [finishTargets, setFinishTargets] = useState<WizardCollectTarget[]>([]);
  const [finishDone, setFinishDone] = useState(true);

  const initialKindsKey = (initialState.selectedKinds ?? []).join(',');
  useEffect(() => {
    setSelectedKinds(initialState.selectedKinds ?? []);
  }, [initialKindsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const flowContext = useMemo(() => ({ selectedKinds }), [selectedKinds]);
  const steps = useMemo(() => onboardingSteps(flowContext), [flowContext]);
  const activeStep = clampOnboardingStep(step, flowContext);
  const prev = prevOnboardingStep(activeStep, flowContext);
  const next = nextOnboardingStep(activeStep, flowContext);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  // Mark onboarding in_progress once opened so adding sources mid-flow keeps setup open.
  const markedStarted = useRef(false);
  useEffect(() => {
    if (markedStarted.current) return;
    markedStarted.current = true;
    if (initialState.status !== 'in_progress') {
      onPersist({ status: 'in_progress', step: activeStep });
    }
  }, [activeStep, initialState.status, onPersist]);

  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0 });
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

  // Sources added during this wizard session (or never collected yet after a restart), never X.
  const addedSources = useMemo(
    () => sources.filter(source =>
      source.enabled
      && (!baselineSourceIdsRef.current.has(source.id) || source.lastSyncedAt === null)
      && (source.connectorId === 'rss' || source.connectorId === 'podcast' || source.connectorId === 'youtube'),
    ),
    [sources],
  );

  const buildFinishTargets = useCallback((): WizardCollectTarget[] => {
    const targets: WizardCollectTarget[] = addedSources.map(source => ({
      id: `source:${source.id}`,
      kind: 'source',
      sourceId: source.id,
      name: source.name,
    }));
    const uncollectedBluesky = sources.filter(source => source.connectorId === 'bluesky' && source.enabled && (!baselineSourceIdsRef.current.has(source.id) || source.lastSyncedAt === null)).length;
    const uncollectedMastodon = sources.filter(source => source.connectorId === 'mastodon' && source.enabled && (!baselineSourceIdsRef.current.has(source.id) || source.lastSyncedAt === null)).length;
    const bskyTotal = Math.max(blueskyCount, uncollectedBluesky);
    const mastoTotal = Math.max(mastodonCount, uncollectedMastodon);
    if (bskyTotal > 0) {
      targets.push({
        id: 'section:bluesky',
        kind: 'section',
        section: 'bluesky',
        name: `${plural(bskyTotal, 'person', 'people')} on Bluesky`,
      });
    }
    if (mastoTotal > 0) {
      targets.push({
        id: 'section:mastodon',
        kind: 'section',
        section: 'mastodon',
        name: `${plural(mastoTotal, 'person', 'people')} on Mastodon`,
      });
    }
    return targets;
  }, [addedSources, blueskyCount, mastodonCount, sources]);

  // If resuming directly on 'finish', freeze targets once.
  const initializedFinishRef = useRef(false);
  useEffect(() => {
    if (activeStep === 'finish' && !initializedFinishRef.current) {
      initializedFinishRef.current = true;
      const targets = buildFinishTargets();
      setFinishTargets(targets);
      setFinishDone(targets.length === 0);
    }
  }, [activeStep, buildFinishTargets]);

  const goTo = useCallback((target: WizardStepId) => {
    if (importing) return;
    if (target === 'finish') {
      initializedFinishRef.current = true;
      const targets = buildFinishTargets();
      setFinishTargets(targets);
      setFinishDone(targets.length === 0);
    }
    setStep(target);
    onPersist({ status: 'in_progress', step: target });
  }, [buildFinishTargets, importing, onPersist]);

  const toggleKind = useCallback((kind: OnboardingKind) => {
    const has = selectedKinds.includes(kind);
    const updated = has
      ? selectedKinds.filter(item => item !== kind)
      : ONBOARDING_KIND_ORDER.filter(item => item === kind || selectedKinds.includes(item));
    setSelectedKinds(updated);
    onPersist({ status: 'in_progress', selectedKinds: updated });
  }, [onPersist, selectedKinds]);

  const handleCatalogAdded = useCallback((entryId: string, source: PublicSource) => {
    setWizardCatalogSources(current => ({ ...current, [entryId]: source.id }));
  }, []);

  const handleCatalogRemoved = useCallback((entryId: string) => {
    setWizardCatalogSources(current => {
      const copy = { ...current };
      delete copy[entryId];
      return copy;
    });
  }, []);

  const openCitedItem = useCallback((item: Item) => {
    onSetAside({ hash: `source/${encodeURIComponent(item.sourceId)}`, item: item.id });
  }, [onSetAside]);

  const counts: Record<OnboardingKind, number> = {
    websites: addedSources.filter(s => s.connectorId === 'rss').length,
    podcasts: addedSources.filter(s => s.connectorId === 'podcast').length,
    youtube: addedSources.filter(s => s.connectorId === 'youtube').length,
    people: blueskyCount + mastodonCount,
  };

  const stepIndex = steps.indexOf(activeStep);
  const numbered = steps.slice(1);
  const solo = activeStep === 'welcome';

  const tallyText = ONBOARDING_KIND_ORDER
    .filter(kind => counts[kind] > 0)
    .map(kind => plural(counts[kind], KIND_META[kind].one, KIND_META[kind].many))
    .join(' · ');

  const primaryLabel = (() => {
    if (activeStep === 'welcome') return 'Start';
    if (activeStep === 'choose') return 'Continue';
    if (activeStep === 'helper') return agentReady ? 'Continue' : 'Skip for now';
    if (activeStep === 'finish') {
      if (finishTargets.length === 0) return 'Open the app';
      return finishDone ? 'Start reading' : 'Open now';
    }
    const kindCount = counts[activeStep];
    return kindCount > 0
      ? `Continue with ${plural(kindCount, KIND_META[activeStep].one, KIND_META[activeStep].many)}`
      : 'Skip for now';
  })();

  const primaryDisabled = importing || (activeStep === 'choose' && selectedKinds.length === 0);

  return (
    <div ref={rootRef} tabIndex={-1} className="wiz" role="region" aria-label="fn internet setup">
      <header className="wiz-top" data-tauri-drag-region>
        <div className="wiz-brand">fn internet</div>
        <div className="wiz-progress">
          {stepIndex >= 1 && (
            <>
              <span className="wiz-segs" aria-hidden="true">
                {numbered.map((id, at) => (
                  <i key={id} className={at < stepIndex ? 'is-on' : undefined} />
                ))}
              </span>
              {stepIndex > 1 && (
                <span className="wiz-count">Step {stepIndex} of {numbered.length}</span>
              )}
            </>
          )}
        </div>
        <div className="wiz-top-right">
          {activeStep !== 'finish' && (
            <button type="button" className="wiz-skip" disabled={importing} onClick={onSkip}>
              Skip setup
            </button>
          )}
        </div>
      </header>

      <main ref={stageRef} className="wiz-stage">
        {activeStep === 'welcome' && (
          <div className="wiz-col">
            <WelcomeIllustration />
            <h1>Welcome to fn internet</h1>
            <p className="wiz-lede">
              Choose the websites, podcasts, and channels you like. New things from them show up here, in one place.
            </p>
            <p className="wiz-fine">About two minutes. You can skip any step.</p>
          </div>
        )}

        {activeStep === 'choose' && (
          <div className="wiz-col">
            <h1>What do you want to follow?</h1>
            <p className="wiz-lede">Pick as many as you like. You can add more later.</p>
            <div className="wiz-kinds">
              {ONBOARDING_KIND_ORDER.map(kind => {
                const pressed = selectedKinds.includes(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    className="wiz-kind"
                    aria-pressed={pressed}
                    onClick={() => toggleKind(kind)}
                  >
                    <span className="wiz-badge"><KindIcon kind={kind} size={26} /></span>
                    <span>
                      <strong>{KIND_META[kind].name}</strong>
                      <small>{KIND_META[kind].sub}</small>
                    </span>
                    <span className="wiz-tick">
                      <WizardIcon name="check" size={14} />
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {(activeStep === 'websites' || activeStep === 'podcasts' || activeStep === 'youtube') && (
          <PickContentStep
            kind={activeStep}
            catalog={catalog}
            connectors={connectors}
            wizardCatalogSources={wizardCatalogSources}
            onCatalogAdded={handleCatalogAdded}
            onCatalogRemoved={handleCatalogRemoved}
            onChanged={onContentChanged}
            onImporting={setImporting}
          />
        )}

        {activeStep === 'people' && (
          <PeopleStep
            blueskyCount={blueskyCount}
            mastodonCount={mastodonCount}
            onBlueskyAdded={setBlueskyCount}
            onMastodonStarted={setMastodonCount}
          />
        )}

        {activeStep === 'helper' && (
          <HelperStep
            agentStatus={agentStatus}
            catalog={catalog}
            onOpenItem={openCitedItem}
            onChanged={onContentChanged}
          />
        )}

        {activeStep === 'finish' && (
          <FinishStep targets={finishTargets} onStatusChange={setFinishDone} />
        )}
      </main>

      <footer className="wiz-bottom">
        <div className={`wiz-bottom-in${solo ? ' is-solo' : ''}`}>
          {!solo && (
            <>
              <div className="wiz-back-slot">
                {prev && activeStep !== 'finish' && (
                  <button
                    type="button"
                    className="wiz-btn is-ghost"
                    disabled={importing}
                    onClick={() => goTo(prev)}
                  >
                    <WizardIcon name="back" size={15} />
                    Back
                  </button>
                )}
              </div>
              <div className="wiz-tally" aria-live="polite">
                {importing ? 'Importing. Wait for it to finish, or stop it.' : stepIndex > 1 ? tallyText : ''}
              </div>
            </>
          )}
          <button
            type="button"
            className="wiz-btn is-primary"
            disabled={primaryDisabled}
            onClick={() => {
              if (next) goTo(next);
              else onComplete();
            }}
          >
            {primaryLabel}
          </button>
        </div>
      </footer>
    </div>
  );
}
