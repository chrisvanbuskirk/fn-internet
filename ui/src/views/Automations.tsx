import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_DIGEST_SHOWS, PODCAST_DIGEST_STARTER } from '../../../src/core/podcast-digest.ts';
import { Archive, AudioLines, CalendarClock, CalendarDays, CircleAlert, CircleCheck, Clock, Download, House, Inbox, MessageSquare, MessageSquareText, Play, Plus, Power, RefreshCw, Rss, Tag, Timer, Trash2 } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { hourLabel, moment, plural } from '../lib/format.ts';
import { runCounts, failureGroups, FOLLOW_CHECKS, groupTitle, SCOPES, SECTION_NAMES, sourcesIn, STARTED_BY } from '../lib/refresh.ts';
import type { AgentChat, Automation, AutomationList, Page, RefreshRun, RefreshRunDetail, ScheduledJob, ScheduleOverview } from '../lib/types.ts';
import { ActionRow, LinkRow, Row, Section, StatusRow, type RowIcon } from '../components/form.tsx';
import { CollectionHistory } from '../components/CollectionHistory.tsx';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from '../components/glyphs.tsx';
import { Switch } from '../components/ui.tsx';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((value, index) => value === b[index]);
const RUNS_ON_PLAN = 'Interactive runs use your agent sign-in or API key. Scheduled Claude automations require an Anthropic API key.';
const NOT_SCHEDULED = 'Automations run on their own only while Refresh automatically is on, in Settings. Run now still works.';

function daysText(days: readonly number[]): string {
  if (same(days, EVERY_DAY)) return 'Every day';
  if (same(days, WEEKDAYS)) return 'Weekdays';
  if (same(days, [0, 6])) return 'Weekends';
  return days.map(day => DAYS[day]).join(', ');
}

export function scheduleText(automation: Pick<Automation, 'hours' | 'days'>): string {
  return `${daysText(automation.days)} at ${automation.hours.map(hourLabel).join(', ')}`;
}

type Draft = Pick<Automation, 'name' | 'instruction' | 'target' | 'hours' | 'days' | 'enabled' | 'podcastShows'>;
const BLANK: Draft = { name: '', instruction: '', target: 'chat', hours: [7], days: EVERY_DAY, enabled: true };
const DIGEST: Draft = { ...BLANK, name: PODCAST_DIGEST_STARTER.name, instruction: PODCAST_DIGEST_STARTER.instruction, hours: [PODCAST_DIGEST_STARTER.hour], podcastShows: [] };
const draftOf = ({ name, instruction, target, hours, days, enabled, podcastShows }: Automation): Draft => ({ name, instruction, target, hours, days, enabled, ...(podcastShows && { podcastShows }) });

