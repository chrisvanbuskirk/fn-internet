import { useEffect, useId, useState, type ReactNode } from 'react';
import { BookOpen, Minus, Plus, Settings as SettingsIcon } from 'lucide-react';
import { agentApi } from '../lib/agent.ts';
import { openPage } from '../lib/browser.ts';
import { useApp, useTask } from '../lib/context.ts';
import { inApp } from '../lib/native.ts';
import { settingEntry, settingPlace, settingsItem, type SettingControl } from '../lib/settings-nav.ts';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES, chooseTextSize, onTextSize, stepTextSize, textSize, type TextSize } from '../lib/text-size.ts';
import type { AgentWebSearchSettings, AnswerHelp, StopAsking } from '../lib/types.ts';
import { SectionKeep, SectionRefresh, SourceKeep, SourceRefresh } from '../views/ConnectionDetail.tsx';
import { FontTiles, ThemeTiles } from './Appearance.tsx';
import { PlaybackSettings } from './PlaybackSettings.tsx';
import { PodcastLibrarySettings } from './PodcastLibrary.tsx';
import { PodcastSettings } from './PodcastSettings.tsx';
import { ReadAloudSettings } from './ReadAloudSettings.tsx';
import { AboutSection, BackgroundInChat, ColorThemeRows, ReadingModeSwitch, ScheduledWork, ServerInChat, StartupSwitches, useHostState } from './SettingControls.tsx';
import { Section } from './form.tsx';

/** Where every user guide section lives. A stored link anywhere else isn't one the server wrote, so it isn't shown. */
const GUIDES_SITE = 'https://fninter.net/docs/';

/** The window's text size, one step at a time, as Settings has it. ⌘+ and ⌘− do the same. */
export function TextSizeStepper() {
  const [size, setSize] = useState<TextSize>(textSize);
  useEffect(() => onTextSize(setSize), []);
  return (
    <div className="stepper" role="group" aria-label="Text size">
      {size !== DEFAULT_TEXT_SIZE && <button type="button" className="text-btn" onClick={() => chooseTextSize(DEFAULT_TEXT_SIZE)}>Reset</button>}
      <button type="button" className="icon-btn" aria-label="Smaller text" title="Smaller (⌘−)" disabled={size === TEXT_SIZES[0]} onClick={() => chooseTextSize(stepTextSize(size, -1))}><Minus size={15} /></button>
      <output aria-live="polite">{size}%</output>
      <button type="button" className="icon-btn" aria-label="Larger text" title="Larger (⌘+)" disabled={size === TEXT_SIZES[TEXT_SIZES.length - 1]} onClick={() => chooseTextSize(stepTextSize(size, 1))}><Plus size={15} /></button>
    </div>
  );
}

/**
 * The settings and user guide sections an answer pointed to. A setting is drawn from today's list, so an old chat shows
 * today's name and place, and a control shows the value it has now. Only the person's own click changes anything.
 */
export function AnswerHelpList({ help }: { help: readonly AnswerHelp[] }) {
  const settings = help.filter((entry): entry is Extract<AnswerHelp, { kind: 'setting' | 'source' | 'group' }> => entry.kind === 'setting' || entry.kind === 'source' || entry.kind === 'group');
  const guides = help.filter((entry): entry is Extract<AnswerHelp, { kind: 'guide' }> => entry.kind === 'guide' && entry.url.startsWith(GUIDES_SITE));
  return (
    <div className="answer-card-group answer-help">
      {settings.length > 0 && <>
        <p className="answer-list-label">{settings.length === 1 ? 'Setting' : 'Settings'}</p>
        <ul className="answer-settings">{settings.map(entry => entry.kind === 'setting'
          ? <SettingHelp key={`setting:${entry.id}`} entry={entry} />
          : entry.kind === 'source' ? <SourceHelp key={`source:${entry.id}:${entry.show}`} entry={entry} /> : <GroupHelp key={`group:${entry.id}:${entry.show}`} entry={entry} />)}</ul>
      </>}
      {guides.length > 0 && <>
        <p className="answer-list-label">In the user guide</p>
        <ul className="answer-guides">{guides.map(entry => <GuideHelp key={entry.id} entry={entry} />)}</ul>
      </>}
    </div>
  );
}

