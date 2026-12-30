import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AArrowUp, AppWindow, Archive, BookOpenText, AudioLines, CircleStop, Clock, DatabaseBackup, Download, Eye, FileCode2, FileText, Folder, FolderOpen, Globe, Moon, Sun, Trash2, Type as TypeIcon, Hash, History, Info, Layers, Link2, Minus, PenLine, Plug, Plus, Power, QrCode as QrIcon, RefreshCw, RotateCw, Rss, ScrollText, Share2, Shield, ShieldCheck, SunMoon } from 'lucide-react';
import { agentApi, refreshAgentStatus } from '../lib/agent.ts';
import { api, apiBase } from '../lib/api.ts';
import { groupRules, type GroupRule } from '../lib/group-rules.ts';
import { useApp, useTask } from '../lib/context.ts';
import { keysRow, moveKeysCommand, PLAIN_FILES_WARNING } from '../lib/keys.ts';
import { moment, plural, sizeText } from '../lib/format.ts';
import { inApp, native } from '../lib/native.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import { tailnetConflict } from '../lib/tailnet.ts';
import { onThemeChange, storedTheme, type Theme } from '../lib/theme.ts';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES, chooseTextSize, onTextSize, stepTextSize, textSize, type TextSize } from '../lib/text-size.ts';
import { chooseReadingMode, onReadingModeChange, readingModeOn } from '../lib/reading-mode.ts';
import type { AgentSharing, AgentWebSearchSettings, BackupFile, BackupSettings, DevicePairing, Devices, HostSettings, QrLoginStart, RetentionStatus, Schedules, ServerInfo, SignInRequest, TailscaleStatus, TranscriptionTools, UpdateState } from '../lib/types.ts';
import { AgentClisPanel, ApiProvidersPanel, LocalModelPanel } from '../components/AgentProviders.tsx';
import { APPROVE_HINT } from '../components/DeviceSignIn.tsx';
import { HomeThemes } from '../components/HomeThemes.tsx';
import { FontTiles, PaletteTiles, ThemeTiles } from '../components/Appearance.tsx';
import { KeepEditor } from '../components/KeepEditor.tsx';
import { PodcastLibrarySettings } from '../components/PodcastLibrary.tsx';
import { ReadAloudSettings } from '../components/ReadAloudSettings.tsx';
import { backupKind, ConfirmRestore, OlderBackupsRow, rememberRestored, RestoreList } from '../components/RestoreBackup.tsx';
import { QrCode } from '../components/QrCode.tsx';
import { ScheduleEditor } from '../components/ScheduleEditor.tsx';
import { ActionRow, DisclosureRow, Folded, LinkRow, Row, Section, StatusRow, type RowIcon } from '../components/form.tsx';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from '../components/glyphs.tsx';
import { CopyValue, ExternalLink, Field, Switch } from '../components/ui.tsx';
import { ChildList, CollectNow, Latest, SectionKeep, SectionOverview, SectionRefresh } from './ConnectionDetail.tsx';

