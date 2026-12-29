import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_DIGEST_SHOWS, PODCAST_DIGEST_STARTER } from '../../../src/core/podcast-digest.ts';
import { Archive, AudioLines, BookOpen, CalendarClock, CalendarDays, CircleAlert, CircleCheck, Clock, Cpu, Download, FileText, Filter, Folder, House, Inbox, MessageSquare, MessageSquareText, Play, Plus, Power, RefreshCw, Rss, Tag, Timer, Trash2 } from 'lucide-react';
import { agentApi, clearPendingAutomationDraft, CREATE_AUTOMATION, openAgentDraft, peekPendingAutomationDraft, useAgentStatus, useModels } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { hourLabel, moment, plural } from '../lib/format.ts';
import { runCounts, failureGroups, FOLLOW_CHECKS, groupTitle, SCOPES, SECTION_NAMES, sourcesIn, STARTED_BY } from '../lib/refresh.ts';
import type { AgentChat, Automation, AutomationConnector, AutomationList, AutomationScope, AutomationTarget, AutomationWindow, Note, Page, RefreshRun, RefreshRunDetail, ScheduledJob, ScheduleOverview } from '../lib/types.ts';
import { ActionRow, LinkRow, Row, Section, StatusRow, type RowIcon } from '../components/form.tsx';
import { HourPicker } from '../components/ScheduleEditor.tsx';
import { CollectionHistory } from '../components/CollectionHistory.tsx';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from '../components/glyphs.tsx';
import { Switch } from '../components/ui.tsx';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const RUNS_ON_PLAN = 'Interactive runs use your agent sign-in or API key. Scheduled Claude automations require an Anthropic API key.';
const NOT_SCHEDULED = 'Automations run on their own only while Run scheduled work is on, in Settings. Run now still works.';

function daysText(days: readonly number[]): string {
  if (same(days, EVERY_DAY)) return 'Every day';
  if (same(days, WEEKDAYS)) return 'Weekdays';
  if (same(days, [0, 6])) return 'Weekends';
  return days.map(day => DAYS[day]).join(', ');
}

export function scheduleText(automation: Pick<Automation, 'hours' | 'days'>): string {
  return `${daysText(automation.days)} at ${automation.hours.map(hourLabel).join(', ')}`;
}

type Draft = {
  name: string;
  instruction: string;
  target: AutomationTarget;
  hours: number[];
  days: number[];
  enabled: boolean;
  runtime: string | null;
  model: string | null;
  scope: AutomationScope | null;
  destinationNoteId: string | null;
  podcastShows?: string[];
};

const RESEARCH_STARTERS: readonly { id: string; name: string; summary: string; draft: Omit<Draft, 'enabled' | 'runtime' | 'model' | 'destinationNoteId'> }[] = [
  {
    id: 'morning-briefing',
    name: 'Morning Cross-Medium Briefing',
    summary: 'Group the last 24 hours of articles, podcasts, and posts into 3 to 5 themes with clickable citations.',
    draft: {
      name: 'Morning Cross-Medium Briefing',
      instruction: 'Review the last 24 hours across my shared library (websites, podcasts, Saved links, and people I follow). Group the most important developments into 3 to 5 concise themes, call out any stories being discussed across more than one source, and cite every referenced item with item:ID (or item:ID@seconds for podcast passages).',
      target: 'note',
      hours: [7],
      days: EVERY_DAY,
      scope: { window: 'yesterday', skipIfEmpty: true },
    },
  },
  {
    id: 'topic-watchlist',
    name: 'Topic Watchlist',
    summary: 'Track new mentions of a topic since the last run and append findings to a living dossier note.',
    draft: {
      name: 'Topic Watchlist',
      instruction: 'Search my library for new items, transcripts, and posts since the last run about [replace with your topic]. Summarize only genuinely new developments, quote key facts, and cite every item with item:ID. If nothing substantive arrived, say so briefly.',
      target: 'note',
      hours: [8],
      days: WEEKDAYS,
      scope: { window: 'sinceLastRun', skipIfEmpty: true },
    },
  },
  {
    id: 'contrasting-viewpoints',
    name: 'Contrasting Viewpoints Digest',
    summary: 'Surface disagreements and different angles across your sources over the past week.',
    draft: {
      name: 'Contrasting Viewpoints Digest',
      instruction: 'Look across the past 7 days of my shared library for topics where two or more sources or people take different perspectives or reach conflicting conclusions. Present each topic with the competing arguments fairly summarized and cite every source with item:ID.',
      target: 'note',
      hours: [9],
      days: [6],
      scope: { window: 'past7Days', skipIfEmpty: true },
    },
  },
  {
    id: 'people-links',
    name: "People's Shared Links Digest",
    summary: 'Collect the best links and discussions from people you follow over the past day.',
    draft: {
      name: "People's Shared Links Digest",
      instruction: 'Review posts from the people I follow over the last 24 hours. Highlight the most interesting linked essays, papers, and discussions they shared, note who shared each one, and cite every post with item:ID.',
      target: 'note',
      hours: [18],
      days: EVERY_DAY,
      scope: { connectors: ['x', 'bluesky', 'mastodon'], window: 'yesterday', skipIfEmpty: true },
    },
  },
  {
    id: 'sunday-triage',
    name: 'Sunday Saved & Unread Triage',
    summary: 'Review your Saved items and suggest what to read now, keep, or clear.',
    draft: {
      name: 'Sunday Saved & Unread Triage',
      instruction: 'Look at my Saved items and unread articles. Group them into: (1) Quick reads under 5 minutes, (2) Deep dives worth setting time aside for, and (3) Older or time-sensitive items I might want to mark read or unsave. Cite each item with item:ID.',
      target: 'chat',
      hours: [9],
      days: [0],
      scope: { savedOnly: true, skipIfEmpty: true },
    },
  },
  {
    id: 'folder-digest',
    name: 'Weekly Folder Dossier',
    summary: 'Distill a week of reading from one or more website folders into a clean briefing note.',
    draft: {
      name: 'Weekly Folder Dossier',
      instruction: 'Synthesize the key essays and updates published over the past 7 days in my scoped folder(s). Highlight recurring trends, standout pieces worth reading in full, and cite every article with item:ID.',
      target: 'note',
      hours: [8],
      days: [1],
      scope: { connectors: ['rss'], window: 'past7Days', skipIfEmpty: true },
    },
  },
];

