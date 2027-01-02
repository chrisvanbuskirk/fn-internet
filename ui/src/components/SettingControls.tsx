import { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, BookOpenText, Package, CircleStop, Clock, Download, FileCode2, FileText, Hash, Info, Link2, Moon, Power, RefreshCw, ScrollText, ServerCog, Shield, Sun } from 'lucide-react';
import { api, apiBase } from '../lib/api.ts';
import { useApp, useServerTask, useTask } from '../lib/context.ts';
import { money, moment } from '../lib/format.ts';
import { inApp, native } from '../lib/native.ts';
import { X_POST_MOST_MICROS } from '../lib/x-refresh.ts';
import { chooseReadingMode, onReadingModeChange, readingModeOn } from '../lib/reading-mode.ts';
import { onThemeChange, storedTheme, type Theme } from '../lib/theme.ts';
import type { BackgroundServer, HostSettings, Schedules, ServerInfo, UpdateState } from '../lib/types.ts';
import { PaletteTiles } from './Appearance.tsx';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { ActionRow, LinkRow, Row, Section, StatusRow, useMore, withToggle } from './form.tsx';
import { CopyValue, Switch, type Working } from './ui.tsx';

/**
 * Settings that Settings and an answer in a chat both draw, from the same stores, so both show the same value and say
 * the same things before a change. A control under an answer is the person's own click, like one in Settings.
 */

export interface HostState {
  settings: HostSettings | null;
  setSettings(next: HostSettings): void;
  info: ServerInfo | null;
  autostart: boolean;
  setAutostart(next: boolean): void;
  background: BackgroundServer | null;
  setBackground(next: BackgroundServer): void;
  theme: Theme;
}

export function useHostState(): HostState {
  const { server, epoch, fail } = useApp();
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [background, setBackground] = useState<BackgroundServer | null>(null);
  const waiting = useRef(false);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  useEffect(() => onThemeChange(setTheme), []);
  const readBackground = useCallback(() => {
    void native.backgroundServer().then(next => {
      setBackground(next);
      // The person just allowed it in System Settings, so the server this app started makes way for it.
      if (waiting.current && next.state === 'on' && !next.inUse) void native.restartServer().catch(fail);
      waiting.current = next.state === 'needs_approval';
    }).catch(() => {});
  }, [fail]);
  useEffect(readBackground, [readBackground, server.state]);
  useEffect(() => {
    window.addEventListener('focus', readBackground);
    return () => window.removeEventListener('focus', readBackground);
  }, [readBackground]);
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
  return { settings, setSettings, info, autostart, setAutostart, background, setBackground, theme };
}

export function ReadingModeSwitch() {
  const [on, setOn] = useState(readingModeOn);
  useEffect(() => onReadingModeChange(setOn), []);
  return <Switch icon={BookOpenText} label="Open pages in reading mode" hint="Shows just the article, without ads or menus, in your font, colors, and text size." more="A page with no article opens as it is. The book button on the page's bar switches between the two." checked={on} onChange={chooseReadingMode} />;
}

export function ColorThemeRows() {
  return <>
    <Row label="Light" icon={Sun}><PaletteTiles mode="light" /></Row>
    <Row label="Dark" icon={Moon}><PaletteTiles mode="dark" /></Row>
  </>;
}

/**
 * What Open at login says. With the background server in use it only brings the app back, because the server starts at
 * login by itself.
 */
const OPEN_AT_LOGIN_HINTS = {
  app: 'Opens fn internet in the menu bar or tray when you log in, without a window, so it starts collecting.',
  alone: 'Puts fn internet in the menu bar when you log in. The server starts by itself either way.',
};

/** Open at login, by itself, so the setup guide can show it beside the background server. */
export function OpenAtLoginSwitch({ host }: { host: HostState }) {
  const [busy, run] = useTask();
  return <Switch icon={Power} label="Open at login" hint={OPEN_AT_LOGIN_HINTS[host.background?.inUse ? 'alone' : 'app']} checked={host.autostart} disabled={busy}
    onChange={next => void run(async () => { host.setAutostart(await native.setAutostart(next)); })} />;
}