function uptimeLabel(startedAt?: string): string | null {
  if (!startedAt) return null;
  const elapsed = Math.max(0, Date.now() - Date.parse(startedAt));
  if (!Number.isFinite(elapsed)) return null;
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'just started';
  if (minutes < 60) return `up ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `up ${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `up ${days}d ${hours % 24}h`;
}

export interface HostState {
  settings: HostSettings | null;
  setSettings(next: HostSettings): void;
  info: ServerInfo | null;
  autostart: boolean;
  setAutostart(next: boolean): void;
  theme: Theme;
}

export function GeneralPane({ host }: { host: HostState }) {
  const { openOnboarding } = useApp();
  const [size, setSize] = useState<TextSize>(textSize);
  useEffect(() => onTextSize(setSize), []);
  const [readingMode, setReadingMode] = useState(readingModeOn);
  useEffect(() => onReadingModeChange(setReadingMode), []);
  const [busy, run] = useTask();
  return (
    <div className="settings-embedded">
      <Section id="settings-appearance" title="Theme">
        <Row label="Appearance" icon={SunMoon} hint="Auto follows your system between light and dark.">
          <ThemeTiles />
        </Row>
      </Section>
      <Section id="settings-colors" title="Color theme" footer="Changes the backgrounds and accent color around Home. Text keeps its own colors, and Home keeps the colors of its design.">
        <Row label="Light" icon={Sun}><PaletteTiles mode="light" /></Row>
        <Row label="Dark" icon={Moon}><PaletteTiles mode="dark" /></Row>
      </Section>
      <Section id="settings-text" title="Text">
        <Row label="Font" icon={TypeIcon} hint="Uses fonts already on this computer.">
          <FontTiles />
        </Row>
        {inApp && (
          <Row label="Text size" icon={AArrowUp} hint="Makes everything in the window larger or smaller. ⌘+ and ⌘− do the same from anywhere.">
            <div className="stepper" role="group" aria-label="Text size">
              {size !== DEFAULT_TEXT_SIZE && <button type="button" className="text-btn" onClick={() => chooseTextSize(DEFAULT_TEXT_SIZE)}>Reset</button>}
              <button type="button" className="icon-btn" aria-label="Smaller text" title="Smaller (⌘−)" disabled={size === TEXT_SIZES[0]} onClick={() => chooseTextSize(stepTextSize(size, -1))}><Minus size={15} /></button>
              <output aria-live="polite">{size}%</output>
              <button type="button" className="icon-btn" aria-label="Larger text" title="Larger (⌘+)" disabled={size === TEXT_SIZES[TEXT_SIZES.length - 1]} onClick={() => chooseTextSize(stepTextSize(size, 1))}><Plus size={15} /></button>
            </div>
          </Row>
        )}
      </Section>
      {inApp && (
        <Section id="settings-pages" title="Pages">
          <Switch icon={BookOpenText} label="Open pages in reading mode" hint="Shows the article on a page without ads, menus, or the rest of the page, in your font, colors, and text size. A page with no article opens as it is. The book button on the page's bar switches between the two." checked={readingMode} onChange={chooseReadingMode} />
        </Section>
      )}
      <div id="settings-read-aloud">
        <ReadAloudSettings />
      </div>
      <Section id="settings-general" title={host.settings ? 'Startup' : undefined}>
        {host.settings && (
          <Switch icon={Power} label="Open at login" hint="Starts in the background after you log in, so your other devices can reach the library." checked={host.autostart} disabled={busy}
            onChange={next => void run(async () => { host.setAutostart(await native.setAutostart(next)); })} />
        )}
        {host.settings && (
          <Switch icon={AppWindow} label="Keep running when the window closes" hint="The server stays available. Quit from the menu bar or system tray." checked={host.settings.keepRunning} disabled={busy}
            onChange={next => void run(async () => host.setSettings(await native.updateSettings({ keepRunning: next })))} />
        )}
      </Section>
      <Section id="settings-setup" title="Setup guide" footer="Walk through choosing sections, OPML and YouTube imports, social accounts, and connecting an agent again.">
        <ActionRow onClick={openOnboarding}>Run setup guide</ActionRow>
      </Section>
    </div>
  );
}

export function HomePane({ theme }: { theme: Theme }) {
  const { homeFrame } = useApp();
  return (
    <div className="settings-embedded">
      {!homeFrame?.available ? (
        <Section>
          <p className="hint">{homeFrame === null ? 'Checking Home availability…' : 'Home is currently available on macOS.'}</p>
        </Section>
      ) : (
        <HomeThemes appearance={theme} />
      )}
    </div>
  );
}

/** Local transcription & audio tools (FFmpeg, ffprobe, whisper-cli, Whisper models), living right beside podcast settings. */
function PodcastToolsSection({ settings, onSettings }: { settings: HostSettings; onSettings(next: HostSettings): void }) {
  const [draft, setDraft] = useState(settings.podcastTools);
  const [tools, setTools] = useState<TranscriptionTools | null>(null);
  const [busy, run] = useTask();
  const { announce, fail, epoch, server } = useApp();
  useEffect(() => { setDraft(settings.podcastTools); }, [settings.podcastTools]);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<TranscriptionTools>('/podcast-tools').then(next => { if (active) setTools(next); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [fail, epoch, server.state, settings.podcastTools]);
  const found = (path: string | null, install: string) => path ? <code>{path}</code> : <>Not found. Install it with <code>{install}</code>, then reopen Settings.</>;
  const [downloading, setDownloading] = useState<string | null>(null);
  const download = (id: string) => run(async () => {
    setDownloading(id);
    try {
      await agentApi('/podcast-tools/models/download', { method: 'POST', body: { id } });
      setTools(await api<TranscriptionTools>('/podcast-tools'));
      announce('Model verified and ready to choose.');
    } finally { setDownloading(null); }
  });
  const chosen = draft.model ?? '';
  const listed = tools?.models.some(model => model.path === chosen) ?? false;
  const state = !tools ? undefined : tools.chosenModel && !tools.model ? 'Model missing' : tools.ffmpeg && tools.whisper && tools.model ? 'Ready' : 'Not set up';
  return (
    <Section id="settings-podcasts-tools">
      <DisclosureRow summary={<Folded title="Local transcription & audio tools" hint="FFmpeg and whisper-cli, for transcripts made on this computer and shorter silences." detail={state} />}>
        <form className="form-sub" onSubmit={event => {
          event.preventDefault();
          void run(async () => { onSettings(await native.updateSettings({ podcastTools: draft })); announce('Tools saved. The local server is restarting.'); });
        }}>
          <StatusRow state={tools?.ffmpeg ? 'on' : 'off'} hint={tools ? found(tools.ffmpeg, 'brew install ffmpeg') : 'Checking…'}>FFmpeg, for transcription and silence shortening</StatusRow>
          <StatusRow state={tools?.ffprobe ? 'on' : 'off'} hint={tools ? found(tools.ffprobe, 'brew install ffmpeg') : 'Checking…'}>ffprobe, for embedded chapters</StatusRow>
          <StatusRow state={tools?.whisper ? 'on' : 'off'} hint={tools ? found(tools.whisper, 'brew install whisper-cpp') : 'Checking…'}>whisper-cli, for transcription</StatusRow>
          <StatusRow state={tools?.model ? 'on' : tools?.chosenModel ? 'problem' : 'off'} hint={tools ? tools.model ? <code>{tools.model}</code> : tools.chosenModel ? 'The chosen model file is missing.' : 'No model chosen yet.' : 'Checking…'}>Whisper model</StatusRow>
          {tools && tools.models.length > 0 && (
            <Field id="podcast-model-choice" label="Model" hint={`Found in ${tools.modelsFolder}.`}>
              <select id="podcast-model-choice" value={listed ? chosen : chosen ? 'other' : ''} onChange={event => { const value = event.currentTarget.value; if (value !== 'other') setDraft({ ...draft, model: value || null }); }}>
                <option value="">None</option>
                {tools.models.map(model => <option key={model.path} value={model.path}>{model.name} · {sizeText(model.bytes)}</option>)}
                {chosen && !listed && <option value="other">Another file</option>}
              </select>
            </Field>
          )}
          {tools?.catalog && (
            <DisclosureRow summary="Download a Whisper model" icon={Download}>
              <p className="hint">Choose a model to download from Hugging Face. fn internet checks its size and SHA-256 before adding it to the model picker.</p>
              {tools.catalog.map(model => {
                const installed = tools.models.some(file => file.name === model.name && file.bytes === model.bytes);
                return (
                  <ActionRow key={model.id} disabled={busy || installed} onClick={() => void download(model.id)}
                    detail={installed ? 'Installed' : downloading === model.id ? 'Downloading…' : sizeText(model.bytes)}>
                    {model.label}
                  </ActionRow>
                );
              })}
              {downloading && <p role="status" className="hint">Downloading and checking the model…</p>}
            </DisclosureRow>
          )}
          {tools && tools.models.length === 0 && <p className="hint">You can also put a whisper.cpp model in <code>{tools.modelsFolder}</code> or enter its full path below.</p>}
          <DisclosureRow summary="File locations">
            <p className="hint">Leave a program blank to use the standard installation locations on this computer.</p>
            <Field id="podcast-model" label="Whisper model file" hint="Full path to a whisper.cpp model."><input id="podcast-model" value={chosen} placeholder="/path/to/ggml-base.en.bin" onChange={event => setDraft({ ...draft, model: event.currentTarget.value || null })} /></Field>
            <Field id="podcast-ffmpeg" label="FFmpeg"><input id="podcast-ffmpeg" value={draft.ffmpeg ?? ''} placeholder="Automatic" onChange={event => setDraft({ ...draft, ffmpeg: event.currentTarget.value || null })} /></Field>
            <Field id="podcast-ffprobe" label="ffprobe"><input id="podcast-ffprobe" value={draft.ffprobe ?? ''} placeholder="Automatic" onChange={event => setDraft({ ...draft, ffprobe: event.currentTarget.value || null })} /></Field>
            <Field id="podcast-whisper" label="whisper-cli"><input id="podcast-whisper" value={draft.whisper ?? ''} placeholder="Automatic" onChange={event => setDraft({ ...draft, whisper: event.currentTarget.value || null })} /></Field>
          </DisclosureRow>
          <p className="hint">Saving restarts the local server and interrupts an account sign-in in progress.</p>
          <ActionRow submit disabled={busy || JSON.stringify(draft) === JSON.stringify(settings.podcastTools)}>Save tools</ActionRow>
        </form>
      </DisclosureRow>
    </Section>
  );
}

export function PodcastsPane({ host }: { host: HostState }) {
  const { sources, closeSettings, navigate, openConnections } = useApp();
  const count = sources.filter(source => source.connectorId === 'podcast').length;
  return (
    <div className="settings-embedded">
      {count > 0 && (
        <div className="settings-inline-head">
          <span className="hint">{plural(count, 'show')}</span>
          <div className="actions">
            <button type="button" className="btn btn-small" onClick={() => { closeSettings(); navigate('podcasts'); }}>Open Podcasts</button>
            <CollectNow section="podcast" />
          </div>
        </div>
      )}
      <PodcastLibrarySettings />
      {host.settings && <PodcastToolsSection settings={host.settings} onSettings={host.setSettings} />}
      <SectionOverview
        section="podcast"
        one="show"
        empty="No shows yet. Add podcasts from Connections to configure per-show schedules and downloads."
        action={<ActionRow onClick={() => openConnections('podcasts')}>Add a show</ActionRow>}
      />
      {count > 0 ? (
        <>
          <Latest path="/items?connectorId=podcast&limit=3" read="podcasts" />
          <SectionRefresh section="podcast" />
          <SectionKeep section="podcast" />
          <ChildList title="Shows" connectorId="podcast" parent="podcasts" embedded />
        </>
      ) : (
        <>
          <SectionRefresh section="podcast" onlyIfCustom />
          <SectionKeep section="podcast" onlyIfCustom />
        </>
      )}
    </div>
  );
}

function ScheduleSection({ settings, info, onSettings }: { settings: HostSettings; info: ServerInfo | null; onSettings(next: HostSettings): void }) {
  const { announce, bumpEpoch, epoch, fail, loadSources, server } = useApp();
  const [schedules, setSchedules] = useState<Schedules | null>(null);
  const [busy, run] = useTask();
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<Schedules>('/schedules').then(next => { if (active) setSchedules(next); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [epoch, fail, server.state]);
  return (
    <Section id="settings-refresh" title="Schedule" footer={<>
      <p>These hours are the default for every group below. Changing the switch restarts the server, which ends an answer or an account sign-in in progress.</p>
      {info?.schedule?.offlineSince && <p>This computer has looked offline since {moment(info.schedule.offlineSince)}, so nothing was refreshed or marked as failed. It tries again every few minutes.</p>}
      {info?.schedule?.lastRunAt && <p className={info.schedule.lastOk ? undefined : 'error-text'}>Last run {moment(info.schedule.lastRunAt)}{info.schedule.lastOk ? '' : '. Some sources did not finish.'}</p>}
    </>}>
      <Switch icon={RefreshCw} label="Run scheduled work" hint="Refreshes, account checks, podcast downloads, automations, watched conversations, daily cleanup, and the check for agent updates, while this computer is awake. Off stops all of them. Automatic backups still run." checked={settings.refreshEnabled} disabled={busy}
        onChange={next => void run(async () => { onSettings(await native.updateSettings({ refreshEnabled: next })); announce(next ? 'Scheduled work is on.' : 'Scheduled work is off.'); })} />
      {schedules && <ScheduleEditor id="default-schedule" label="Refresh" icon={Clock} hours={schedules.default.hours} inherited={schedules.default.hours} nextAt={settings.refreshEnabled ? info?.schedule?.nextRunAt ?? schedules.default.nextAt : null} onSave={async hours => {
        setSchedules(await api<Schedules>('/schedules/default', { method: 'PUT', body: { hours } }));
        onSettings({ ...settings });
        await loadSources();
        bumpEpoch();
        announce('Schedule saved.');
      }} />}
    </Section>
  );
}

function StorageSection() {
  const { announce, bumpEpoch, epoch, fail, loadStatus, server } = useApp();
  const [status, setStatus] = useState<RetentionStatus | null>(null);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<RetentionStatus>('/retention').then(next => { if (active) setStatus(next); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [epoch, fail, server.state]);
  if (!status) return <Section id="settings-storage" title="Storage"><p className="hint">{server.state !== 'running' ? 'Waiting for the local server…' : 'Loading storage rules…'}</p></Section>;
  const { storage, lastSweep } = status;
  return (
    <Section id="settings-storage" title="Storage" footer={<>
      <p>This is the default for every group below.</p>
      <p>The library is {sizeText(storage.fileBytes)}, with {plural(storage.items, 'item')}, {storage.saved.toLocaleString()} saved.{storage.backups ? ` Backups take another ${sizeText(storage.backupBytes)}, and still hold anything removed after they were made.` : ''}</p>
      {lastSweep && <p className={lastSweep.failed ? 'error-text' : undefined}>{lastSweep.failed ? `Couldn't clean up ${moment(lastSweep.at)}, so nothing was removed. It tries again at the next refresh.` : `Last cleaned up ${moment(lastSweep.at)}. ${lastSweep.removed ? `Removed ${plural(lastSweep.removed, 'item')}.` : 'Nothing to remove.'}`}</p>}
    </>}>
      <KeepEditor id="default-keep" icon={Archive} target={{ scope: 'default' }} keep={status.default.keep} inherited={status.default.keep} onSave={async (keep, removes, expectedAfter, allowKeepsLess) => {
        const next = await api<RetentionStatus & { removed: number }>('/retention/default', { method: 'PUT', body: { keep, removes, expectedAfter, allowKeepsLess } });
        setStatus(next);
        await loadStatus();
        bumpEpoch();
        announce(next.removed ? `Removed ${plural(next.removed, 'stored item')}.` : 'Saved.');
      }} />
    </Section>
  );
}

/** Where each group's rules are changed. Websites have no page of their own, so theirs open in the list. */
const GROUP_PAGES: Partial<Record<GroupRule['id'], { section: SettingsSection; hash: string; anchor: string }>> = {
  podcast: { section: 'podcasts', hash: 'settings/podcasts', anchor: 'settings-podcast-refresh' },
  youtube: { section: 'account-youtube', hash: 'settings/accounts/youtube', anchor: 'settings-youtube-refresh' },
  x: { section: 'account-x', hash: 'settings/accounts/x', anchor: 'settings-x-collecting' },
  bluesky: { section: 'account-bluesky', hash: 'settings/accounts/bluesky', anchor: 'settings-bluesky-refresh' },
  mastodon: { section: 'account-mastodon', hash: 'settings/accounts/mastodon', anchor: 'settings-mastodon-refresh' },
};

/** The rules in force for each group, in one place, and the way to change each. */
function GroupsSection({ scheduled }: { scheduled: boolean }) {
  const { epoch, fail, openSettings, server, sources, status } = useApp();
  const [rules, setRules] = useState<{ schedules: Schedules; retention: RetentionStatus } | null>(null);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void Promise.all([api<Schedules>('/schedules'), api<RetentionStatus>('/retention')])
      .then(([schedules, retention]) => { if (active) setRules({ schedules, retention }); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [epoch, fail, server.state, sources, status]);
  if (!rules) return null;
  const counts: Record<string, number> = {};
  for (const source of sources) counts[source.connectorId] = (counts[source.connectorId] ?? 0) + 1;
  const groups = groupRules(rules.schedules, rules.retention, counts, status?.collecting ?? []);
  if (!groups.length) return null;
  const line = (group: GroupRule): ReactNode => <>
    <span className="form-link-title">{group.name}</span>
    <span className="hint">{group.rule}</span>
    {group.exceptions && <span className="hint">{group.exceptions}</span>}
  </>;
  return (
    <Section id="settings-groups" title="By group" footer={<p>{scheduled ? '' : 'Scheduled work is off, so none of these runs by itself. '}A group follows the defaults above until you give it its own, and one source can have its own in its settings.</p>}>
      {groups.map(group => {
        const page = GROUP_PAGES[group.id];
        const icon = CONNECTION_ICONS[group.id];
        const emptyKeepOnly = page && !counts[group.id] && rules.schedules.sections.find(row => row.id === group.id)?.hours === null;
        const targetAnchor = page ? (emptyKeepOnly ? `settings-${group.id}-keep` : page.anchor) : undefined;
        return page
          ? <LinkRow key={group.id} icon={icon} href={`#${page.hash}`} detail={group.from} onClick={event => { event.preventDefault(); openSettings(page.section, targetAnchor); }}>{line(group)}</LinkRow>
          : <DisclosureRow key={group.id} id="settings-websites" icon={icon} summary={<><span className="form-link-text">{line(group)}</span><span className="form-link-detail">{group.from}</span></>}>
              <SectionRefresh section="rss" bare />
              <SectionKeep section="rss" bare />
            </DisclosureRow>;
      })}
    </Section>
  );
}

/** Everything the window holds came from the library that was here before, so it starts again on the one that is now. */
const startOver = () => { void native.speechStop().catch(() => {}); window.location.reload(); };

function BackupSection() {
  const { announce, epoch, fail, server } = useApp();
  const [data, setData] = useState<{ items: BackupFile[]; settings: BackupSettings } | null>(null);
  const [failed, setFailed] = useState(false);
  const [showAllBackups, setShowAllBackups] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null);
  const [busy, run] = useTask();
  const load = useCallback(async () => {
    setFailed(false);
    setData(await agentApi<{ items: BackupFile[]; settings: BackupSettings }>('/library/backups'));
  }, []);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void agentApi<{ items: BackupFile[]; settings: BackupSettings }>('/library/backups')
      .then(result => { if (active) { setFailed(false); setData(result); } })
      .catch(() => { if (active) { setData(null); setFailed(true); } });
    return () => { active = false; };
  }, [epoch, server.state]);
  if (failed) {
    return (
      <Section id="settings-backups" title="Backups">
        <Row label="Could not load backups" />
        <ActionRow icon={RotateCw} disabled={busy} onClick={() => void run(load)}>Retry</ActionRow>
        {inApp && <RestoreList onRestored={startOver} onProblem={fail} />}
      </Section>
    );
  }
  if (!data) {
    return (
      <Section id="settings-backups" title="Backups">
        <Row label="Loading backups…" />
      </Section>
    );
  }
  const { items: files, settings } = data;
  const libraryBackups = files.filter(file => file.kind === 'library');
  const latest = libraryBackups[0];
  const updateSettings = (patch: Partial<Pick<BackupSettings, 'schedule' | 'keep' | 'copyTo'>>) => void run(async () => {
    const next = await agentApi<BackupSettings>('/library/backups/settings', { method: 'PATCH', body: patch });
    setData(current => current ? { ...current, settings: next } : current);
    announce('Backup settings saved.');
  });
  return (
    <Section id="settings-backups" title="Backups" footer="Private snapshots of your whole library, chats and notes included, without keys or sign-ins. Automatic backups prune older automatic copies once the limit is reached; a chat you delete stays in older copies until they age out or you remove them.">
      <Row icon={History} label={latest ? `Last backup ${moment(latest.createdAt)}` : 'No backups yet'} hint={settings.lastAutoError ?? undefined} />
      <Row icon={Clock} label="Automatic backups" hint="Made quietly while the app is open.">
        <select aria-label="Automatic backups" disabled={busy} value={settings.schedule} onChange={event => updateSettings({ schedule: event.currentTarget.value as BackupSettings['schedule'] })}>
          <option value="off">Off</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
      </Row>
      {settings.schedule !== 'off' && (
        <Row icon={Archive} label="Keep automatic copies">
          <select aria-label="Keep automatic copies" disabled={busy} value={settings.keep} onChange={event => updateSettings({ keep: Number(event.currentTarget.value) })}>
            <option value={7}>Last 7</option>
            <option value={14}>Last 14</option>
            <option value={30}>Last 30</option>
          </select>
        </Row>
      )}
      {inApp && (
        <Row icon={Folder} label="Also copy to folder" hint={settings.copyTo ? settings.copyTo : 'Optional second folder such as iCloud Drive or an external drive.'} stacked={Boolean(settings.copyTo)}>
          <div className="btn-row">
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => {
              const folder = await native.pickBackupFolder();
              if (folder) updateSettings({ copyTo: folder });
            })}>{settings.copyTo ? 'Change…' : 'Choose folder…'}</button>
            {settings.copyTo && <button type="button" className="btn btn-small" disabled={busy} onClick={() => updateSettings({ copyTo: null })}>Clear</button>}
          </div>
        </Row>
      )}
      <ActionRow icon={DatabaseBackup} disabled={busy} onClick={() => void run(async () => { const made = await agentApi<{ copyProblem?: string }>('/library/backups', { method: 'POST', body: {} }); await load(); announce(made.copyProblem ? 'Backed up here, but not to the second folder.' : 'Backed up.'); })}>Back up now</ActionRow>
      {inApp && <ActionRow icon={FolderOpen} onClick={() => void native.revealDataDir(false, true).catch(fail)}>Open backups folder</ActionRow>}
      {(showAllBackups ? libraryBackups : libraryBackups.slice(0, 6)).map(file => confirmRestore === file.name ? (
        <ConfirmRestore key={file.name} file={file} busy={busy} onCancel={() => setConfirmRestore(null)} onRestore={() => void run(async () => {
          await native.restoreBackup(file.name);
          rememberRestored(file);
          startOver();
        })} />
      ) : (
        <Row key={file.name} label={moment(file.createdAt)} hint={`${backupKind(file)} · ${sizeText(file.bytes)}`}>
          <div className="btn-row">
            {inApp && <button type="button" className="btn btn-small" disabled={busy} aria-label={`Restore the backup from ${moment(file.createdAt)}`} onClick={() => { setConfirmDelete(null); setConfirmRestore(file.name); }}>Restore…</button>}
            {inApp && (
              <button type="button" className="btn btn-small" disabled={busy} title="Export a copy of this backup" onClick={() => void run(async () => {
                if (await native.exportBackupFile(file.name)) announce('Backup exported.');
              })}><Download size={13} /> Export</button>
            )}
            {confirmDelete === file.name ? (
              <>
                <button type="button" className="btn btn-small btn-remove" disabled={busy} onClick={() => void run(async () => {
                  await agentApi(`/library/backups/${encodeURIComponent(file.name)}`, { method: 'DELETE' });
                  setConfirmDelete(null);
                  await load();
                  announce('Backup deleted.');
                })}>Delete</button>
                <button type="button" className="btn btn-small" disabled={busy} onClick={() => setConfirmDelete(null)}>Cancel</button>
              </>
            ) : (
              <button type="button" className="btn btn-small" disabled={busy} aria-label={`Delete backup from ${file.createdAt}`} onClick={() => setConfirmDelete(file.name)}><Trash2 size={13} /></button>
            )}
          </div>
        </Row>
      ))}
      {!showAllBackups && <OlderBackupsRow total={libraryBackups.length} shown={6} onShowAll={() => setShowAllBackups(true)} />}
    </Section>
  );
}