const SCOPE_CONNECTORS: readonly { id: AutomationConnector; label: string }[] = [
  { id: 'rss', label: 'Websites' },
  { id: 'podcast', label: 'Podcasts' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'x', label: 'X' },
  { id: 'bluesky', label: 'Bluesky' },
  { id: 'mastodon', label: 'Mastodon' },
  { id: 'saved-page', label: 'Saved links' },
];

const SCOPE_WINDOWS: readonly { id: '' | AutomationWindow; label: string }[] = [
  { id: '', label: 'Any time' },
  { id: 'sinceLastRun', label: 'Since last run' },
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Past 24 hours' },
  { id: 'past7Days', label: 'Past 7 days' },
];

const BLANK: Draft = { name: '', instruction: '', target: 'chat', hours: [7], days: EVERY_DAY, enabled: true, runtime: null, model: null, scope: null, destinationNoteId: null };
const DIGEST: Draft = { ...BLANK, name: PODCAST_DIGEST_STARTER.name, instruction: PODCAST_DIGEST_STARTER.instruction, hours: [PODCAST_DIGEST_STARTER.hour], podcastShows: [] };
const draftOf = ({ name, instruction, target, hours, days, enabled, runtime, model, scope, destinationNoteId, podcastShows }: Automation): Draft => ({
  name, instruction, target, hours, days, enabled,
  runtime: runtime ?? null,
  model: model ?? null,
  scope: scope ?? null,
  destinationNoteId: destinationNoteId ?? null,
  ...(podcastShows && { podcastShows }),
});

function cleanScope(scope: AutomationScope | null): AutomationScope | null {
  if (!scope) return null;
  const next: AutomationScope = {};
  if (scope.folders?.length) next.folders = [...scope.folders];
  if (scope.sourceIds?.length) next.sourceIds = [...scope.sourceIds];
  if (scope.connectors?.length) next.connectors = [...scope.connectors];
  if (scope.savedOnly) next.savedOnly = true;
  if (scope.unreadOnly) next.unreadOnly = true;
  if (scope.window) next.window = scope.window;
  if (scope.skipIfEmpty) next.skipIfEmpty = true;
  return Object.keys(next).length ? next : null;
}

function normalizeDraft(draft: Draft): Draft {
  return {
    name: draft.name.trim(),
    instruction: draft.instruction.trim(),
    target: draft.target,
    hours: [...draft.hours].sort((a, b) => a - b),
    days: [...draft.days].sort((a, b) => a - b),
    enabled: draft.enabled,
    runtime: draft.runtime ?? null,
    model: draft.runtime ? (draft.model ?? null) : null,
    scope: cleanScope(draft.scope),
    destinationNoteId: draft.target === 'note' ? (draft.destinationNoteId ?? null) : null,
    ...(draft.podcastShows ? { podcastShows: [...draft.podcastShows] } : {}),
  };
}

function AutomationStarters() {
  return <Section title="Starters">
    <LinkRow icon={AudioLines} href="#automations/new-podcast-digest">
      <span className="form-link-title">{PODCAST_DIGEST_STARTER.name}</span>
      <span className="hint">Summarize new episodes from shows you choose.</span>
    </LinkRow>
    {RESEARCH_STARTERS.map(starter => (
      <LinkRow key={starter.id} icon={starter.draft.target === 'note' ? FileText : BookOpen} href={`#automations/new-starter-${starter.id}`}>
        <span className="form-link-title">{starter.name}</span>
        <span className="hint">{starter.summary}</span>
      </LinkRow>
    ))}
  </Section>;
}

/** Every automation, and a page for each. A run is a chat, opened in Agent. */
export function AutomationsView() {
  const { route } = useApp();
  if (route.collectionHistory) return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region><div className="pane-title"><h1>Collection history</h1></div></div>
      <div className="single-scroll"><div className="form-column"><CollectionHistory /></div></div>
    </div>
  );
  if (route.refreshId) return <RefreshPage key={route.refreshId} id={route.refreshId} />;
  return route.automationId ? <AutomationPage key={route.automationId} id={route.automationId} /> : <AutomationList />;
}

const LOG_PAGE = 10;

