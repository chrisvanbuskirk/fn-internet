import { useEffect, useState } from 'react';
import { AppWindow, BookOpenText, Clock, Moon, Power, RefreshCw, Sun } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { money, moment } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import { X_POST_MOST_MICROS } from '../lib/x-refresh.ts';
import { chooseReadingMode, onReadingModeChange, readingModeOn } from '../lib/reading-mode.ts';
import { onThemeChange, storedTheme, type Theme } from '../lib/theme.ts';
import type { HostSettings, Schedules, ServerInfo } from '../lib/types.ts';
import { PaletteTiles } from './Appearance.tsx';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { Row, Section } from './form.tsx';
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
  theme: Theme;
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
  return <>
    <Switch icon={Power} label="Open at login" hint="Starts in the background after you log in, so your other devices can reach the library." checked={host.autostart} disabled={busy}
      onChange={next => void run(async () => { host.setAutostart(await native.setAutostart(next)); })} />
    <Switch icon={AppWindow} label="Keep running when the window closes" hint={keepRunning ? 'The server stays available. Quit from the menu bar or system tray. Turned off, closing the window quits the app, and your phones and other devices can\'t reach the library until it\'s opened again.' : 'Closing the window quits the app, so your phones and other devices can\'t reach the library until it\'s opened again.'} checked={keepRunning} disabled={busy}
      onChange={next => void run(async () => host.setSettings(await native.updateSettings({ keepRunning: next })))} />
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