export function LibraryPane({ host }: { host: HostState }) {
  const { server, status, fail } = useApp();
  return (
    <div className="settings-embedded">
      {host.settings && <ScheduleSection settings={host.settings} info={host.info} onSettings={host.setSettings} />}
      <StorageSection />
      <GroupsSection scheduled={host.settings?.refreshEnabled !== false} />
      <Section id="settings-library" title="Library" footer="Holds your database, saved keys, and sign-ins. The backups below leave keys and sign-ins out, so after restoring one on another computer, you save those again.">
        <Row label="Folder" icon={Folder} stacked><code className="path">{server.dataDir ?? 'Not known yet'}</code></Row>
        <Row label="Sources" icon={Rss}>{status?.sourceCount ?? '—'}</Row>
        <Row label="Items" icon={Layers}>{status?.total ?? '—'}</Row>
        <ActionRow icon={FolderOpen} onClick={() => void native.revealDataDir().catch(fail)}>Open folder</ActionRow>
      </Section>
      <BackupSection />
    </div>
  );
}

const names = new Intl.ListFormat('en');

const SHARING_NOTES: Record<string, string> = {
  podcast: 'Includes stored transcript passages. Local transcription stays on this computer until you ask the agent to read it.',
  x: 'X\'s developer agreement limits passing its content to others, and this sends posts to the company running the agent.',
  youtube: 'Check YouTube\'s terms first, then turn this on if they allow it.',
};