function AutomationList() {
  const { epoch, fail, navigate } = useApp();
  const agentStatus = useAgentStatus();
  const hasReadyAgent = agentStatus.runtimes.some(entry => entry.ready);
  const [list, setList] = useState<AutomationList | null>(null);
  const [others, setOthers] = useState<ScheduleOverview | null>(null);
  const [refreshes, setRefreshes] = useState<Page<RefreshRun> | null>(null);
  const [busy, run] = useTask();
  const openCreateWithChat = (event: React.MouseEvent) => {
    event.preventDefault();
    openAgentDraft(CREATE_AUTOMATION, navigate, 'automation');
  };
  useEffect(() => {
    void Promise.all([agentApi<AutomationList>('/agent/automations'), api<ScheduleOverview>('/schedules/overview'), api<Page<RefreshRun>>(`/refreshes?limit=${LOG_PAGE}`)])
      .then(([automations, overview, log]) => { setList(automations); setOthers(overview); setRefreshes(log); }).catch(fail);
  }, [epoch, fail]);
  const more = () => void run(async () => {
    const next = await api<Page<RefreshRun>>(`/refreshes?limit=${LOG_PAGE}&offset=${refreshes!.nextOffset}`);
    setRefreshes(current => current && { ...next, items: [...current.items, ...next.items.filter(item => !current.items.some(shown => shown.id === item.id))] });
  });
  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="pane-title"><h1>Automations</h1></div>
        <a className="icon-btn" href="#automations/new" title="New automation" aria-label="New automation"><Plus size={16} /></a>
      </div>
      <div className="single-scroll">
        {list && others && refreshes && (
          <div className="form-column">
            {!(list.scheduled && others.scheduled) && <Section><StatusRow aligned state="off" hint={`Nothing on this page runs on its own while Run scheduled work is off, in Settings${others.items.some(item => item.kind === 'home') ? ', except Home’s designs, which follow the clock' : ''}. Run now and refreshing by hand still work.`}>Not running on a schedule</StatusRow></Section>}
            <Section footer={list.items.length ? RUNS_ON_PLAN : `A request you write once, that the agent runs at the times you choose. ${RUNS_ON_PLAN}`}>
              {list.items.map(automation => (
                <LinkRow key={automation.id} icon={automation.lastError ? CircleAlert : automation.target === 'home' ? House : automation.target === 'note' ? FileText : MessageSquare} href={`#automations/${encodeURIComponent(automation.id)}`} detail={automation.running ? 'Running…' : automation.lastError ? 'Failed' : automation.waiting ? `${plural(automation.waiting, 'card')} waiting` : automation.enabled ? (automation.nextRunAt ? `Next ${moment(automation.nextRunAt)}` : '') : 'Off'}>
                  <span className="form-link-title">{automation.name}</span>
                  <span className="hint">{scheduleText(automation)}{automation.target === 'home' ? ' · Home' : automation.target === 'note' ? ' · Note' : ''}</span>
                  {automation.lastError && <span className="error-text">{automation.lastError}</span>}
                </LinkRow>
              ))}
              {!list.items.length && (
                <LinkRow icon={Plus} href="#automations/new">
                  <span className="form-link-title">New automation</span>
                  <span className="hint">Set the instruction, scope, and schedule yourself.</span>
                </LinkRow>
              )}
              {hasReadyAgent && (
                <LinkRow icon={MessageSquare} href="#agent" onClick={openCreateWithChat}>
                  <span className="form-link-title">Create with chat</span>
                  <span className="hint">Describe what to run and when, then review the card before saving.</span>
                </LinkRow>
              )}
            </Section>
            <AutomationStarters />
            <ScheduledJobs items={others.items} />
            <Section title="Recent refreshes" footer="Each refresh of a section or everything, by the schedule or anyone, for 30 days. One source’s page says how its own last refresh went.">
              {refreshes.items.map(item => (
                <LinkRow key={item.id} icon={item.failed ? CircleAlert : RefreshCw} href={`#automations/refresh/${encodeURIComponent(item.id)}`} detail={runCounts(item)}>
                  <span className="form-link-title">{moment(item.startedAt)}</span>
                  <span className="hint">{[STARTED_BY[item.startedBy], item.scope === 'due' || item.scope === 'all' ? null : SCOPES[item.scope], plural(item.inserted, 'new item')].filter(Boolean).join(' · ')}</span>
                </LinkRow>
              ))}
              <LinkRow href="#automations/collection">Collection history</LinkRow>
              {!refreshes.items.length && <Row label="Nothing yet" />}
              {refreshes.nextOffset !== null && <ActionRow disabled={busy} onClick={more}>Show more</ActionRow>}
            </Section>
          </div>
        )}
      </div>
    </div>
  );
}

const CONNECTION_SETTINGS: Record<string, string> = { rss: 'library', podcast: 'podcasts', youtube: 'account-youtube', x: 'account-x', bluesky: 'account-bluesky', mastodon: 'account-mastodon' };
const SECTION_ICONS: Record<string, RowIcon> = { rss: Rss, podcast: AudioLines, youtube: YouTubeGlyph, x: XGlyph, bluesky: BlueskyGlyph, mastodon: MastodonGlyph };
const STOPPED: Record<string, string> = { x_collection_off: 'Off, because X collection is off', x_schedule_off: 'Off, because X only refreshes when you ask' };
const hoursText = (hours: readonly number[]) => hours.length ? `Every day at ${hours.map(hourLabel).join(', ')}` : 'Only when you ask';
const nextText = (at: string | null) => at ? `Next ${moment(at)}` : '';
/** "07:30" as 7:30am, beside the hours above, which read 7am. */
const clockText = (at: string) => {
  const [hour = 0, minute = 0] = at.split(':').map(Number);
  return minute ? hourLabel(hour).replace(/(am|pm)$/, `:${String(minute).padStart(2, '0')}$1`) : hourLabel(hour);
};

