import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import {
  clampOnboardingStep, KIND_META, nextOnboardingStep, ONBOARDING_KIND_ORDER,
  onboardingSteps, prevOnboardingStep, type OnboardingPatch, type WizardOwnedSource, type WizardStepId,
} from '../lib/onboarding.ts';
import {
  collectTargets, loadOnboardingPicks, saveOnboardingPicks,
  type SetupSessionPicks, type WizardCollectTarget,
} from '../lib/setup-collect.ts';
import type { Catalog, ConnectorInfo, Item, OnboardingKind, OnboardingState, PublicSource } from '../lib/types.ts';
import { PickContentStep } from './onboarding/ContentSteps.tsx';
import { FinishStep } from './onboarding/FinishStep.tsx';
import { HelperStep } from './onboarding/HelperStep.tsx';
import { PeopleStep } from './onboarding/PeopleStep.tsx';
import { ServerStep } from './onboarding/ServerStep.tsx';
import { KindIcon, WelcomeIllustration, WizardIcon } from './onboarding/WizardIcons.tsx';

/**
 * Full-window first-run onboarding wizard.
 * Replaces the app shell until it finishes or is skipped. Persists step and chosen kinds to `library_settings`
 * via `PATCH /api/onboarding`. Only Skip setup and the Finish button end it.
 */