/**
 * What Keep running says. Turning it off is what cuts other devices off, unless the background server is in use, so the
 * hint says which.
 */
const KEEP_RUNNING_HINTS = {
  on: 'Closing the window leaves fn internet in the menu bar or tray, still collecting and answering your phones. Quit from there.',
  off: 'Closing the window quits fn internet, so it stops collecting and your phones can\'t reach the library until you open it again.',
  alone: 'Closing the window leaves fn internet in the menu bar. Turned off, closing it quits the app. The server keeps running either way.',
};

/** Keep running when the window closes. */
export function KeepRunningSwitch({ host }: { host: HostState }) {
  const [busy, run] = useTask();
  if (!host.settings) return null;
  const keepRunning = host.settings.keepRunning;
  return <Switch icon={AppWindow} label="Keep running when the window closes" hint={KEEP_RUNNING_HINTS[host.background?.inUse ? 'alone' : keepRunning ? 'on' : 'off']} checked={keepRunning} disabled={busy}
    onChange={next => void run(async () => host.setSettings(await native.updateSettings({ keepRunning: next })))} />;
}

/** Open at login and Keep running, as Settings and a chat show them. */
export function StartupSwitches({ host }: { host: HostState }) {
  if (!host.settings) return null;
  return <>
    <OpenAtLoginSwitch host={host} />
    <KeepRunningSwitch host={host} />
  </>;
}

const BACKGROUND_HINTS = {
  off: 'Quitting fn internet stops the server. Turn this on and it keeps collecting and answering your phones after you quit.',
  on: 'Quitting closes only the app. The server keeps collecting and answering your phones, starts when you log in, and starts again if it stops.',
  waiting: 'Your Mac has to allow it first: in System Settings, Login Items & Extensions, turn on fn internet.',
  failed: "It's on but didn't start, so the app is running the server until you quit. Restart the server to try again, or show the log to see why.",
};

/** About as long as the hints it stands in for, so the row keeps its height. */
const BACKGROUND_WORKING = {
  on: "Restarting the server so it runs by itself. It takes a few seconds, and your phones can't reach it until then.",
  off: "Restarting the server so it stops when you quit. It takes a few seconds, and your phones can't reach it until then.",
};

/** Whether the server runs without the app. Only where the system can do that, which Linux can't yet. */
export function BackgroundSwitch({ host }: { host: HostState }) {
  const { announce, server } = useApp();
  const [opening, open] = useTask();
  const [working, run] = useServerTask<Working>();
  const background = host.background;
  if (!background || background.state === 'unavailable') return null;
  const { state, inUse } = background;
  const hint = state === 'on' && !inUse && server.state === 'running' ? 'failed' : state === 'needs_approval' ? 'waiting' : state;
  return <>
    <Switch icon={ServerCog} label="Keep the server running after you quit" hint={BACKGROUND_HINTS[hint]} checked={state !== 'off'} working={working}
      onChange={next => void run({ to: next, says: BACKGROUND_WORKING[next ? 'on' : 'off'] }, () => native.setBackgroundServer(next), async () => {
        // Asked again, because only a server that's back can say whether it runs by itself.
        const changed = await native.backgroundServer();
        host.setBackground(changed);
        if (changed.state === 'off') announce('The server now stops when you quit the app.');
        else if (changed.inUse) announce('The server now runs in the background.');
      })} />
    {state === 'needs_approval' && <ActionRow icon={Power} disabled={opening || Boolean(working)} onClick={() => void open(native.openLoginItems)}>Open Login Items in System Settings</ActionRow>}
  </>;
}

/**
 * Run scheduled work and the default refresh hours. Turning it on says first what it can cost, in the words the agent's
 * card uses, and the default hours say what X costs a day when X follows them.
 */