/** What the app's schedule does by itself besides automations. Each row opens the place it's set, because this only shows them. */
function ScheduledJobs({ items }: { items: ScheduledJob[] }) {
  const { openSettings, openSourceSettings } = useApp();
  const of = <K extends ScheduledJob['kind']>(kind: K) => items.filter((item): item is Extract<ScheduledJob, { kind: K }> => item.kind === kind);
  const refresh = [...of('refresh'), ...of('section'), ...of('source')];
  const downloads = of('downloads');
  const follows = of('follows');
  const cleanup = of('cleanup');
  const home = of('home');
  const sections = [refresh.length > 0, downloads.length > 0, follows.length > 0, cleanup.length > 0];
  const last = sections.lastIndexOf(true);
  const footer = (index: number) => index === last ? 'These collect and tidy your library, and none of them asks a model. Open one to change it where it’s set.' : undefined;
  return (
    <>
      {refresh.length > 0 && (
        <Section title="Refresh" footer={footer(0)}>
          {refresh.map(item => item.kind === 'refresh' ? (
            <LinkRow key="refresh" icon={RefreshCw} href="#settings/library" detail={nextText(item.nextAt)}>
              <span className="form-link-title">Default</span>
              <span className="hint">{hoursText(item.hours)}</span>
            </LinkRow>
          ) : item.kind === 'section' ? (
            <LinkRow key={`section:${item.section}`} icon={SECTION_ICONS[item.section] ?? Clock} href={`#settings/${CONNECTION_SETTINGS[item.section] ?? 'library'}`} onClick={event => { event.preventDefault(); openSettings((CONNECTION_SETTINGS[item.section] ?? 'library') as never, item.section === 'rss' ? 'settings-websites' : undefined); }} detail={nextText(item.nextAt)}>
              <span className="form-link-title">{SECTION_NAMES[item.section]}</span>
              <span className="hint">{item.from === 'default' ? 'Same as default' : hoursText(item.hours)}</span>
            </LinkRow>
          ) : (
            <LinkRow key={`source:${item.sourceId}`} icon={SECTION_ICONS[item.section] ?? Clock} href={`#connection/source/${encodeURIComponent(item.sourceId)}`} onClick={event => { event.preventDefault(); openSourceSettings(item.sourceId); }} detail={nextText(item.nextAt)}>
              <span className="form-link-title">{item.name}</span>
              <span className="hint">{hoursText(item.hours)}</span>
            </LinkRow>
          ))}
        </Section>
      )}
      {downloads.length > 0 && (
        <Section title="Podcast downloads" footer={footer(1)}>
          {downloads.map(item => (
            <LinkRow key={item.sourceId} icon={Download} href={`#connection/source/${encodeURIComponent(item.sourceId)}?from=podcasts`} onClick={event => { event.preventDefault(); openSourceSettings(item.sourceId); }} detail={nextText(item.nextAt)}>
              <span className="form-link-title">{item.name}</span>
              <span className="hint">{hoursText(item.hours)}</span>
            </LinkRow>
          ))}
        </Section>
      )}
      {follows.length > 0 && (
        <Section title="Account checks" footer={footer(2)}>
          {follows.map(item => (
            <LinkRow key={item.provider} icon={SECTION_ICONS[item.provider] ?? Clock} href={`#settings/${CONNECTION_SETTINGS[item.provider] ?? 'library'}`} onClick={event => { event.preventDefault(); openSettings((CONNECTION_SETTINGS[item.provider] ?? 'library') as never); }} detail={item.stopped ? 'Off' : nextText(item.nextAt)}>
              <span className="form-link-title">{FOLLOW_CHECKS[item.provider]}</span>
              <span className="hint">{item.stopped ? STOPPED[item.stopped] : `${item.everyHours >= 168 ? 'Once a week' : 'Once a day'}, with a refresh`}{item.provider === 'x' && !item.stopped ? ' · X charges for each person' : ''}</span>
            </LinkRow>
          ))}
        </Section>
      )}
      {cleanup.map(item => (
        <Section key="cleanup" title="Clean up" footer={footer(3)}>
          <LinkRow icon={Archive} href="#settings/library" detail={nextText(item.nextAt)}>
            <span className="form-link-title">Keep rules</span>
            <span className="hint">Once a day, with the first refresh{item.lastAt ? ` · Last ${moment(item.lastAt)}` : ''}</span>
          </LinkRow>
        </Section>
      ))}
      {home.length > 0 && (
        <Section title="Home designs" footer="Each design shows from its time until the next, on the computer’s clock, whether or not anything refreshes. It asks no model.">
          {home.map(item => (
            <LinkRow key={item.at} icon={CalendarClock} href="#settings/home" detail={item.showing ? 'Showing now' : nextText(item.nextAt)}>
              <span className="form-link-title">{item.name}</span>
              <span className="hint">Every day from {clockText(item.at)}</span>
            </LinkRow>
          ))}
        </Section>
      )}
    </>
  );
}

const FEW = 10;