function PodcastDigestStarter() {
  return <Section title="Starters">
    <LinkRow icon={AudioLines} href="#automations/new-podcast-digest">
      <span className="form-link-title">{PODCAST_DIGEST_STARTER.name}</span>
      <span className="hint">Summarize new episodes from shows you choose.</span>
    </LinkRow>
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
  const { epoch, fail } = useApp();
  const [list, setList] = useState<AutomationList | null>(null);
  const [others, setOthers] = useState<ScheduleOverview | null>(null);
  const [refreshes, setRefreshes] = useState<Page<RefreshRun> | null>(null);
  const [busy, run] = useTask();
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
            {!(list.scheduled && others.scheduled) && <Section><StatusRow aligned state="off" hint={`Nothing on this page runs on its own while Refresh automatically is off, in Settings${others.items.some(item => item.kind === 'home') ? ', except Home’s designs, which follow the clock' : ''}. Run now and refreshing by hand still work.`}>Not running on a schedule</StatusRow></Section>}
            <Section footer={list.items.length ? RUNS_ON_PLAN : `A request you write once, that the agent runs at the times you choose. ${RUNS_ON_PLAN}`}>
              {list.items.map(automation => (
                <LinkRow key={automation.id} icon={automation.target === 'home' ? House : MessageSquare} href={`#automations/${encodeURIComponent(automation.id)}`} detail={automation.running ? 'Running…' : automation.waiting ? `${plural(automation.waiting, 'card')} waiting` : automation.enabled ? (automation.nextRunAt ? `Next ${moment(automation.nextRunAt)}` : '') : 'Off'}>
                  <span className="form-link-title">{automation.name}</span>
                  <span className="hint">{scheduleText(automation)}{automation.target === 'home' ? ' · Home' : ''}</span>
                </LinkRow>
              ))}
              {!list.items.length && <LinkRow icon={Plus} href="#automations/new"><span className="form-link-title">New automation</span></LinkRow>}
            </Section>
            <PodcastDigestStarter />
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

const CONNECTION: Record<string, string> = { rss: 'websites', podcast: 'podcasts', youtube: 'youtube', x: 'x', bluesky: 'bluesky', mastodon: 'mastodon' };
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
  const { openSourceSettings } = useApp();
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
            <LinkRow key={`section:${item.section}`} icon={SECTION_ICONS[item.section] ?? Clock} href={`#connection/${CONNECTION[item.section]}`} detail={nextText(item.nextAt)}>
              <span className="form-link-title">{SECTION_NAMES[item.section]}</span>
              <span className="hint">{item.from === 'default' ? 'Same as default' : hoursText(item.hours)}</span>
            </LinkRow>
          ) : (
            <LinkRow key={`source:${item.sourceId}`} icon={SECTION_ICONS[item.section] ?? Clock} href={`#connection/source/${encodeURIComponent(item.sourceId)}?from=${CONNECTION[item.section] ?? 'websites'}`} onClick={event => { event.preventDefault(); openSourceSettings(item.sourceId); }} detail={nextText(item.nextAt)}>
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
            <LinkRow key={item.provider} icon={SECTION_ICONS[item.provider] ?? Clock} href={`#connection/${CONNECTION[item.provider]}`} detail={item.stopped ? 'Off' : nextText(item.nextAt)}>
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
                  <LinkRow key={failure.sourceId} icon={SECTION_ICONS[group.section] ?? Clock} href={`#connection/source/${encodeURIComponent(failure.sourceId!)}?from=${CONNECTION[group.section] ?? 'websites'}`} onClick={event => { event.preventDefault(); openSourceSettings(failure.sourceId!); }}>{failure.name}</LinkRow>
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
  const { epoch, fail, navigate, announce } = useApp();
  const newDigest = id === 'new-podcast-digest';
  const creating = id === 'new' || newDigest;
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [runs, setRuns] = useState<Page<AgentChat> | null>(null);
  const [scheduled, setScheduled] = useState(true);
  const [draft, setDraft] = useState<Draft>(newDigest ? DIGEST : BLANK);
  const [deleting, setDeleting] = useState(false);
  const [busy, run] = useTask();
  const dirtyRef = useRef(false);
  useEffect(() => { dirtyRef.current = false; }, [id]);
  const load = useCallback(async () => {
    const [read, list] = await Promise.all([agentApi<{ automation: Automation; runs: Page<AgentChat> }>(`/agent/automations/${encodeURIComponent(id)}?limit=20`), agentApi<AutomationList>('/agent/automations')]);
    setAutomation(read.automation);
    setRuns(read.runs);
    setScheduled(list.scheduled);
    if (!dirtyRef.current) setDraft(draftOf(read.automation));
  }, [id]);
  useEffect(() => {
    if (creating) void agentApi<AutomationList>('/agent/automations').then(list => setScheduled(list.scheduled)).catch(fail);
    else void load().catch(fail);
  }, [creating, epoch, fail, load]);
  // A run in progress writes its answer as it goes, so the page looks again until it's done.
  useEffect(() => {
    if (!automation?.running) return;
    const timer = setTimeout(() => void load().catch(() => {}), 1500);
    return () => clearTimeout(timer);
  }, [automation, load]);
  if (!creating && !automation) return <div className="single form-page"><div className="pane-head" data-tauri-drag-region><div className="pane-title"><h1>Automation</h1></div></div></div>;

  const saved = automation ? draftOf(automation) : newDigest ? DIGEST : BLANK;
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  dirtyRef.current = automation !== null && changed;
  const complete = draft.name.trim() && draft.instruction.trim() && draft.hours.length && draft.days.length && (!draft.podcastShows || draft.podcastShows.length);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    dirtyRef.current = true;
    setDraft(current => ({ ...current, [key]: value }));
  };
  const toggle = (key: 'hours' | 'days', value: number) => set(key, draft[key].includes(value) ? draft[key].filter(entry => entry !== value) : [...draft[key], value].sort((a, b) => a - b));
  const save = () => void run(async () => {
    if (creating) {
      const made = await agentApi<Automation>('/agent/automations', { method: 'POST', body: { ...draft, name: draft.name.trim(), instruction: draft.instruction.trim() } });
      announce('Automation added.');
      navigate(`automations/${encodeURIComponent(made.id)}`, { replace: true });
      return;
    }
    const change = Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof Draft])));
    const updated = await agentApi<Automation>(`/agent/automations/${encodeURIComponent(id)}`, { method: 'PATCH', body: change });
    dirtyRef.current = false;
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

  return (
    <div className="single form-page">
      <div className="pane-head" data-tauri-drag-region>
        <div className="pane-title"><h1>{newDigest ? PODCAST_DIGEST_STARTER.name : creating ? 'New automation' : automation!.name}</h1>{automation && <p>{automation.enabled ? scheduleText(automation) : 'Off'}</p>}</div>
      </div>
      <div className="single-scroll">
        <div className="form-column">
          {id === 'new' && <PodcastDigestStarter />}
          {draft.podcastShows && <DigestShows selected={draft.podcastShows} onChange={shows => set('podcastShows', shows)} />}
          <Section title="Request" footer={draft.podcastShows ? 'Each digest is saved under Runs. Reading an hour of transcript uses roughly 12,000–15,000 tokens on your agent plan.' : 'These are your words, sent to the agent each time it runs. Reads and research happen then. Anything else it wants to do waits as a card in that run until you click it.'}>
            <Row label="Name" htmlFor="automation-name" icon={Tag} stacked>
              <input id="automation-name" value={draft.name} maxLength={80} autoComplete="off" placeholder="Morning digest" onChange={event => set('name', event.currentTarget.value)} />
            </Row>
            <Row label="What to do" htmlFor="automation-words" icon={MessageSquareText} stacked>
              <textarea id="automation-words" value={draft.instruction} maxLength={4000} rows={4} placeholder="Sum up what came in overnight, newest first." onChange={event => set('instruction', event.currentTarget.value)} />
            </Row>
            {!draft.podcastShows && <Row label="Works on" htmlFor="automation-target" icon={draft.target === 'home' ? House : MessageSquare} hint={draft.target === 'home' ? 'It can change Home at once, as asking from Home does. New wording after it reads a post waits as a card.' : 'Its answer is kept as a chat.'}>
              <select id="automation-target" value={draft.target} onChange={event => set('target', event.currentTarget.value as Draft['target'])}>
                <option value="chat">A chat</option>
                <option value="home">Home</option>
              </select>
            </Row>}
          </Section>

          <Section title="When" footer={!scheduled ? NOT_SCHEDULED : !creating && automation?.enabled && automation.nextRunAt ? `Next ${moment(automation.nextRunAt)}.` : undefined}>
            <Switch icon={Power} label="On" hint="Runs at these times while this computer is awake. A time missed while it slept runs once when it wakes." checked={draft.enabled} onChange={next => set('enabled', next)} />
            <Row label="Days" icon={CalendarDays}>
              <div className="segmented" role="group" aria-label="Days">
                {DAYS.map((day, index) => <button key={day} type="button" aria-pressed={draft.days.includes(index)} aria-label={DAY_NAMES[index]} title={DAY_NAMES[index]} onClick={() => toggle('days', index)}>{day}</button>)}
              </div>
            </Row>
            <div className="hour-grid" role="group" aria-label="Hours">
              {Array.from({ length: 24 }, (_, hour) => (
                <button key={hour} type="button" aria-pressed={draft.hours.includes(hour)} aria-label={hourLabel(hour)} title={hourLabel(hour)} onClick={() => toggle('hours', hour)}>{hour % 6 === 0 && <span>{hourLabel(hour)}</span>}</button>
              ))}
            </div>
            <p className="hint">{draft.hours.length && draft.days.length ? scheduleText(draft) : 'Choose at least one day and one hour.'}</p>
          </Section>

          {(creating || changed) && (
            <div className="form-buttons">
              {creating ? <a className="btn" href="#automations">Cancel</a> : <button type="button" className="btn" disabled={busy} onClick={() => { dirtyRef.current = false; setDraft(saved); }}>Cancel</button>}
              <button type="button" className="btn btn-primary" disabled={busy || !complete} onClick={save}>{creating ? 'Add automation' : 'Save'}</button>
            </div>
          )}

          {automation && (
            <Section title="Runs" footer={RUNS_ON_PLAN}>
              {automation.lastRunAt && <StatusRow aligned state={automation.lastError ? 'problem' : automation.running ? 'on' : 'off'} hint={automation.lastError ?? undefined}>{automation.running ? 'Running now' : `Last ran ${moment(automation.lastRunAt)}`}</StatusRow>}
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