export function ScheduledWork({ settings, info, onSettings, id, idPrefix = '' }: { settings: HostSettings; info: ServerInfo | null; onSettings(next: HostSettings): void; id: string; idPrefix?: string }) {
  const { announce, bumpEpoch, epoch, fail, loadSources, server } = useApp();
  const [schedules, setSchedules] = useState<Schedules | null>(null);
  const [cost, setCost] = useState<readonly string[]>([]);
  const [working, run] = useServerTask<Working>();
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<Schedules>('/schedules').then(next => { if (active) { setSchedules(next); setCost(next.runningCost ?? []); } }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [epoch, fail, server.state, settings.refreshEnabled]);
  const x = schedules?.sections.find(section => section.id === 'x');
  const xPerCheck = x?.from === 'default' && x.postsPerCheck !== undefined ? x.postsPerCheck : undefined;
  return (
    <Section id={id} title="Schedule" footer={<>
      <p>These hours are the default for every group below.</p>
      {info?.schedule?.offlineSince && <p>This computer has looked offline since {moment(info.schedule.offlineSince)}, so nothing was refreshed or marked as failed. It tries again every few minutes.</p>}
      {info?.schedule?.lastRunAt && <p className={info.schedule.lastOk ? undefined : 'error-text'}>Last run {moment(info.schedule.lastRunAt)}{info.schedule.lastOk ? '' : '. Some sources did not finish.'}</p>}
    </>}>
      {!settings.refreshEnabled && cost.length > 0 && <div className="keep-warning" role="status">{cost.map(line => <p key={line}>{line}</p>)}</div>}
      <Switch icon={RefreshCw} label="Run scheduled work" hint="Refreshes, podcast downloads, and automations run by themselves while this computer is awake." more="Also account checks, watched conversations, daily cleanup, and the check for agent updates. Off stops all of them, and automatic backups still run. Changing it restarts the server, which ends an answer or an account sign-in in progress." checked={settings.refreshEnabled} working={working}
        onChange={next => void run({ to: next, says: `Turning scheduled work ${next ? 'on' : 'off'} and restarting the server…` }, async () => { onSettings(await native.updateSettings({ refreshEnabled: next })); }, () => announce(next ? 'Scheduled work is on.' : 'Scheduled work is off.'))} />
      {schedules && <ScheduleEditor id={`${idPrefix}default-schedule`} label="Refresh" icon={Clock} hours={schedules.default.hours} inherited={schedules.default.hours} nextAt={settings.refreshEnabled ? info?.schedule?.nextRunAt ?? schedules.default.nextAt : null}
        extraHint={xPerCheck === undefined ? undefined : picked => picked.length ? `X follows these too: up to ${money((picked.length * xPerCheck * X_POST_MOST_MICROS) / 10_000)} a day for posts and their pictures` : null}
        onSave={async hours => {
          setSchedules(await api<Schedules>('/schedules/default', { method: 'PUT', body: { hours } }));
          onSettings({ ...settings });
          await loadSources();
          bumpEpoch();
          announce('Schedule saved.');
        }} />}
    </Section>
  );
}

/** How long the server has been up, in a few words. */
export function uptimeLabel(startedAt?: string): string | null {
  const span = runningFor(startedAt);
  return span === null ? null : span === 'just started' ? span : `up ${span.slice(4)}`;
}