/** One refresh from the log: what it set out to do, what it brought, and what failed, grouped by cause. */
function RefreshPage({ id }: { id: string }) {
  const { epoch, fail, openSourceSettings } = useApp();
  const [detail, setDetail] = useState<RefreshRunDetail | null>(null);
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    void api<RefreshRunDetail>(`/refreshes/${encodeURIComponent(id)}`).then(setDetail).catch(error => {
      if (error instanceof Error && /isn.t in the log/.test(error.message)) setGone(true);
      else fail(error);
    });
  }, [epoch, fail, id]);
  const head = (
    <div className="pane-head" data-tauri-drag-region>
      <div className="pane-title"><h1>Refresh</h1>{detail && <p>{moment(detail.startedAt)}</p>}</div>
    </div>
  );
  if (!detail) return <div className="single form-page">{head}{gone && <div className="single-scroll"><div className="form-column"><Section footer="The log keeps refreshes for 30 days."><Row label="This refresh isn’t in the log any more." /><LinkRow href="#automations">Recent refreshes</LinkRow></Section></div></div>}</div>;
  const groups = failureGroups(detail.failures);
  const waiting = Object.entries(detail.waited).filter(([, count]) => count > 0);
  const seconds = Math.max(0, Math.round((Date.parse(detail.finishedAt) - Date.parse(detail.startedAt)) / 1000));
  return (
    <div className="single form-page">
      {head}
      <div className="single-scroll">
        <div className="form-column">
          <Section>
            <StatusRow aligned state={detail.failed ? 'problem' : waiting.length ? 'off' : 'on'}>{runCounts(detail)}</StatusRow>
            <Row icon={Clock} label="Started">{STARTED_BY[detail.startedBy]}</Row>
            <Row icon={RefreshCw} label="Collected">{SCOPES[detail.scope]}</Row>
            <Row icon={CircleCheck} label="Refreshed">{detail.ok.toLocaleString()}</Row>
            <Row icon={Inbox} label="New items">{detail.inserted.toLocaleString()}</Row>
            <Row icon={Timer} label="Took">{seconds < 60 ? plural(seconds, 'second') : plural(Math.round(seconds / 60), 'minute')}</Row>
          </Section>
          {groups.map((group, index) => {
            const linked = group.failures.filter(failure => failure.sourceId !== null);
            const shown = open.has(index) ? linked : linked.slice(0, FEW);
            return (
              <Section key={`${group.kind}:${group.section}:${group.error}`} title={group.kind === 'follows' ? 'Account checks' : SECTION_NAMES[group.section] ?? group.section}>
                <StatusRow aligned state="problem" hint={group.error}>{groupTitle(group)}</StatusRow>
                {shown.map(failure => (
                  <LinkRow key={failure.sourceId} icon={SECTION_ICONS[group.section] ?? Clock} href={`#connection/source/${encodeURIComponent(failure.sourceId!)}`} onClick={event => { event.preventDefault(); openSourceSettings(failure.sourceId!); }}>{failure.name}</LinkRow>
                ))}
                {shown.length < linked.length && <ActionRow onClick={() => setOpen(current => new Set([...current, index]))}>Show all {linked.length.toLocaleString()}</ActionRow>}
              </Section>
            );
          })}
          <CollectionHistory runId={id} />
          {detail.unlisted > 0 && <Section><Row label={`${plural(detail.unlisted, 'more failure')} not listed`} hint="The log keeps the first 200 of one refresh." /></Section>}
          {waiting.length > 0 && (
            <Section title="Waiting">
              {waiting.map(([section, count]) => <Row key={section} icon={SECTION_ICONS[section] ?? Clock} label={SECTION_NAMES[section] ?? section}>{sourcesIn(section, count)}</Row>)}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function DigestShows({ selected, onChange }: { selected: string[]; onChange(ids: string[]): void }) {
  const { sources } = useApp();
  const [filter, setFilter] = useState('');
  const shows = sources.filter(source => source.connectorId === 'podcast');
  const query = filter.trim().toLocaleLowerCase();
  const visible = shows.filter(show => `${show.name} ${show.where ?? ''}`.toLocaleLowerCase().includes(query));
  const followed = new Set(shows.map(show => show.id));
  const missing = selected.filter(id => !followed.has(id));
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter(other => other !== id) : [...selected, id]);
  return <Section title="Shows" aside={selected.length ? `${selected.length} selected` : undefined} footer="Choose at least one show. Each run covers episodes published yesterday in this computer’s time zone.">
    {shows.length > 10 && <Row label="Find a show" htmlFor="digest-show-filter" stacked><input type="search" id="digest-show-filter" value={filter} onChange={event => setFilter(event.currentTarget.value)} /></Row>}
    {visible.map(show => <Row key={show.id} htmlFor={`digest-show-${show.id}`} label={show.name} hint={[show.where, show.enabled ? '' : 'Paused'].filter(Boolean).join(' · ')}>
      <input id={`digest-show-${show.id}`} type="checkbox" checked={selected.includes(show.id)} disabled={selected.length >= MAX_DIGEST_SHOWS && !selected.includes(show.id)} onChange={() => toggle(show.id)} />
    </Row>)}
    {missing.map(id => <Row key={id} htmlFor={`digest-show-${id}`} label="Show no longer in your subscriptions">
      <input id={`digest-show-${id}`} type="checkbox" checked onChange={() => toggle(id)} />
    </Row>)}
    {!shows.length && <LinkRow icon={Plus} href="#connections">Add a podcast in Connections</LinkRow>}
    {shows.length > 0 && !visible.length && <Row label="No matching shows" />}
  </Section>;
}

function AutomationPage({ id }: { id: string }) {
  const { epoch, fail, navigate, announce, sources } = useApp();
  const agentStatus = useAgentStatus();
  const hasReadyAgent = agentStatus.runtimes.some(entry => entry.ready);
  const newDigest = id === 'new-podcast-digest';
  const starterRoute = id.startsWith('new-starter-');
  const starter = starterRoute ? RESEARCH_STARTERS.find(entry => entry.id === id.slice('new-starter-'.length)) : undefined;
  const unknownStarter = starterRoute && !starter;
  const creating = id === 'new' || newDigest || Boolean(starter);
  const initialDraft = (): Draft => {
    if (newDigest) return DIGEST;
    if (starter) return { ...BLANK, ...starter.draft };
    if (id === 'new') {
      const pending = peekPendingAutomationDraft();
      if (pending) return { ...BLANK, name: pending.name, instruction: pending.instruction, target: pending.target ?? 'note' };
    }
    return BLANK;
  };
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [runs, setRuns] = useState<Page<AgentChat> | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [extraNote, setExtraNote] = useState<Note | null>(null);
  const [scheduled, setScheduled] = useState(true);
  const [draft, setDraft] = useState<Draft>(initialDraft);
  const [confirmEndpoint, setConfirmEndpoint] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, run] = useTask();
  const dirtyRef = useRef(false);
  const models = useModels(draft.runtime ?? undefined);
  useEffect(() => {
    dirtyRef.current = false;
    if (id === 'new') clearPendingAutomationDraft();
  }, [id]);
  useEffect(() => {
    void api<Page<Note>>('/notes?limit=100').then(page => setNotes(page.items)).catch(() => {});
  }, [epoch]);
  useEffect(() => {
    const destId = draft.destinationNoteId;
    if (!destId || notes.some(note => note.id === destId)) { setExtraNote(null); return; }
    let live = true;
    void api<Note>(`/notes/${encodeURIComponent(destId)}`)
      .then(note => { if (live) setExtraNote(note); })
      .catch(() => { if (live) setExtraNote(null); });
    return () => { live = false; };
  }, [draft.destinationNoteId, notes]);
  const load = useCallback(async () => {
    const [read, list] = await Promise.all([agentApi<{ automation: Automation; runs: Page<AgentChat> }>(`/agent/automations/${encodeURIComponent(id)}?limit=20`), agentApi<AutomationList>('/agent/automations')]);
    setAutomation(read.automation);
    setRuns(read.runs);
    setScheduled(list.scheduled);
    if (!dirtyRef.current) setDraft(draftOf(read.automation));
  }, [id]);
  useEffect(() => {
    if (unknownStarter) return;
    if (creating) void agentApi<AutomationList>('/agent/automations').then(list => setScheduled(list.scheduled)).catch(fail);
    else void load().catch(fail);
  }, [creating, epoch, fail, load, unknownStarter]);
  // A run in progress writes its answer as it goes, so the page looks again until it's done.
  useEffect(() => {
    if (!automation?.running) return;
    const timer = setTimeout(() => void load().catch(() => {}), 1500);
    return () => clearTimeout(timer);
  }, [automation, load]);

  const saved = automation ? draftOf(automation) : newDigest ? DIGEST : starter ? { ...BLANK, ...starter.draft } : BLANK;
  const normalizedDraft = normalizeDraft(draft);
  const normalizedSaved = normalizeDraft(saved);
  const needsEndpointConfirm = Boolean(!creating && automation?.localModelEndpointMismatch && automation.localModelEndpointId && (draft.runtime === 'local-model' || draft.runtime === null));
  const changed = JSON.stringify(normalizedDraft) !== JSON.stringify(normalizedSaved) || (needsEndpointConfirm && confirmEndpoint);
  useEffect(() => { dirtyRef.current = automation !== null && changed; }, [automation, changed]);
  useEffect(() => { setConfirmEndpoint(false); }, [id, automation?.localModelEndpointId, automation?.localModelEndpointMismatch]);

  if (unknownStarter) {
    return (
      <div className="single form-page">
        <div className="pane-head" data-tauri-drag-region><div className="pane-title"><h1>Automation</h1></div></div>
        <div className="single-scroll"><div className="form-column"><Section><Row label="That starter does not exist." /><LinkRow href="#automations">Back to Automations</LinkRow></Section></div></div>
      </div>
    );
  }
  if (!creating && !automation) return <div className="single form-page"><div className="pane-head" data-tauri-drag-region><div className="pane-title"><h1>Automation</h1></div></div></div>;

  const complete = normalizedDraft.name && normalizedDraft.instruction && normalizedDraft.hours.length && normalizedDraft.days.length && (!normalizedDraft.podcastShows || normalizedDraft.podcastShows.length);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    dirtyRef.current = true;
    setDraft(current => ({ ...current, [key]: value }));
  };
  const setScope = (patch: Partial<AutomationScope>) => {
    set('scope', cleanScope({ ...(draft.scope ?? {}), ...patch }));
  };
  const toggleScopeConnector = (value: AutomationConnector) => {
    const list = draft.scope?.connectors ?? [];
    const next = list.includes(value) ? list.filter(entry => entry !== value) : [...list, value];
    setScope({ connectors: next.length ? next : undefined });
  };
  const toggleScopeFolder = (folder: string) => {
    const list = draft.scope?.folders ?? [];
    const lower = folder.toLocaleLowerCase();
    const exists = list.some(entry => entry.toLocaleLowerCase() === lower);
    if (!exists && list.length >= 20) return;
    const next = exists ? list.filter(entry => entry.toLocaleLowerCase() !== lower) : [...list, folder];
    setScope({ folders: next.length ? next : undefined });
  };
  const toggle = (key: 'hours' | 'days', value: number) => set(key, draft[key].includes(value) ? draft[key].filter(entry => entry !== value) : [...draft[key], value].sort((a, b) => a - b));
  const folderMap = new Map<string, string>();
  for (const source of sources) {
    if (source.folder && !folderMap.has(source.folder.toLocaleLowerCase())) folderMap.set(source.folder.toLocaleLowerCase(), source.folder);
  }
  for (const selected of draft.scope?.folders ?? []) {
    if (!folderMap.has(selected.toLocaleLowerCase())) folderMap.set(selected.toLocaleLowerCase(), selected);
  }
  const folders = [...folderMap.values()].sort((a, b) => a.localeCompare(b));
  const selectableModels = models.filter(entry => !entry.isDefault);
  const noteOptions = extraNote && !notes.some(note => note.id === extraNote.id) ? [extraNote, ...notes] : notes;
  const missingDestNote = Boolean(draft.destinationNoteId && !noteOptions.some(note => note.id === draft.destinationNoteId));
  const save = () => void run(async () => {
    if (creating) {
      const made = await agentApi<Automation>('/agent/automations', { method: 'POST', body: normalizedDraft });
      announce('Automation added.');
      navigate(`automations/${encodeURIComponent(made.id)}`, { replace: true });
      return;
    }
    const change: Record<string, unknown> = Object.fromEntries(Object.entries(normalizedDraft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(normalizedSaved[key as keyof Draft])));
    if (needsEndpointConfirm && confirmEndpoint && automation?.localModelEndpointId) {
      change.confirmLocalModelEndpoint = automation.localModelEndpointId;
    }
    if (!Object.keys(change).length) {
      dirtyRef.current = false;
      setDraft(saved);
      return;
    }
    const updated = await agentApi<Automation>(`/agent/automations/${encodeURIComponent(id)}`, { method: 'PATCH', body: change });
    dirtyRef.current = false;
    setConfirmEndpoint(false);
    setAutomation(updated);
    setDraft(draftOf(updated));
    announce('Saved.');
  });
  const runNow = () => void run(async () => {
    const { chatId } = await agentApi<{ chatId: string }>(`/agent/automations/${encodeURIComponent(id)}/run`, { method: 'POST', body: {} });
    navigate(`agent/${encodeURIComponent(chatId)}`);
  });
  const remove = () => void run(async () => {
    await agentApi(`/agent/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    announce('Automation deleted. Its runs are still in the library.');
    navigate('automations', { replace: true });
  });

  const targetHint = draft.target === 'home'
    ? 'It can change Home at once, as asking from Home does. New wording after it reads a post waits as a card.'
    : draft.target === 'note'
      ? 'Its answer is saved directly into Notes as a briefing, or appended to a living dossier note.'
      : 'Its answer is kept as a run chat.';

  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="pane-title"><h1>{newDigest ? PODCAST_DIGEST_STARTER.name : starter ? starter.name : creating ? 'New automation' : automation!.name}</h1>{automation && <p>{automation.enabled ? scheduleText(automation) : 'Off'}</p>}</div>
      </div>
      <div className="single-scroll">
        <div className="form-column">
          {id === 'new' && !draft.instruction && hasReadyAgent && (
            <Section>
              <LinkRow icon={MessageSquare} href="#agent" onClick={event => { event.preventDefault(); openAgentDraft(CREATE_AUTOMATION, navigate, 'automation'); }}>
                <span className="form-link-title">Create with chat</span>
                <span className="hint">Describe what to run and when, then review the card before saving.</span>
              </LinkRow>
            </Section>
          )}
          {id === 'new' && !draft.instruction && <AutomationStarters />}
          {draft.podcastShows && <DigestShows selected={draft.podcastShows} onChange={shows => set('podcastShows', shows)} />}
          <Section title="Request" footer={draft.podcastShows ? 'Each digest is saved under Runs. Reading an hour of transcript uses roughly 12,000–15,000 tokens on your agent plan.' : 'These are your words, sent to the agent each time it runs. Reads and research happen then. Anything else it wants to do waits as a card in that run until you click it.'}>
            <Row label="Name" htmlFor="automation-name" icon={Tag} stacked>
              <input id="automation-name" value={draft.name} maxLength={80} autoComplete="off" placeholder="Morning digest" onChange={event => set('name', event.currentTarget.value)} />
            </Row>
            <Row label="What to do" htmlFor="automation-words" icon={MessageSquareText} stacked>
              <textarea id="automation-words" value={draft.instruction} maxLength={4000} rows={4} placeholder="Sum up what came in overnight, newest first." onChange={event => set('instruction', event.currentTarget.value)} />
            </Row>
            {!draft.podcastShows && <Row label="Works on" htmlFor="automation-target" icon={draft.target === 'home' ? House : draft.target === 'note' ? FileText : MessageSquare} hint={targetHint}>
              <select id="automation-target" value={draft.target} onChange={event => {
                const next = event.currentTarget.value as AutomationTarget;
                dirtyRef.current = true;
                setDraft(current => ({ ...current, target: next, destinationNoteId: next === 'note' ? current.destinationNoteId : null }));
              }}>
                <option value="chat">A chat</option>
                <option value="note">Notes (briefing)</option>
                <option value="home">Home</option>
              </select>
            </Row>}
            {!draft.podcastShows && draft.target === 'note' && (
              <Row label="Save into" htmlFor="automation-note" icon={BookOpen} hint="Choose an existing note to append dated sections into a living dossier, or create a new dated note each run.">
                <select id="automation-note" value={draft.destinationNoteId ?? ''} onChange={event => set('destinationNoteId', event.currentTarget.value || null)}>
                  <option value="">New dated note each run</option>
                  {missingDestNote && <option value={draft.destinationNoteId!}>Note no longer exists</option>}
                  {noteOptions.map(note => <option key={note.id} value={note.id}>{note.title}</option>)}
                </select>
              </Row>
            )}
            {agentStatus.runtimes.length > 0 && (
              <Row label="Agent" htmlFor="automation-runtime" icon={Cpu} hint="Leave Automatic to use the first ready agent. Choose a specific agent to pin a model.">
                <select id="automation-runtime" value={draft.runtime ?? ''} onChange={event => {
                  const next = event.currentTarget.value || null;
                  dirtyRef.current = true;
                  setDraft(current => ({ ...current, runtime: next, model: null }));
                }}>
                  <option value="">Automatic</option>
                  {agentStatus.runtimes.map(rt => <option key={rt.id} value={rt.id} disabled={!rt.ready && draft.runtime !== rt.id}>{rt.name}{rt.ready ? '' : ' (not ready)'}</option>)}
                </select>
              </Row>
            )}
            {draft.runtime && (selectableModels.length > 0 || draft.model) && (
              <Row label="Model" htmlFor="automation-model" icon={Cpu}>
                <select id="automation-model" value={draft.model ?? ''} onChange={event => set('model', event.currentTarget.value || null)}>
                  <option value="">Default</option>
                  {draft.model && !selectableModels.some(entry => entry.id === draft.model) && <option value={draft.model}>{draft.model} (unavailable)</option>}
                  {selectableModels.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                </select>
              </Row>
            )}
          </Section>

          {!draft.podcastShows && (
            <Section title="Scope" footer="Optional filters suggest what the automation focuses on and let scheduled runs skip calling the model when nothing new matches.">
              <Row label="Time window" htmlFor="automation-window" icon={Clock}>
                <select id="automation-window" value={draft.scope?.window ?? ''} onChange={event => setScope({ window: (event.currentTarget.value || undefined) as AutomationWindow | undefined })}>
                  {SCOPE_WINDOWS.map(entry => <option key={entry.id || 'any'} value={entry.id}>{entry.label}</option>)}
                </select>
              </Row>
              <Row label="Sections" icon={Filter} stacked>
                <div className="scope-chips" role="group" aria-label="Sections">
                  {SCOPE_CONNECTORS.map(entry => {
                    const on = Boolean(draft.scope?.connectors?.includes(entry.id));
                    return <button key={entry.id} type="button" className={`scope-chip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => toggleScopeConnector(entry.id)}>{entry.label}</button>;
                  })}
                </div>
              </Row>
              {folders.length > 0 && (
                <Row label="Folders" icon={Folder} stacked>
                  <div className="scope-chips" role="group" aria-label="Folders">
                    {folders.map(folder => {
                      const lower = folder.toLocaleLowerCase();
                      const on = Boolean(draft.scope?.folders?.some(entry => entry.toLocaleLowerCase() === lower));
                      const atMax = !on && (draft.scope?.folders?.length ?? 0) >= 20;
                      return <button key={folder} type="button" className={`scope-chip${on ? ' is-on' : ''}`} aria-pressed={on} disabled={atMax} onClick={() => toggleScopeFolder(folder)}>{folder}</button>;
                    })}
                  </div>
                </Row>
              )}
              {draft.scope?.sourceIds && draft.scope.sourceIds.length > 0 && (
                <Row label="Selected sources" icon={Rss} hint={`${plural(draft.scope.sourceIds.length, 'source')} pinned to this scope.`}>
                  <button type="button" className="btn" onClick={() => setScope({ sourceIds: undefined })}>Clear sources</button>
                </Row>
              )}
              <Switch label="Saved items only" checked={Boolean(draft.scope?.savedOnly)} onChange={next => setScope({ savedOnly: next || undefined })} />
              <Switch label="Unread items only" checked={Boolean(draft.scope?.unreadOnly)} onChange={next => setScope({ unreadOnly: next || undefined })} />
              <Switch label="Skip scheduled run if nothing matches" hint="Saves agent usage when no new items match this scope." checked={Boolean(draft.scope?.skipIfEmpty)} onChange={next => setScope({ skipIfEmpty: next || undefined })} />
            </Section>
          )}

          <Section title="When" footer={!scheduled ? NOT_SCHEDULED : !creating && automation?.enabled && automation.nextRunAt ? `Next ${moment(automation.nextRunAt)}.` : undefined}>
            <Switch icon={Power} label="On" hint="Runs at these times while this computer is awake. A time missed while it slept runs once when it wakes." checked={draft.enabled} onChange={next => set('enabled', next)} />
            <Row label="Days" icon={CalendarDays}>
              <div className="segmented" role="group" aria-label="Days">
                {DAYS.map((day, index) => <button key={day} type="button" aria-pressed={draft.days.includes(index)} aria-label={DAY_NAMES[index]} title={DAY_NAMES[index]} onClick={() => toggle('days', index)}>{day}</button>)}
              </div>
            </Row>
            <Row label="Hours" icon={Clock} stacked hint={draft.hours.length && draft.days.length ? scheduleText(draft) : 'Choose at least one day and one hour.'}>
              <HourPicker hours={draft.hours} label="Hours" onToggle={hour => toggle('hours', hour)} />
            </Row>
            {(() => {
              const selectedRuntime = draft.runtime ? agentStatus.runtimes.find(r => r.id === draft.runtime) : agentStatus.runtimes.find(r => r.ready);
              const claudeSubOnly = selectedRuntime?.id === 'claude-code' && selectedRuntime.method === 'subscription'
                && (draft.runtime === 'claude-code' || !agentStatus.runtimes.some(r => r.ready && !(r.id === 'claude-code' && r.method === 'subscription')));
              return claudeSubOnly ? (
                <p className="hint">Scheduled runs cannot use a Claude consumer subscription. Add an Anthropic API key in Settings → API Providers, or choose another agent for scheduled runs (Run now still works).</p>
              ) : null;
            })()}
            {needsEndpointConfirm && (
              <Switch
                label="Allow this automation on the current local model server"
                hint="The local model server changed since this automation was saved (or was restored from a backup). Review its instruction above and confirm before running or enabling it on the current server."
                checked={confirmEndpoint}
                onChange={setConfirmEndpoint}
              />
            )}
          </Section>

          {(creating || changed) && (
            <div className="form-buttons">
              {creating ? <a className="btn" href="#automations">Cancel</a> : <button type="button" className="btn" disabled={busy} onClick={() => { dirtyRef.current = false; setConfirmEndpoint(false); setDraft(saved); }}>Cancel</button>}
              <button type="button" className="btn btn-primary" disabled={busy || !complete} onClick={save}>{creating ? 'Add automation' : 'Save'}</button>
            </div>
          )}

          {automation && (
            <Section title="Runs" footer={RUNS_ON_PLAN}>
              {automation.lastRunAt && <StatusRow aligned state={automation.lastError ? 'problem' : automation.running ? 'on' : 'off'} hint={automation.lastError ?? undefined}>{automation.running ? 'Running now' : `Last ran ${moment(automation.lastRunAt)}`}</StatusRow>}
              {automation.lastNoteId && <LinkRow icon={FileText} href={`#agent/note/${encodeURIComponent(automation.lastNoteId)}`}>Latest briefing note</LinkRow>}
              {automation.waiting > 0 && <Row icon={Inbox} label={`${plural(automation.waiting, 'card')} waiting for you`} hint="Open a run to see them." />}
              <ActionRow icon={Play} disabled={busy || automation.running || changed} onClick={runNow} title={changed ? 'Save first' : undefined}>Run now</ActionRow>
              {runs?.items.map(chat => <LinkRow key={chat.id} icon={Clock} href={`#agent/${encodeURIComponent(chat.id)}`}>{moment(chat.createdAt)}</LinkRow>)}
            </Section>
          )}

          {automation && (
            <Section footer="Its runs stay in the library, as chats you can still open and search.">
              {deleting
                ? <>
                    <Row label={`Delete “${automation.name}”?`} />
                    <ActionRow icon={Trash2} danger disabled={busy || automation.running} onClick={remove}>Delete automation</ActionRow>
                    <ActionRow disabled={busy} onClick={() => setDeleting(false)}>Cancel</ActionRow>
                  </>
                : <ActionRow icon={Trash2} danger disabled={busy} onClick={() => setDeleting(true)}>Delete automation…</ActionRow>}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