function SettingHelp({ entry }: { entry: Extract<AnswerHelp, { kind: 'setting' }> }) {
  const { openSettings, openPlace } = useApp();
  const today = settingEntry(entry.id);
  const label = today?.label ?? entry.label;
  const where = today ? settingPlace(today) : entry.where;
  const section = today ? today.section : entry.section;
  const anchor = today ? today.anchor : entry.anchor;
  const hash = today ? today.hash : entry.hash;
  const open = () => { if (section) openSettings(section, anchor); else if (hash) openPlace(hash); };
  // Only today's list says what's a control, so a stored answer can't make anything else into one.
  const control = today?.control ? <SettingControlFor control={today.control} /> : null;
  const place = section || hash ? <button type="button" className="text-btn" onClick={open}>{where}</button> : <span className="hint">{where}</span>;
  if (control && drawn(today!.control!)) return <ControlItem label={label} place={place}>{control}</ControlItem>;
  return (
    <li className="answer-setting">
      {section || hash
        ? <button type="button" className="btn btn-small" onClick={open}><SettingsIcon size={14} aria-hidden="true" /> Open {label}</button>
        : <strong>{label}</strong>}
      <span className="hint">{where}</span>
    </li>
  );
}

/** Some controls are the app's own window: in a browser preview they're links, as they are on a phone. */
const drawn = (control: SettingControl) => inApp || !['text-size', 'reading-mode', 'startup', 'scheduled-work', 'background-server'].includes(control);

function ControlItem({ label, place, children }: { label: string; place: ReactNode; children: ReactNode }) {
  return (
    <li className="answer-setting has-control">
      <div className="answer-setting-head"><strong>{label}</strong>{place}</div>
      {children}
      <p className="hint">Shows what's set now. It changes only when you change it, and says first what a change costs or removes.</p>
    </li>
  );
}

function SettingControlFor({ control }: { control: SettingControl }) {
  const prefix = `chat-${useId().replace(/[^a-z0-9]/gi, '')}-`;
  switch (control) {
    case 'theme': return <ThemeTiles />;
    case 'font': return <FontTiles />;
    case 'text-size': return <TextSizeStepper />;
    case 'color-theme': return <Section><ColorThemeRows /></Section>;
    case 'reading-mode': return <Section><ReadingModeSwitch /></Section>;
    case 'read-aloud': return <ReadAloudSettings inChat />;
    case 'startup': case 'scheduled-work': return <HostControl control={control} prefix={prefix} />;
    case 'podcast-downloads': return <PodcastLibrarySettings part="defaults" idPrefix={prefix} />;
    case 'podcast-storage': return <PodcastLibrarySettings part="storage" idPrefix={prefix} />;
    case 'podcast-playback': return <PlaybackSettings />;
    case 'background-server': case 'server': return <HostControl control={control} prefix={prefix} />;
    case 'version': return <VersionControl />;
  }
}

function VersionControl() {
  const { server } = useApp();
  return <AboutSection version={server.version} inChat />;
}

/** Startup, scheduled work, and the server are the shell's settings, so they're read from it when shown. */
function HostControl({ control, prefix }: { control: 'startup' | 'scheduled-work' | 'background-server' | 'server'; prefix: string }) {
  const host = useHostState();
  if (control === 'background-server') return <BackgroundInChat host={host} />;
  if (control === 'server') return <ServerInChat host={host} />;
  if (!host.settings) return <p className="hint">Loading…</p>;
  return control === 'startup'
    ? <Section><StartupSwitches host={host} /></Section>
    : <ScheduledWork settings={host.settings} info={host.info} onSettings={host.setSettings} id={`${prefix}schedule`} idPrefix={prefix} />;
}

/** One source, drawn from today's library: a source removed since shows as gone, and a show is only a show if it still is. */
function SourceHelp({ entry }: { entry: Extract<AnswerHelp, { kind: 'source' }> }) {
  const { sources, openSourceSettings } = useApp();
  const prefix = `chat-${useId().replace(/[^a-z0-9]/gi, '')}-`;
  const source = sources.find(row => row.id === entry.id);
  if (!source) return <li className="answer-setting"><strong>{entry.name}</strong><span className="hint">No longer in your library.</span></li>;
  const place = <button type="button" className="text-btn" onClick={() => openSourceSettings(source.id)}>Its settings</button>;
  const control = entry.show === 'refresh' ? <SourceRefresh sourceId={source.id} idPrefix={prefix} />
    : entry.show === 'keep' ? <SourceKeep sourceId={source.id} idPrefix={prefix} />
      : source.connectorId === 'podcast' ? <PodcastSettings sourceId={source.id} inChat /> : null;
  if (!control) return <li className="answer-setting"><button type="button" className="btn btn-small" onClick={() => openSourceSettings(source.id)}><SettingsIcon size={14} aria-hidden="true" /> Open {source.name}</button></li>;
  return <ControlItem label={source.name} place={place}>{control}</ControlItem>;
}

