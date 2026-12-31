import { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, BookOpenText, Clock, Moon, Power, RefreshCw, ServerCog, Sun } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { money, moment } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import { X_POST_MOST_MICROS } from '../lib/x-refresh.ts';
import { chooseReadingMode, onReadingModeChange, readingModeOn } from '../lib/reading-mode.ts';
import { onThemeChange, storedTheme, type Theme } from '../lib/theme.ts';
import type { BackgroundServer, HostSettings, Schedules, ServerInfo } from '../lib/types.ts';
import { PaletteTiles } from './Appearance.tsx';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { ActionRow, Row, Section } from './form.tsx';
import { Switch } from './ui.tsx';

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
  return <Switch icon={BookOpenText} label="Open pages in reading mode" hint="Shows the article on a page without ads, menus, or the rest of the page, in your font, colors, and text size. A page with no article opens as it is. The book button on the page's bar switches between the two." checked={on} onChange={chooseReadingMode} />;
}

export function ColorThemeRows() {
  return <>
    <Row label="Light" icon={Sun}><PaletteTiles mode="light" /></Row>
    <Row label="Dark" icon={Moon}><PaletteTiles mode="dark" /></Row>
  </>;
}

/** Open at login and Keep running. Turning Keep running off is what cuts other devices off, so its hint says so while it's on. */
export function StartupSwitches({ host }: { host: HostState }) {
  const [busy, run] = useTask();
  if (!host.settings) return null;
  const keepRunning = host.settings.keepRunning;
  const alone = Boolean(host.background?.inUse);
  return <>
    <Switch icon={Power} label="Open at login" hint={alone ? 'Opens the app in the menu bar after you log in. The server runs in the background, so it starts either way.' : 'Starts in the background after you log in, so your other devices can reach the library.'} checked={host.autostart} disabled={busy}
      onChange={next => void run(async () => { host.setAutostart(await native.setAutostart(next)); })} />
    <Switch icon={AppWindow} label="Keep running when the window closes" hint={alone ? 'Closing the window leaves the app in the menu bar. Turned off, it quits the app. The server runs in the background either way.' : keepRunning ? 'The server stays available. Quit from the menu bar or system tray. Turned off, closing the window quits the app, and your phones and other devices can\'t reach the library until it\'s opened again.' : 'Closing the window quits the app, so your phones and other devices can\'t reach the library until it\'s opened again.'} checked={keepRunning} disabled={busy}
      onChange={next => void run(async () => host.setSettings(await native.updateSettings({ keepRunning: next })))} />
  </>;
}

const BACKGROUND_HINTS = {
  off: 'Quitting fn internet stops the server. Turned on, your Mac keeps the server running while the app is closed, so it goes on collecting and your phones can still reach the library. It starts when you log in, and again if it stops.',
  on: 'Quitting fn internet closes only the app. The server goes on collecting, and your phones can still reach the library. It starts when you log in, and again if it stops.',
  waiting: 'Your Mac has to allow it first. In System Settings, under Login Items & Extensions, turn on fn internet. Until then, quitting the app stops the server.',
  failed: "It's on, but it didn't start, so this app is running a server of its own until you quit. Restart the server to try again, or open the log to see why.",
};

/** Whether the server runs without the app. Only where the system can do that, which is macOS so far. */
export function BackgroundSwitch({ host }: { host: HostState }) {
  const { announce, server } = useApp();
  const [busy, run] = useTask();
  const background = host.background;
  if (!background || background.state === 'unavailable') return null;
  const { state, inUse } = background;
  const hint = state === 'on' && !inUse && server.state === 'running' ? 'failed' : state === 'needs_approval' ? 'waiting' : state;
  return <>
    <Switch icon={ServerCog} label="Keep the server running in the background" hint={BACKGROUND_HINTS[hint]} checked={state !== 'off'} disabled={busy}
      onChange={next => void run(async () => {
        const changed = await native.setBackgroundServer(next);
        host.setBackground(changed);
        if (changed.state !== 'needs_approval') announce(next ? 'The server now runs in the background.' : 'The server now stops when you quit the app.');
      })} />
    {state === 'needs_approval' && <ActionRow icon={Power} onClick={() => void run(native.openLoginItems)}>Open Login Items in System Settings</ActionRow>}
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
  const [busy, run] = useTask();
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
      <p>These hours are the default for every group below. Changing the switch restarts the server, which ends an answer or an account sign-in in progress.</p>
      {info?.schedule?.offlineSince && <p>This computer has looked offline since {moment(info.schedule.offlineSince)}, so nothing was refreshed or marked as failed. It tries again every few minutes.</p>}
      {info?.schedule?.lastRunAt && <p className={info.schedule.lastOk ? undefined : 'error-text'}>Last run {moment(info.schedule.lastRunAt)}{info.schedule.lastOk ? '' : '. Some sources did not finish.'}</p>}
    </>}>
      {!settings.refreshEnabled && cost.length > 0 && <div className="keep-warning" role="status">{cost.map(line => <p key={line}>{line}</p>)}</div>}
      <Switch icon={RefreshCw} label="Run scheduled work" hint="Refreshes, account checks, podcast downloads, automations, watched conversations, daily cleanup, and the check for agent updates, while this computer is awake. Off stops all of them. Automatic backups still run." checked={settings.refreshEnabled} disabled={busy}
        onChange={next => void run(async () => { onSettings(await native.updateSettings({ refreshEnabled: next })); announce(next ? 'Scheduled work is on.' : 'Scheduled work is off.'); })} />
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