const CONNECTION_ICONS: Record<string, RowIcon> = {
  rss: Globe,
  podcast: AudioLines,
  youtube: props => <YouTubeGlyph {...props} size={17} />,
  x: props => <XGlyph {...props} size={14} />,
  bluesky: props => <BlueskyGlyph {...props} size={15} />,
  mastodon: props => <MastodonGlyph {...props} size={14} />,
};

function AgentWebSearchSection() {
  const { announce, epoch, server } = useApp();
  const [settings, setSettings] = useState<AgentWebSearchSettings | null>(null);
  const [busy, run] = useTask();
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void agentApi<AgentWebSearchSettings>('/agent/web-search')
      .then(next => { if (active) setSettings(next); })
      .catch(() => { if (active) setSettings(null); });
    return () => { active = false; };
  }, [epoch, server.state]);
  if (!settings) return <div id="settings-agent-web-search" />;
  return (
    <Section
      id="settings-agent-web-search"
      title="Web search & browser"
      footer="With these on, text in an article you're reading could steer a search or a page before you see it, and a saved search key is charged without asking. Automations, paired devices, anything you didn't ask for, and addresses with a query after reading still need a card or are blocked."
    >
      <Switch
        icon={ShieldCheck}
        label="Skip web search confirmations"
        hint="Searches you ask for run at once, without a card."
        checked={settings.skipConfirmation}
        disabled={busy}
        onChange={next => void run(async () => {
          const saved = await agentApi<AgentWebSearchSettings>('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: next, skipBrowserConfirmation: Boolean(settings.skipBrowserConfirmation) } });
          setSettings(saved);
          announce(next ? 'Web search confirmations turned off.' : 'Web search confirmations turned on.');
        })}
      />
      <Switch
        icon={Globe}
        label="Skip browser open confirmations"
        hint="Sites and pages you ask for on this computer open at once, without a card."
        checked={Boolean(settings.skipBrowserConfirmation)}
        disabled={busy}
        onChange={next => void run(async () => {
          const saved = await agentApi<AgentWebSearchSettings>('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: settings.skipConfirmation, skipBrowserConfirmation: next } });
          setSettings(saved);
          announce(next ? 'Browser open confirmations turned off.' : 'Browser open confirmations turned on.');
        })}
      />
    </Section>
  );
}

function AgentSharingSection() {
  const { epoch, server } = useApp();
  const [sharing, setSharing] = useState<AgentSharing | null>(null);
  const [busy, run] = useTask();
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void agentApi<AgentSharing>('/agent/sharing')
      .then(next => { if (active) setSharing(next); })
      .catch(() => { if (active) setSharing(null); });
    return () => { active = false; };
  }, [epoch, server.state]);
  if (!sharing) return <div id="settings-agent-sharing" />;
  const change = (id: string, shared: boolean) => void run(async () => {
    const readable = sharing.items.filter(entry => entry.id === id ? shared : entry.shared).map(entry => entry.id);
    setSharing(await agentApi<AgentSharing>('/agent/sharing', { method: 'PATCH', body: { readable } }));
    refreshAgentStatus();
  });
  // The app says Websites everywhere else, and the server names the connector.
  const called = (entry: AgentSharing['items'][number]) => entry.id === 'rss' ? 'Websites' : entry.name;
  const kept = sharing.items.filter(entry => !entry.shared).map(called);
  const shared = sharing.items.length - kept.length;
  const summary = !shared ? 'The agent reads nothing you collect.' : !kept.length ? 'Text from everything you collect.' : kept.length <= 3 ? `Everything except ${names.format(kept)}.` : `Only ${names.format(sharing.items.filter(entry => entry.shared).map(called))}.`;
  return (
    <Section id="settings-agent-sharing">
      <DisclosureRow icon={Eye} summary={<Folded title="Shared with the agent" hint={summary} detail={`${shared} of ${sharing.items.length}`} />}>
        <p className="hint">The agent can read text from these. What it reads goes to the company running it, through your own login. Whether it can use one of your accounts is set on that account's page.</p>
        {sharing.items.map(entry => <Switch key={entry.id} icon={CONNECTION_ICONS[entry.id] ?? Plug} label={called(entry)} hint={SHARING_NOTES[entry.id]} checked={entry.shared} disabled={busy} onChange={next => change(entry.id, next)} />)}
      </DisclosureRow>
    </Section>
  );
}