/** How long the server has been running, as "for 5h 5m", or "just started". */
export function runningFor(startedAt?: string): string | null {
  if (!startedAt) return null;
  const elapsed = Math.max(0, Date.now() - Date.parse(startedAt));
  if (!Number.isFinite(elapsed)) return null;
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'just started';
  if (minutes < 60) return `for ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `for ${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `for ${days}d ${hours % 24}h`;
}

const RESTARTS = 'Turning it on or off restarts the server, and stopping it stops it. Either ends an answer in progress, this one too, and your phones and other devices lose the library until the server is back.';

/** The server's state in a few words, for the Settings list, and in a sentence, for the top of its page. */
export function serverWords(state: string, background: BackgroundServer | null, startedAt?: string): { dot: 'on' | 'off' | 'problem' | 'working'; short: string; line: string } {
  const alone = Boolean(background?.inUse);
  if (state === 'running') {
    const span = runningFor(startedAt);
    const where = alone ? 'Running in the background' : 'Running';
    return { dot: 'on', short: where, line: !span ? where : span === 'just started' ? `${where}, just started` : `${where} ${span}` };
  }
  if (state === 'failed') return { dot: 'problem', short: 'Stopped', line: 'Stopped after a problem. Show the log to see why.' };
  if (state === 'stopped') return { dot: 'off', short: 'Stopped', line: 'Stopped' };
  if (state === 'restoring') return { dot: 'working', short: 'Restoring', line: 'Restoring a backup…' };
  return { dot: 'working', short: 'Starting', line: 'Starting…' };
}

/** Running, in the background, starting, or stopped, as Settings says it. */
export function ServerState({ host }: { host: HostState }) {
  const { server } = useApp();
  const words = serverWords(server.state, host.background, host.info?.startedAt);
  return <StatusRow aligned state={words.dot}>{words.line}</StatusRow>;
}

/**
 * The top of Server & About, as Rex opens its own: what the server is doing, with Restart and Stop the server beside it.
 * Stopping says first what it cuts off, and asks once more. Either one shows that it's working until it's done.
 */
export function ServerHead({ host }: { host: HostState }) {
  const { announce, server } = useApp();
  const [doing, run] = useServerTask<string>();
  const busy = doing !== null;
  const [stopping, setStopping] = useState(false);
  const words = doing === null ? serverWords(server.state, host.background, host.info?.startedAt) : { dot: 'working', line: doing };
  const alone = Boolean(host.background?.inUse);
  const stopped = server.state === 'stopped' || server.state === 'failed';
  const { toggle, text } = useMore(<>
    It answers on port {server.port} on this computer, and over Tailscale if you share it. {alone ? 'It runs by itself, so quitting the app leaves it running.' : 'It runs inside the app, so quitting fn internet stops it.'} Restarting or stopping it ends an answer or an account sign-in in progress, and your phones lose the library until it's back.
  </>, 'the server');
  return (
    <Section id="settings-server">
      <div className="server-head">
        <span className="server-head-icon" aria-hidden="true"><ServerCog size={20} strokeWidth={1.75} /></span>
        <div className="form-label">
          <span className="server-head-name">Server</span>
          {withToggle(<span className="hint server-head-line"><span className={`form-dot is-${words.dot}`} aria-hidden="true" />{words.line}</span>, toggle)}
          {text}
        </div>
        <div className="btn-row">
          <button type="button" className="btn btn-small" disabled={busy || server.state === 'starting' || server.state === 'restoring'} onClick={() => void run(stopped ? 'Starting…' : 'Restarting…', native.restartServer, state => { if (state === 'running') announce(stopped ? 'Server started.' : 'Server restarted.'); })}>{stopped ? 'Start' : 'Restart'}</button>
          {alone && server.state === 'running' && <button type="button" className="btn btn-small btn-remove" disabled={busy} aria-expanded={stopping} onClick={() => setStopping(shown => !shown)}>Stop the server…</button>}
        </div>
      </div>
      {stopping && alone && server.state === 'running' && (
        <div className="keep-warning" role="alert">
          <p>Stopping the server stops collecting, and your phones can't reach the library until you open fn internet again or log in.</p>
          <div className="proposal-stop-actions">
            <button type="button" className="btn btn-small btn-remove" disabled={busy} onClick={() => { setStopping(false); void run('Stopping…', native.stopServer, () => announce('Server stopped. It starts again when you open fn internet or log in.')); }}>Stop the server</button>
            <button type="button" className="text-btn" disabled={busy} onClick={() => setStopping(false)}>Cancel</button>
          </div>
        </div>
      )}
    </Section>
  );
}

/**
 * The background server in a chat: whether it's running, the switch, and Stop the server. Both say first that they
 * restart or stop the server, and stopping asks once more, because the chat it's in is one of the things it cuts off.
 */
export function BackgroundInChat({ host }: { host: HostState }) {
  const { announce, server } = useApp();
  const [doing, run] = useServerTask<string>();
  const busy = doing !== null;
  const [stopping, setStopping] = useState(false);
  const background = host.background;
  if (!background) return <p className="hint">Loading…</p>;
  if (background.state === 'unavailable') return <Section><ServerState host={host} /><p className="hint">So far only the Mac app can keep its server running after it quits. Here, quitting fn internet stops the server.</p></Section>;
  const stop = () => { setStopping(false); void run('Stopping…', native.stopServer, () => announce('Server stopped. It starts again when you open fn internet or log in.')); };
  return (
    <Section footer={<p>{RESTARTS}</p>}>
      {doing === null ? <ServerState host={host} /> : <StatusRow aligned state="working">{doing}</StatusRow>}
      <BackgroundSwitch host={host} />
      {background.inUse && server.state === 'running' && (stopping
        ? (
          <div className="keep-warning" role="alert">
            <p>Stopping the server ends this chat's answer, and your phones and other devices can't reach the library until you open fn internet again or log in.</p>
            <div className="proposal-stop-actions">
              <button type="button" className="btn btn-small" disabled={busy} onClick={stop}>Stop the server</button>
              <button type="button" className="text-btn" disabled={busy} onClick={() => setStopping(false)}>Cancel</button>
            </div>
          </div>
        )
        : <ActionRow icon={CircleStop} disabled={busy} onClick={() => setStopping(true)}>Stop the server…</ActionRow>)}
    </Section>
  );
}

/** The server's state, port, address, log, and contract. Restarting and a new port stay in Settings, since both end this chat's answer. */
export function ServerInChat({ host }: { host: HostState }) {
  const { fail, server } = useApp();
  const local = `${apiBase()}/api/v1`;
  return (
    <Section footer={<p>Restarting the server and changing its port are in Settings, because either ends this chat's answer and cuts off your phones for a moment.</p>}>
      <ServerState host={host} />
      <Row label="Port" icon={Hash}>{server.port}</Row>
      <Row label="Local API address" icon={Link2} stacked><CopyValue value={local} label="local API address" /></Row>
      {inApp && <ActionRow icon={ScrollText} onClick={() => void native.revealLogs().catch(fail)}>Show log</ActionRow>}
      <LinkRow url={`${local}/openapi.json`} icon={FileCode2}>API contract</LinkRow>
    </Section>
  );
}

/**
 * The version, signed updates, privacy and terms. In a chat, installing asks once more first, because it restarts
 * fn internet, which ends the answer in progress and cuts off paired devices until it's back.
 */
export function AboutSection({ version, inChat = false }: { version: string; inChat?: boolean }) {
  const { announce, fail } = useApp();
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);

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
    ? 'Signed updates come from GitHub Releases.'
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

  const installButton = inChat && !installing
    ? <button type="button" className="btn btn-small" disabled={working} onClick={() => setInstalling(true)}>Install and restart…</button>
    : <button type="button" className="btn btn-small" disabled={working} onClick={install}>Install and restart</button>;
  const action = inApp && (update?.status === 'available'
    ? installButton
    : <button type="button" className="btn btn-small" disabled={working} onClick={check}>{update?.status === 'checking' ? 'Checking…' : 'Check for updates'}</button>);
  return (
    <Section id={inChat ? undefined : 'settings-about'} title={inChat ? undefined : 'Version'}>
      <Row label="Installed" icon={Package} hint={inApp ? summary : undefined}
        more={inApp ? 'Each update is checked with the signing key inside the app before anything is installed. Installing one restarts fn internet.' : undefined}>
        <span>{version}</span>{action}
      </Row>
      {inApp && (
        <>
          {inChat && installing && update?.status === 'available' && (
            <div className="keep-warning" role="alert">
              <p>Installing restarts fn internet, which ends this chat's answer, and your phones and other devices can't reach the library until it's back.</p>
              <button type="button" className="text-btn" onClick={() => setInstalling(false)}>Cancel</button>
            </div>
          )}
          {update?.status === 'available' && update.notes && (
            <Row label={`What's new in ${update.version}`} icon={Download} stacked>
              <p className="hint" style={{ whiteSpace: 'pre-wrap' }}>{update.notes}</p>
            </Row>
          )}
        </>
      )}
      {!inChat && <LinkRow url={`${apiBase()}/privacy`} icon={Shield}>Privacy</LinkRow>}
      {!inChat && <LinkRow url={`${apiBase()}/terms`} icon={FileText}>Terms</LinkRow>}
    </Section>
  );
}