/** A section's refresh hours or keep rule, as Settings › Refresh & Storage has them by group. */
function GroupHelp({ entry }: { entry: Extract<AnswerHelp, { kind: 'group' }> }) {
  const { openSettings } = useApp();
  const prefix = `chat-${useId().replace(/[^a-z0-9]/gi, '')}-`;
  const place = <button type="button" className="text-btn" onClick={() => openSettings('library', 'settings-groups')}>Settings › {settingsItem('library').label}</button>;
  return (
    <ControlItem label={entry.label} place={place}>
      {entry.show === 'refresh'
        ? <SectionRefresh section={entry.id} id={`${prefix}${entry.id}-refresh`} idPrefix={prefix} />
        : <SectionKeep section={entry.id} id={`${prefix}${entry.id}-keep`} idPrefix={prefix} />}
    </ControlItem>
  );
}

function GuideHelp({ entry }: { entry: Extract<AnswerHelp, { kind: 'guide' }> }) {
  const { fail } = useApp();
  const name = entry.heading && entry.heading !== entry.guide ? `${entry.guide} › ${entry.heading}` : entry.guide;
  return (
    <li>
      <button type="button" className="guide-chip" title={entry.url} onClick={() => void openPage(entry.url).catch(fail)}>
        <BookOpen size={13} aria-hidden="true" /> {name}
      </button>
    </li>
  );
}

const STOP_ASKING: Record<StopAsking, { field: 'skipConfirmation' | 'skipBrowserConfirmation'; offer: string; done: string; afterReading?: string; off: string; back: string }> = {
  'web-search-confirmations': {
    field: 'skipConfirmation',
    offer: 'Don\'t ask before searches I ask for',
    done: 'Searches you ask for now run at once, without a card, and a saved search key is charged without asking. Automations and paired devices still get a card.',
    // Said before the click, on a card the agent worded after reading, because that's what the switch stops checking.
    afterReading: 'This includes searches the agent words after reading an article, which a page could try to steer, so you won\'t see the words before they go to the search service.',
    off: 'Web search confirmations turned off.',
    back: 'Web search confirmations turned on.',
  },
  'browser-confirmations': {
    field: 'skipBrowserConfirmation',
    offer: 'Don\'t ask before opening pages I ask for',
    done: 'Sites and pages you ask for now open at once on this computer, without a card. Automations and paired devices still get a card.',
    off: 'Browser open confirmations turned off.',
    back: 'Browser open confirmations turned on.',
  },
};

/**
 * The line under a card the app would have run at once with this switch on. The core decides which cards get it, never
 * a model, and it's the same switch as in Settings, so Undo there or here turns it back.
 */
export function StopAskingLine({ setting, open, afterReading = false }: { setting: StopAsking; open: boolean; afterReading?: boolean }) {
  const { announce, epoch, openSettings } = useApp();
  const words = STOP_ASKING[setting];
  const [skipping, setSkipping] = useState<boolean | null>(null);
  const [used, setUsed] = useState(false);
  const [busy, run] = useTask();
  useEffect(() => {
    let live = true;
    void agentApi<AgentWebSearchSettings>('/agent/web-search')
      .then(settings => { if (live) setSkipping(Boolean(settings[words.field])); })
      .catch(() => { if (live) setSkipping(null); });
    return () => { live = false; };
  }, [epoch, words.field]);
  // Already off, from Settings or another card, or the card is settled: there's nothing to offer.
  if (skipping === null || (!used && (skipping || !open))) return null;
  const set = (next: boolean) => void run(async () => {
    const saved = await agentApi<AgentWebSearchSettings>('/agent/web-search', { method: 'PATCH', body: { [words.field]: next } });
    setSkipping(Boolean(saved[words.field]));
    setUsed(true);
    announce(next ? words.off : words.back);
  });
  return (
    <div className="proposal-stop-asking">
      {skipping
        ? (
          <div role="status">
            <p>{words.done}</p>
            <div className="proposal-stop-actions">
              <button type="button" className="text-btn" disabled={busy} onClick={() => set(false)}>Undo</button>
              <button type="button" className="text-btn" onClick={() => openSettings('agent', 'settings-agent-web-search')}>Settings › Agent</button>
            </div>
          </div>
        )
        : <>
          <button type="button" className="text-btn" disabled={busy} onClick={() => set(true)}>{words.offer}</button>
          {afterReading && words.afterReading && <p>{words.afterReading}</p>}
        </>}
    </div>
  );
}