export function AgentPane() {
  return (
    <div className="settings-embedded">
      <AgentClisPanel />
      <LocalModelPanel />
      <AgentWebSearchSection />
      <AgentSharingSection />
    </div>
  );
}

export function ProvidersPane() {
  return (
    <div className="settings-embedded">
      <ApiProvidersPanel />
    </div>
  );
}

function TailnetSection({ settings, info, onSettings, onPairQr }: {
  settings: HostSettings;
  info: ServerInfo | null;
  onSettings(next: HostSettings): void;
  onPairQr?: () => void;
}) {
  const { announce, fail } = useApp();
  const [status, setStatus] = useState<TailscaleStatus | null>(null);
  const [busy, run] = useTask();
  const [consent, setConsent] = useState<string | null>(null);
  const load = useCallback(() => native.tailscaleStatus().then(setStatus).catch(fail), [fail]);
  useEffect(() => { void load(); }, [load]);
  const sharing = Boolean(settings.tailscaleOrigin);
  const ready = Boolean(status?.installed && status.connected);
  const state = !status ? 'Checking…' : !status.installed ? 'Tailscale not installed' : !status.connected ? 'Tailscale not connected' : sharing && status.served ? 'On' : 'Off';
  const missing = ready && sharing && !status?.served;
  const ownerLogin = status?.userLogin ?? settings.tailscaleUserLogin ?? null;
  const up = uptimeLabel(info?.startedAt);
  return (
    <Section id="settings-tailnet" title="Remote access" footer={<><p>Tailscale Serve gives this library a private HTTPS address. iPhones on your tailnet find it automatically or can scan a QR code below.</p><p>Sharing, stopping, and limiting access each restart the local server, which interrupts an account sign-in in progress.</p></>}>
      <StatusRow aligned state={missing || status?.funnel || status?.conflict ? 'problem' : sharing && status?.served ? 'on' : 'off'}
        hint={[ownerLogin ? `Signed in as ${ownerLogin}` : null, up ? `Server ${up}` : null].filter(Boolean).join(' · ') || undefined}>
        {state}
      </StatusRow>
      {sharing && settings.tailscaleOrigin && (
        <Row label="Remote address" icon={Link2} stacked>
          <div className="remote-address-bar">
            <CopyValue value={settings.tailscaleOrigin} label="remote address" />
            {status?.served && onPairQr && (
              <button type="button" className="btn btn-small" onClick={onPairQr}><QrIcon size={14} />Pair with QR</button>
            )}
          </div>
        </Row>
      )}
      {sharing && (
        <Switch
          icon={ShieldCheck}
          label="Limit access to your Tailscale account"
          hint={ownerLogin ? `fn internet will verify tailnet callers are signed in as ${ownerLogin}.` : 'Verifies tailnet callers belong to your own Tailscale account.'}
          checked={Boolean(settings.tailscaleOnlySelf)}
          disabled={busy || (!ownerLogin && !settings.tailscaleOnlySelf)}
          onChange={next => void run(async () => {
            onSettings(await native.updateSettings({ tailscaleOnlySelf: next }));
            announce(next ? 'Tailnet access limited to your Tailscale account.' : 'Any device on your tailnet can request sign-in.');
          })}
        />
      )}
      {missing && <p className="error-text">The Tailscale route is missing. Share again to restore it.</p>}
      {status?.funnel && <p className="error-text">This route is also public through Tailscale Funnel. fn internet has no login of its own. Turn Funnel off in Tailscale.</p>}
      {status?.conflict && <p className="error-text">{tailnetConflict(settings.tailnetPort, status.conflictTarget, status.conflictKind)}</p>}
      {consent && <p className="hint">Tailscale Serve must be approved once for this tailnet. <ExternalLink url={consent}>Approve in Tailscale</ExternalLink> Then share again.</p>}
      {status && !status.installed && <LinkRow url="https://tailscale.com/download" icon={Download}>Get Tailscale</LinkRow>}
      {ready && !status?.conflict && (!sharing || !status?.served) && <ActionRow icon={Share2} disabled={busy} onClick={() => void run(async () => {
        const result = await native.tailscaleEnable();
        setStatus(result.status);
        setConsent(result.consentUrl);
        onSettings(await native.getSettings());
        if (result.status.served) announce('Remote tailnet access is on.');
      })}>{busy ? 'Working…' : 'Share on my tailnet'}</ActionRow>}
      {sharing && <ActionRow icon={CircleStop} disabled={busy} onClick={() => void run(async () => {
        setStatus(await native.tailscaleDisable());
        onSettings(await native.getSettings());
        announce('Remote tailnet access is off.');
      })}>Stop sharing</ActionRow>}
      <ActionRow icon={RefreshCw} disabled={busy} onClick={() => void load()}>Check again</ActionRow>
    </Section>
  );
}