export function OnboardingModal({
  initialState,
  libraryId,
  onPersist,
  onComplete,
  onSetAside,
  onSkip,
}: {
  initialState: OnboardingState;
  /** Stable SQLite library identity (changes automatically on restore) used to scope persisted picks. */
  libraryId: string;
  onPersist(patch: OnboardingPatch): void;
  /** `collected` is false when any wizard pick has not yet succeeded, so `picks` carries only unresolved IDs. */
  onComplete(collected: boolean, picks: SetupSessionPicks): void;
  /** Sets setup aside, still in progress, and opens a cited item in the app. */
  onSetAside(destination?: { hash: string; item?: string }): void;
  onSkip(picks: SetupSessionPicks): void;
}) {
  const { epoch, fail, loadSources, loadStatus, server, sources, sourcesLoaded } = useApp();
  const agentStatus = useAgentStatus();
  const agentReady = agentStatus.available && agentStatus.runtimes.some(r => r.ready);
  const stageRef = useRef<HTMLElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const libraryKey = libraryId || server.dataDir || server.url || 'default';
  const libraryKeyRef = useRef(libraryKey);
  libraryKeyRef.current = libraryKey;

  // Persist the exact source IDs created during onboarding for this library across resumes and restarts,
  // instead of subtracting a session baseline (which could capture unrelated concurrent additions).
  const [wizardSourceIds, setWizardSourceIds] = useState<string[]>(() =>
    loadOnboardingPicks(typeof localStorage !== 'undefined' ? localStorage : null, libraryKey),
  );
  const wizardSourceIdsRef = useRef<string[]>(wizardSourceIds);
  wizardSourceIdsRef.current = wizardSourceIds;
  useEffect(() => {
    const next = loadOnboardingPicks(typeof localStorage !== 'undefined' ? localStorage : null, libraryKey);
    wizardSourceIdsRef.current = next;
    setWizardSourceIds(next);
  }, [libraryKey]);

  const addWizardSourceIds = useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    const next = [...new Set([...wizardSourceIdsRef.current, ...ids.filter(Boolean)])];
    wizardSourceIdsRef.current = next;
    saveOnboardingPicks(typeof localStorage !== 'undefined' ? localStorage : null, libraryKeyRef.current, next);
    setWizardSourceIds(next);
  }, []);

  const removeWizardSourceId = useCallback((sourceId: string) => {
    const next = wizardSourceIdsRef.current.filter(id => id !== sourceId);
    if (next.length === wizardSourceIdsRef.current.length) return;
    wizardSourceIdsRef.current = next;
    saveOnboardingPicks(typeof localStorage !== 'undefined' ? localStorage : null, libraryKeyRef.current, next);
    setWizardSourceIds(next);
  }, []);

  const [selectedKinds, setSelectedKinds] = useState<OnboardingKind[]>(initialState.selectedKinds ?? []);
  const [step, setStep] = useState<WizardStepId>(() =>
    clampOnboardingStep(initialState.step, { selectedKinds: initialState.selectedKinds ?? [] }),
  );
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  // Count every in-flight addition/removal/import across wizard steps so Skip/Continue cannot outrace pending writes.
  const [pendingOps, setPendingOps] = useState(0);
  const onPendingChange = useCallback((delta: 1 | -1) => {
    setPendingOps(count => Math.max(0, count + delta));
  }, []);

  // Tracks catalog tiles created in this wizard session (entryId -> { id, createdAt }) so tapping again only undoes that exact creation event.
  const [wizardCatalogSources, setWizardCatalogSources] = useState<Record<string, WizardOwnedSource>>({});
  const [blueskyCount, setBlueskyCount] = useState(0);
  const [mastodonCount, setMastodonCount] = useState(0);

  // Frozen snapshot of targets collected on the Finish screen, and whether every target genuinely succeeded.
  const [finishTargets, setFinishTargets] = useState<WizardCollectTarget[]>([]);
  const [finishReady, setFinishReady] = useState(false);
  const [finishDone, setFinishDone] = useState(false);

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

  const wizardIdSet = useMemo(() => new Set(wizardSourceIds), [wizardSourceIds]);

  // Sources explicitly created during this onboarding flow, never pre-existing or concurrent sources and never X.
  const addedSources = useMemo(
    () => sources.filter(source =>
      source.enabled
      && wizardIdSet.has(source.id)
      && (source.connectorId === 'rss' || source.connectorId === 'podcast' || source.connectorId === 'youtube' || source.connectorId === 'bluesky' || source.connectorId === 'mastodon'),
    ),
    [sources, wizardIdSet],
  );

  const buildFinishTargets = useCallback((): WizardCollectTarget[] => {
    const picked = new Set(wizardSourceIdsRef.current);
    return collectTargets(sources, source => picked.has(source.id));
  }, [sources]);

  const sessionPicks = useCallback((): SetupSessionPicks => ({
    sourceIds: [...wizardSourceIdsRef.current],
  }), []);

  // If resuming directly on 'finish' (or arriving before sources finish loading), wait until the source list
  // has loaded before freezing Finish targets.
  const initializedFinishRef = useRef(false);
  useEffect(() => {
    if (activeStep === 'finish' && !initializedFinishRef.current && sourcesLoaded) {
      initializedFinishRef.current = true;
      const targets = buildFinishTargets();
      setFinishTargets(targets);
      setFinishReady(true);
      setFinishDone(targets.length === 0);
    }
  }, [activeStep, buildFinishTargets, sourcesLoaded]);

  const busyWizard = pendingOps > 0;

  const goTo = useCallback((target: WizardStepId) => {
    if (busyWizard) return;
    if (target === 'finish') {
      if (sourcesLoaded) {
        initializedFinishRef.current = true;
        const targets = buildFinishTargets();
        setFinishTargets(targets);
        setFinishReady(true);
        setFinishDone(targets.length === 0);
      } else {
        initializedFinishRef.current = false;
        setFinishReady(false);
        setFinishDone(false);
      }
    }
    setStep(target);
    onPersist({ status: 'in_progress', step: target });
  }, [buildFinishTargets, busyWizard, onPersist, sourcesLoaded]);

  const toggleKind = useCallback((kind: OnboardingKind) => {
    const has = selectedKinds.includes(kind);
    const updated = has
      ? selectedKinds.filter(item => item !== kind)
      : ONBOARDING_KIND_ORDER.filter(item => item === kind || selectedKinds.includes(item));
    setSelectedKinds(updated);
    onPersist({ status: 'in_progress', selectedKinds: updated });
  }, [onPersist, selectedKinds]);

  const handleCatalogAdded = useCallback((entryId: string, source: PublicSource) => {
    setWizardCatalogSources(current => ({ ...current, [entryId]: { id: source.id, createdAt: source.createdAt } }));
    addWizardSourceIds([source.id]);
  }, [addWizardSourceIds]);

  const handleCatalogRemoved = useCallback((entryId: string, sourceId: string) => {
    setWizardCatalogSources(current => {
      const copy = { ...current };
      delete copy[entryId];
      return copy;
    });
    removeWizardSourceId(sourceId);
  }, [removeWizardSourceId]);

  const handleBlueskyAdded = useCallback((sourceIds: readonly string[], count: number) => {
    addWizardSourceIds(sourceIds);
    setBlueskyCount(count);
  }, [addWizardSourceIds]);

  const handleMastodonStarted = useCallback((sourceIds: readonly string[], count: number) => {
    addWizardSourceIds(sourceIds);
    setMastodonCount(count);
  }, [addWizardSourceIds]);

  const openCitedItem = useCallback((item: Item) => {
    onSetAside({ hash: `source/${encodeURIComponent(item.sourceId)}`, item: item.id });
  }, [onSetAside]);

  const blueskyWizardCount = addedSources.filter(source => source.connectorId === 'bluesky').length;
  const mastodonWizardCount = addedSources.filter(source => source.connectorId === 'mastodon').length;
  const counts: Record<OnboardingKind, number> = {
    websites: addedSources.filter(s => s.connectorId === 'rss').length,
    podcasts: addedSources.filter(s => s.connectorId === 'podcast').length,
    youtube: addedSources.filter(s => s.connectorId === 'youtube').length,
    people: Math.max(blueskyCount, blueskyWizardCount) + Math.max(mastodonCount, mastodonWizardCount),
  };

  const stepIndex = steps.indexOf(activeStep);
  const numbered = steps.slice(1);
  const solo = activeStep === 'welcome';

  const tallyText = ONBOARDING_KIND_ORDER
    .filter(kind => counts[kind] > 0)
    .map(kind => plural(counts[kind], KIND_META[kind].one, KIND_META[kind].many))
    .join(' · ');

  const allPicksResolved = finishDone && wizardSourceIds.length === 0;

  // The server step's switch restarts the server, and collecting needs it back.
  const serverAway = activeStep === 'server' && server.state !== 'running';

  const primaryLabel = (() => {
    if (serverAway && server.state === 'starting') return 'Restarting…';
    if (activeStep === 'welcome') return 'Start';
    if (activeStep === 'choose' || activeStep === 'server') return 'Continue';
    if (activeStep === 'helper') return agentReady ? 'Continue' : 'Skip for now';
    if (activeStep === 'finish') {
      if (!finishReady) return 'Open now';
      if (finishTargets.length === 0 && wizardSourceIds.length === 0) return 'Open the app';
      return allPicksResolved ? 'Start reading' : 'Open now';
    }
    const kindCount = counts[activeStep];
    return kindCount > 0
      ? `Continue with ${plural(kindCount, KIND_META[activeStep].one, KIND_META[activeStep].many)}`
      : 'Skip for now';
  })();

  const primaryDisabled = busyWizard || serverAway || (activeStep === 'choose' && selectedKinds.length === 0) || (activeStep === 'finish' && !finishReady);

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
            <button type="button" className="wiz-skip" disabled={busyWizard} onClick={() => onSkip(sessionPicks())}>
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
            onSourcesAdded={addWizardSourceIds}
            onSourceRemoved={removeWizardSourceId}
            onChanged={onContentChanged}
            onPendingChange={onPendingChange}
          />
        )}

        {activeStep === 'people' && (
          <PeopleStep
            blueskyCount={Math.max(blueskyCount, blueskyWizardCount)}
            mastodonCount={Math.max(mastodonCount, mastodonWizardCount)}
            onBlueskyAdded={handleBlueskyAdded}
            onMastodonStarted={handleMastodonStarted}
            onPendingChange={onPendingChange}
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

        {activeStep === 'server' && <ServerStep />}

        {activeStep === 'finish' && (
          finishReady
            ? <FinishStep targets={finishTargets} onSourceResolved={removeWizardSourceId} onStatusChange={setFinishDone} />
            : (
              <div className="wiz-col">
                <h1>Getting your first posts</h1>
                <p className="wiz-lede">Loading your selections…</p>
              </div>
            )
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
                    disabled={busyWizard}
                    onClick={() => goTo(prev)}
                  >
                    <WizardIcon name="back" size={15} />
                    Back
                  </button>
                )}
              </div>
              <div className="wiz-tally" aria-live="polite">
                {busyWizard ? 'Saving your selection…' : stepIndex > 1 ? tallyText : ''}
              </div>
            </>
          )}
          <button
            type="button"
            className="wiz-btn is-primary"
            disabled={primaryDisabled}
            onClick={() => {
              if (next) goTo(next);
              else {
                const remaining = sessionPicks();
                onComplete(finishDone && remaining.sourceIds.length === 0, remaining);
              }
            }}
          >
            {serverAway && server.state === 'starting' && <span className="spinner" aria-hidden="true" />}{primaryLabel}
          </button>
        </div>
      </footer>
    </div>
  );
}
