import { PLAYBACK_SPEEDS } from '../../../src/core/podcast-playback.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, ListMusic, Moon, Pause, Play, Plus, RotateCcw, RotateCw, Volume2, VolumeX, X } from 'lucide-react';
import { itemImage } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { usePodcastPlayback, usePodcastTime } from '../lib/podcast-playback.tsx';
import { useSpeech } from '../lib/speech.tsx';
import { audioTime } from '../lib/podcasts.ts';
import { SLEEP_TIMED_PRESETS, isTimedSleepOption, type SleepTimerOption } from '../lib/sleep-timer.ts';
import { currentPassage } from '../lib/transcript-timeline.ts';
import { nowPlayingTab } from './NowPlaying.tsx';

const MARKED_CHAPTERS = 24;

/** The show's picture, through the same route as an item's, or a plain mark when it has none. */
function Artwork({ id }: { id: string }) {
  const [broken, setBroken] = useState(false);
  return <span className="playing-art" aria-hidden="true">
    {broken ? <AudioLines size={20} /> : <img src={itemImage(id)} alt="" decoding="async" crossOrigin="anonymous" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
  </span>;
}

/**
 * The player, across the bottom of the whole window while an episode is loaded: what's playing, the transport and a
 * scrubber the width of the middle, and speed, volume, and Now Playing at the end. Transcript, chapters, and Up Next
 * open in the Now Playing column, so nothing here pushes the page.
 */
export function PodcastBar() {
  const { settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen } = useApp();
  const p = usePodcastPlayback();
  const { time, duration } = usePodcastTime();
  const speech = useSpeech();
  const { track, queue, panel, toggle } = p;
  const sleepMenu = useRef<HTMLDetailsElement>(null);
  const chapterTimes = useMemo(() => (track?.detail.chapters ?? []).map(({ startTime }, index) => ({ time: startTime, index })), [track?.detail.chapters]);
  const modalOpen = settingsOpen || connectionsOpen || sourceSettingsOpen || onboardingOpen;
  useEffect(() => {
    if (!track || modalOpen || speech.session) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (target && (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A', 'SUMMARY'].includes(target.tagName) || target.isContentEditable || target.closest('[role="dialog"], [role="menu"]'))) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen, toggle, speech.session, track]);
  if (!track || speech.session) return null;
  const chooseSleep = (option: SleepTimerOption) => {
    p.setSleepTimer(option);
    if (sleepMenu.current) sleepMenu.current.open = false;
  };
  const extendSleep = () => {
    p.extendSleepTimer(5 * 60);
    if (sleepMenu.current) sleepMenu.current.open = false;
  };
  const hasChapters = track.detail.chapters.length > 0;
  const sleepActive = p.sleepTimer.option !== 'off';
  const chapterIndex = currentPassage(chapterTimes, time);
  const chapter = track.detail.chapters[chapterIndex];
  const chapterTitle = chapter && (chapter.endTime === undefined || time < chapter.endTime) ? chapter.title : undefined;
  const breaks = track.detail.adBreaks;
  const activeBreak = breaks?.find(ad => time >= ad.start && time < Math.min(duration, ad.end));
  const subtitle = p.waiting ? 'Waiting for the next download' : [track.item.sourceName, chapterTitle].filter(Boolean).join(' · ');
  const waiting = queue?.items.length ?? 0;
  const left = Math.max(0, duration - time);
  const at = (seconds: number) => `${Math.min(100, Math.max(0, 100 * seconds / duration))}%`;
  return <section className="playback-bar" aria-label="Podcast playback">
    <button
      type="button"
      className="playing-now playing-now-btn"
      aria-pressed={panel !== null}
      title={panel ? 'Hide Now Playing' : 'Open Now Playing'}
      onClick={() => p.setPanel(panel ? null : nowPlayingTab())}
    >
      <Artwork key={track.item.id} id={track.item.id} />
      <div className="playing-title">
        <strong title={track.item.title}>{track.item.title}</strong>
        <small title={subtitle}>{subtitle}</small>
      </div>
    </button>
    <div className="playback-middle">
      <div className="transport">
        <span />
        <span className="transport-buttons">
          <button type="button" className="icon-btn" aria-label="Back 15 seconds" title="Back 15 seconds" onClick={() => p.seek(time - 15)}><RotateCcw size={17} /><small>15</small></button>
          <button type="button" className="play-toggle" aria-label={p.playing ? 'Pause playback' : 'Resume playback'} onClick={p.toggle}>{p.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}</button>
          <button type="button" className="icon-btn" aria-label="Ahead 30 seconds" title="Ahead 30 seconds" onClick={() => p.seek(time + 30)}><RotateCw size={17} /><small>30</small></button>
        </span>
        {/* Beside the buttons rather than in the title, so it doesn't push the title out of the way while it shows. */}
        <span>{activeBreak && <button type="button" className="btn btn-small skip-podcast-ad" onClick={() => p.skipAd(Math.min(activeBreak.end, duration))}>
          {activeBreak.source === 'chapter' ? 'Skip sponsor' : activeBreak.source === 'reviewed' ? 'Skip reviewed ad' : 'Skip possible ad'}</button>}</span>
      </div>
      <div className="playback-scrub">
        <time>{audioTime(time)}</time>
        <span className="scrub-track">
          {/* The rail is drawn here and the range sits over it, clear but for its thumb, so it still takes keys and clicks. */}
          <span className="scrub-rail" aria-hidden="true">
            {duration > 0 && <>
              <i className="scrub-fill" style={{ width: at(time) }} />
              {breaks?.filter(ad => ad.start < duration).map(ad => <i key={`ad-${ad.start}`} className="scrub-ad" style={{ left: at(ad.start), width: `calc(${at(Math.min(ad.end, duration))} - ${at(ad.start)})` }} />)}
              {/* Past a couple of dozen, gaps turn the rail into dashes, so the Chapters tab lists them instead. */}
              {track.detail.chapters.length <= MARKED_CHAPTERS && track.detail.chapters.filter(({ startTime }) => startTime > 0 && startTime < duration).map(({ startTime }) => <i key={`chapter-${startTime}`} className="scrub-chapter" style={{ left: at(startTime) }} />)}
            </>}
          </span>
          <input type="range" min={0} max={duration || 1} step="any" value={time} aria-label="Playback position" aria-valuetext={`${audioTime(time)} of ${audioTime(duration)}`} onChange={e => p.seek(e.currentTarget.valueAsNumber)} />
        </span>
        <time aria-label={`${audioTime(left)} left`}>-{audioTime(left)}</time>
      </div>
    </div>
    <div className="playback-end">
      <label className="playback-skip" title="Automatically skip sponsor chapters and approved ad breaks for this show">
        <input type="checkbox" checked={p.skipSponsors} onChange={e => p.setSkipSponsors(e.currentTarget.checked)} />
        <span>Skip ads</span>
      </label>
      <select className="playback-speed" aria-label="Playback speed" title="Speed for this show" value={p.speed} onChange={e => p.setSpeed(Number(e.currentTarget.value))}>
        {[...new Set([...PLAYBACK_SPEEDS, p.speed])].sort((a, b) => a - b).map(speed => <option key={speed} value={speed}>{speed}×</option>)}
      </select>
      <details className="playback-sleep" ref={sleepMenu}>
        <summary
          className={sleepActive ? 'icon-btn playback-sleep-trigger is-active' : 'icon-btn playback-sleep-trigger'}
          aria-label={p.sleepTimerLabel ? `Sleep timer, ${p.sleepTimerLabel}` : 'Sleep timer'}
          title={p.sleepTimerLabel ? `Sleep timer: ${p.sleepTimerLabel}` : 'Sleep timer'}
        >
          <Moon size={15} fill={sleepActive ? 'currentColor' : 'none'} />
          {p.sleepTimerLabel && <span className="playback-sleep-label">{p.sleepTimerLabel}</span>}
        </summary>
        <div className="playback-sleep-menu" role="menu" aria-label="Sleep timer options">
          {isTimedSleepOption(p.sleepTimer.option) && (
            <button type="button" role="menuitem" onClick={extendSleep}>
              <Plus size={14} /><span>Add 5 minutes</span>
            </button>
          )}
          {sleepActive && (
            <>
              <button type="button" role="menuitem" className="is-danger" onClick={() => chooseSleep('off')}>
                <span>Turn off sleep timer</span>
              </button>
              <hr />
            </>
          )}
          {SLEEP_TIMED_PRESETS.map(preset => (
            <button type="button" role="menuitem" key={preset.option} aria-checked={p.sleepTimer.option === preset.option} onClick={() => chooseSleep(preset.option)}>
              <span>{preset.label}</span>
              {p.sleepTimer.option === preset.option && <Check size={14} />}
            </button>
          ))}
          <hr />
          {hasChapters && (
            <button type="button" role="menuitem" aria-checked={p.sleepTimer.option === 'end_of_chapter'} onClick={() => chooseSleep('end_of_chapter')}>
              <span>End of chapter</span>
              {p.sleepTimer.option === 'end_of_chapter' && <Check size={14} />}
            </button>
          )}
          <button type="button" role="menuitem" aria-checked={p.sleepTimer.option === 'end_of_episode'} onClick={() => chooseSleep('end_of_episode')}>
            <span>End of episode</span>
            {p.sleepTimer.option === 'end_of_episode' && <Check size={14} />}
          </button>
        </div>
      </details>
      <details className="playback-volume"><summary className="icon-btn" aria-label="Volume" title="Volume">{p.volume ? <Volume2 size={16} /> : <VolumeX size={16} />}</summary>
        <label>Volume<input type="range" aria-label="Playback volume" min={0} max={1} step={0.05} value={p.volume} onChange={e => p.setVolume(e.currentTarget.valueAsNumber)} /></label>
      </details>
      <button type="button" className="icon-btn now-playing-toggle" aria-pressed={panel !== null} aria-label={waiting ? `Now Playing, ${waiting} in Up Next` : 'Now Playing'} title="Transcript, chapters, and Up Next"
        onClick={() => p.setPanel(panel ? null : nowPlayingTab())}><ListMusic size={17} />{waiting > 0 && <span className="toggle-count">{waiting}</span>}</button>
      <button type="button" className="icon-btn" title="Close player" aria-label="Close player" onClick={p.stop}><X size={16} /></button>
    </div>
  </section>;
}