function DevicesSection({ tailnetOrigin, approvedDevice, qrTrigger }: { tailnetOrigin: string | null; approvedDevice: SignInRequest | null; qrTrigger: number }) {
  const { announce, epoch, server } = useApp();
  const [devices, setDevices] = useState<Devices | null>(null);
  const [name, setName] = useState('');
  const [canApprove, setCanApprove] = useState(false);
  const [pairing, setPairing] = useState<DevicePairing | null>(null);
  const [qr, setQr] = useState<QrLoginStart | null>(null);
  const [qrWrite, setQrWrite] = useState(true);
  const [qrAgent, setQrAgent] = useState(false);
  const [qrApprove, setQrApprove] = useState(false);
  const [lapsed, setLapsed] = useState(false);
  const [qrLapsed, setQrLapsed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const paired = useRef<number | null>(null);
  const [busy, run] = useTask();
  const load = useCallback(() => agentApi<Devices>('/agent/devices').then(next => {
    setDevices(next);
    setProblem(null);
    setPairing(shown => {
      if (shown && !next.pairing) setLapsed(next.items.length <= (paired.current ?? 0));
      return next.pairing ? shown : null;
    });
    setQr(shown => {
      if (shown && !next.qrLogin) {
        const connected = next.items.length > (paired.current ?? 0);
        setQrLapsed(!connected);
        if (connected) announce('Device paired via QR code.');
      }
      return next.qrLogin ? shown : null;
    });
    paired.current = next.items.length;
  }), [announce]);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void load().catch((error: unknown) => {
      if (!active) return;
      setDevices(null);
      setProblem(error instanceof Error ? error.message : 'The paired devices could not be read.');
    });
    return () => { active = false; };
  }, [epoch, load, server.state]);
  const startQr = useCallback((scopes: string[]) => void run(async () => {
    const created = await agentApi<QrLoginStart>('/agent/devices/qr-login', { method: 'POST', body: { scopes } });
    setQr(created);
    setQrLapsed(false);
    await load();
  }), [run, load]);
  const lastTrigger = useRef(qrTrigger);
  useEffect(() => {
    if (qrTrigger > lastTrigger.current && tailnetOrigin) {
      lastTrigger.current = qrTrigger;
      const scopes = ['library.read', ...(qrWrite ? ['library.write'] : []), ...(qrAgent ? ['agent'] : []), ...(qrAgent && qrApprove ? ['agent.approve'] : [])];
      startQr(scopes);
    }
  }, [qrTrigger, tailnetOrigin, qrWrite, qrAgent, qrApprove, startQr]);
  const listed = approvedDevice && devices?.items.some(device => device.name === approvedDevice.name && device.createdAt >= approvedDevice.createdAt);
  const pairingUntil = pairing ? Date.parse(pairing.expiresAt) : devices?.pairing ? Date.parse(devices.pairing.expiresAt) : 0;
  const qrUntil = qr ? Date.parse(qr.expiresAt) : devices?.qrLogin ? Date.parse(devices.qrLogin.expiresAt) : 0;
  const signInUntil = approvedDevice && !listed ? Date.parse(approvedDevice.expiresAt) : 0;
  const watchUntil = Math.max(pairingUntil, qrUntil, signInUntil);
  useEffect(() => {
    if (server.state !== 'running' || watchUntil <= Date.now()) return;
    const timer = setInterval(() => {
      void load().catch(() => undefined);
      if (Date.now() >= watchUntil) clearInterval(timer);
    }, 2500);
    return () => clearInterval(timer);
  }, [load, server.state, watchUntil]);
  if (!devices) return <Section id="settings-devices" title="Connected devices">{problem ? <p className="error-text" role="alert">{problem}</p> : <p className="hint">{server.state !== 'running' ? 'Waiting for the local server…' : 'Loading connected devices…'}</p>}</Section>;
  const approveLine = (approve: boolean) => approve ? 'It will be able to approve changes.' : 'It will be able to read and ask.';
  const cancel = () => void run(async () => {
    await agentApi('/agent/devices/pairing', { method: 'DELETE' });
    setPairing(null);
    await load();
    setLapsed(false);
  });
  const cancelQr = () => void run(async () => {
    await agentApi('/agent/devices/qr-login', { method: 'DELETE' });
    setQr(null);
    setQrLapsed(false);
    await load();
  });
  const qrScopes = ['library.read', ...(qrWrite ? ['library.write'] : []), ...(qrAgent ? ['agent'] : []), ...(qrAgent && qrApprove ? ['agent.approve'] : [])];
  const qrUrl = qr && tailnetOrigin ? `fninternet://pair?origin=${encodeURIComponent(tailnetOrigin)}&ticket=${encodeURIComponent(qr.ticket)}` : null;
  return (
    <Section id="settings-devices" title="Connected devices" footer={`Approve or pair only your own devices.${tailnetOrigin ? '' : ' Turn on Remote access above so phones and tablets can reach this computer.'}`}>
      {qr && qrUrl && (
        <div className="qr-panel">
          <QrCode value={qrUrl} label="Scan with your iPhone or Android phone to connect to fn internet" size={188} />
          <div className="qr-panel-info">
            <strong>Scan to connect your phone</strong>
            <p className="hint">Point your camera or tap <strong>Scan QR code</strong> in the fn internet iPhone or Android app. Works once until {moment(qr.expiresAt)}.</p>
            <div className="qr-scopes">
              <label><input type="checkbox" disabled={busy} checked={qrWrite} onChange={e => { const next = e.currentTarget.checked; setQrWrite(next); startQr(['library.read', ...(next ? ['library.write'] : []), ...(qrAgent ? ['agent'] : []), ...(qrAgent && qrApprove ? ['agent.approve'] : [])]); }} />Mark read &amp; saved</label>
              <label><input type="checkbox" disabled={busy} checked={qrAgent} onChange={e => { const next = e.currentTarget.checked; setQrAgent(next); if (!next) setQrApprove(false); startQr(['library.read', ...(qrWrite ? ['library.write'] : []), ...(next ? ['agent'] : [])]); }} />Chat with agent</label>
              {qrAgent && <label><input type="checkbox" disabled={busy} checked={qrApprove} onChange={e => { const next = e.currentTarget.checked; setQrApprove(next); startQr(['library.read', ...(qrWrite ? ['library.write'] : []), 'agent', ...(next ? ['agent.approve'] : [])]); }} />Can approve changes</label>}
            </div>
            <CopyValue value={qrUrl} label="pairing link" />
            <div className="actions">
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => startQr(qrScopes)}>New QR</button>
              <button type="button" className="btn btn-small" disabled={busy} onClick={cancelQr}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {qrLapsed && !qr && <p className="hint" role="status">That QR code expired before it was scanned. Generate a new one to try again.</p>}
      {!qr && devices.qrLogin && <p className="hint">A QR pairing link from earlier is still waiting, until {moment(devices.qrLogin.expiresAt)}. Generating a new one replaces it. <button type="button" className="text-btn" disabled={busy} onClick={cancelQr}>Cancel it</button></p>}
      {tailnetOrigin && !qr && <ActionRow icon={QrIcon} disabled={busy} onClick={() => startQr(qrScopes)}>Pair a mobile device with QR code</ActionRow>}
      {devices.items.map(device => (
        <div className="form-sub" key={device.id}>
          <Row label={<strong>{device.name}</strong>} hint={`${device.scopes ? 'Signed in' : 'Paired'} ${moment(device.createdAt)}${device.lastUsedAt ? ` · last used ${moment(device.lastUsedAt)}` : ''}`} />
          <Switch label="Can approve changes" hint={APPROVE_HINT} checked={device.canApprove} disabled={busy} onChange={next => void run(async () => {
            await agentApi(`/agent/devices/${encodeURIComponent(device.id)}`, { method: 'PATCH', body: { canApprove: next } });
            await load();
          })} />
          <ActionRow danger label={`Remove ${device.name}`} disabled={busy} onClick={() => void run(async () => {
            await agentApi(`/agent/devices/${encodeURIComponent(device.id)}`, { method: 'DELETE' });
            await load();
            announce(`${device.name} can no longer connect.`);
          })}>Remove</ActionRow>
        </div>
      ))}
      {lapsed && !pairing && <p className="hint" role="status">That code ran out, or had too many wrong guesses. Get a new one.</p>}
      {!pairing && devices.pairing && <p className="hint">A code from earlier is still waiting, until {moment(devices.pairing.expiresAt)}. {approveLine(devices.pairing.canApprove)} Getting a new one replaces it. <button type="button" className="text-btn" disabled={busy} onClick={cancel}>Cancel it</button></p>}
      {pairing
        ? <>
            <Row label={`Enter this on the device. It works once, until ${moment(pairing.expiresAt)}. ${approveLine(pairing.canApprove)}`} stacked><CopyValue value={pairing.code} label="Pairing code" /></Row>
            <ActionRow disabled={busy} onClick={cancel}>Cancel</ActionRow>
          </>
        : (
          <DisclosureRow summary="Pair with a typed code (CLI or scripts)">
            <form className="form-sub" onSubmit={event => {
              event.preventDefault();
              const chosen = name.trim();
              void run(async () => {
                setPairing(await agentApi<DevicePairing>('/agent/devices/pairing', { method: 'POST', body: { canApprove, ...(chosen ? { name: chosen } : {}) } }));
                setLapsed(false);
                setName('');
                setCanApprove(false);
                await load();
              });
            }}>
              <Field id="device-name" label="Device name"><input id="device-name" value={name} maxLength={60} autoComplete="off" placeholder="Optional" onChange={event => setName(event.currentTarget.value)} /></Field>
              <Switch label="Can approve changes" hint={APPROVE_HINT} checked={canApprove} disabled={busy} onChange={setCanApprove} />
              <ActionRow submit disabled={busy}>Get a pairing code</ActionRow>
            </form>
          </DisclosureRow>
        )}
    </Section>
  );
}

export function DevicesPane({ host, approvedDevice }: { host: HostState; approvedDevice: SignInRequest | null }) {
  const [qrTrigger, setQrTrigger] = useState(0);
  return (
    <div className="settings-embedded">
      {host.settings && <TailnetSection settings={host.settings} info={host.info} onSettings={host.setSettings} onPairQr={() => setQrTrigger(n => n + 1)} />}
      <DevicesSection tailnetOrigin={host.settings?.tailscaleOrigin ?? null} approvedDevice={approvedDevice} qrTrigger={qrTrigger} />
    </div>
  );
}

const STOPPED_KEYS = new Set(['no-store', 'locked', 'missing', 'going-back', 'unreadable']);

function KeysSection() {
  const { keys, epoch, loadKeys, announce, server } = useApp();
  const [busy, run] = useTask();
  const [choosing, setChoosing] = useState(false);
  useEffect(() => { void loadKeys().catch(() => {}); }, [epoch, loadKeys]);
  if (!keys) return null;
  const packaged = inApp && !import.meta.env.DEV;
  const { tag, on, detail } = keysRow(keys, packaged ? 'packaged' : inApp ? 'development' : undefined);
  const command = moveKeysCommand(keys, server.dataDir);
  return (
    <Section id="settings-keys" title="Saved keys">
      <StatusRow state={on ? 'on' : STOPPED_KEYS.has(keys.state) ? 'problem' : 'off'} hint={detail}>{tag}</StatusRow>
      {keys.state === 'no-store' && (choosing
        ? <>
            <p className="hint">{PLAIN_FILES_WARNING}</p>
            <div className="form-buttons">
              <button type="button" className="btn" disabled={busy} onClick={() => setChoosing(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(async () => {
                try {
                  await agentApi('/credentials/storage/private-files', { method: 'POST', body: { confirm: true } });
                  announce('Keys you save now go in plain files.');
                } finally {
                  setChoosing(false);
                  await loadKeys();
                }
              })}>Keep keys in plain files</button>
            </div>
          </>
        : <ActionRow onClick={() => setChoosing(true)}>Use plain files instead</ActionRow>)}
      {packaged && keys.state === 'plain' && (
        <DisclosureRow summary="How to encrypt them">
          <ol className="form-steps">
            <li>{command
              ? <>Copy this command now, because quitting closes these steps. Change its first part if the app isn't in Applications.<CopyValue value={command} label="command that moves the keys" /></>
              : <>Note the command, because quitting closes these steps: <code>fn-internet-server</code>, which is next to the app's own program, with <code>--migrate-credentials --confirm --data-dir</code> and this library's folder.</>}</li>
            <li>Quit fn internet from its icon in the menu bar or tray, and stop anything else that opens this library. Update those first, because an older version can't read encrypted keys.</li>
            <li>Copy the library folder somewhere private. That's your way back.</li>
            <li>Run the command in {command ? 'Terminal, and approve the prompt if macOS asks' : 'a terminal'}.</li>
            <li>Open fn internet again. Once this says Encrypted and your accounts work, delete the copy, because it still holds the plain keys.</li>
          </ol>
          <p className="hint">It has to be the app's own server, because the program that makes the key is the one that can read it without asking. If it stops part way, every key still reads, and running it again finishes.</p>
        </DisclosureRow>
      )}
    </Section>
  );
}

export function ServerPane({ host }: { host: HostState }) {
  const { server, announce, fail } = useApp();
  const [port, setPort] = useState<number | null>(host.settings?.port ?? null);
  const [busy, run] = useTask();
  useEffect(() => { if (host.settings) setPort(host.settings.port); }, [host.settings]);
  const local = `${apiBase()}/api/v1`;
  return (
    <div className="settings-embedded">
      <KeysSection />
      <Section id="settings-server" title="Server" footer={<p>Requests that change anything must send <code>X-Fn-Internet: 1</code>. It marks intent and is not a password.</p>}>
        <StatusRow aligned state={server.state === 'running' ? 'on' : server.state === 'failed' ? 'problem' : 'off'} hint={server.state === 'running' ? uptimeLabel(host.info?.startedAt) ?? undefined : undefined}>{server.state === 'running' ? 'Running' : server.state === 'failed' ? 'Stopped' : 'Starting'}</StatusRow>
        <Row label="Port" icon={Hash}>{server.port}</Row>
        <Row label="Local API address" icon={Link2} stacked><CopyValue value={local} label="local API address" /></Row>
        <ActionRow icon={RotateCw} disabled={busy} onClick={() => void run(async () => { await native.restartServer(); announce('Server restarted.'); })}>Restart</ActionRow>
        <ActionRow icon={ScrollText} onClick={() => void native.revealLogs().catch(fail)}>Show log</ActionRow>
        <LinkRow url={`${local}/openapi.json`} icon={FileCode2}>API contract</LinkRow>
        {host.settings && (
          <DisclosureRow summary="Change port" icon={PenLine}>
            <form className="form-sub" onSubmit={event => { event.preventDefault(); if (port) void run(async () => { host.setSettings(await native.updateSettings({ port })); announce(`Server moved to port ${port}.`); }); }}>
              <Row label="Port" htmlFor="server-port" hint="Restarting cancels an account authorization in progress."><input id="server-port" type="number" min={1024} max={65535} value={port ?? ''} required onChange={event => setPort(Number(event.currentTarget.value))} /></Row>
              <ActionRow submit disabled={busy || port === host.settings.port}>Save</ActionRow>
            </form>
          </DisclosureRow>
        )}
      </Section>
      <AboutSection version={server.version} />
    </div>
  );
}

function AboutSection({ version }: { version: string }) {
  const { announce, fail } = useApp();
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!inApp) return;
    let active = true;
    const stop = native.onUpdateStatus(next => { if (active) setUpdate(next); });
    void native.updateStatus().then(next => { if (active) setUpdate(next); }).catch(() => {});
    return () => { active = false; stop(); };
  }, []);

  const check = () => {
    if (busy) return;
    setBusy(true);
    void native.checkForUpdate(false).then(next => {
      setUpdate(next);
      if (next.status === 'up_to_date') announce('fn internet is up to date.');
    }).catch(fail).finally(() => setBusy(false));
  };

  const install = () => {
    if (busy) return;
    setBusy(true);
    void native.installUpdate().catch(error => {
      fail(error);
      setBusy(false);
    });
  };

  const pct = update?.total && update.total > 0 ? Math.min(100, Math.round((update.downloaded / update.total) * 100)) : null;
  const working = busy || update?.status === 'checking' || update?.status === 'downloading' || update?.status === 'installing';
  const summary = !update || update.status === 'idle'
    ? 'Checks GitHub Releases for signed updates.'
    : update.status === 'checking'
      ? 'Checking for updates…'
      : update.status === 'up_to_date'
        ? 'You have the latest version.'
        : update.status === 'available'
          ? `Version ${update.version} is ready to install.`
          : update.status === 'downloading'
            ? `Downloading version ${update.version ?? ''}…${pct !== null ? ` ${pct}%` : ''}`
            : update.status === 'installing'
              ? `Installing version ${update.version ?? ''} and restarting…`
              : update.error ?? 'Could not check for updates.';

  return (
    <Section id="settings-about" title="About & Updates" footer={inApp ? 'Updates are verified with an embedded signing key before anything is installed.' : undefined}>
      <Row label="Version" icon={Info}>{version}</Row>
      {inApp && (
        <>
          <Row label="Updates" icon={RefreshCw} hint={summary}>
            {update?.status === 'available'
              ? <button type="button" className="btn btn-small" disabled={working} onClick={install}>Install and restart</button>
              : <button type="button" className="btn btn-small" disabled={working} onClick={check}>{update?.status === 'checking' ? 'Checking…' : 'Check for updates'}</button>}
          </Row>
          {update?.status === 'available' && update.notes && (
            <Row label={`What's new in ${update.version}`} icon={Download} stacked>
              <p className="hint" style={{ whiteSpace: 'pre-wrap' }}>{update.notes}</p>
            </Row>
          )}
        </>
      )}
      <LinkRow url={`${apiBase()}/privacy`} icon={Shield}>Privacy</LinkRow>
      <LinkRow url={`${apiBase()}/terms`} icon={FileText}>Terms</LinkRow>
    </Section>
  );
}

export function useHostState(): HostState {
  const { server, epoch, fail } = useApp();
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  useEffect(() => onThemeChange(setTheme), []);
  useEffect(() => {
    void native.getSettings().then(setSettings).catch(fail);
    void native.getAutostart().then(setAutostart).catch(() => {});
  }, [fail]);
  useEffect(() => {
    if (server.state === 'running') void api<ServerInfo>('/server').then(setInfo).catch(fail);
  }, [epoch, fail, server.state, settings]);
  const offlineSince = info?.schedule?.offlineSince ?? null;
  useEffect(() => {
    if (server.state !== 'running' || !offlineSince) return;
    const timer = window.setInterval(() => {
      void api<ServerInfo>('/server').then(setInfo).catch(() => {});
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [offlineSince, server.state]);
  return { settings, setSettings, info, autostart, setAutostart, theme };
}
