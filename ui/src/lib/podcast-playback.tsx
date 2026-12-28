import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UpNextEdit, QueuedEpisode, RecentlyPlayedEpisode, UpNext } from '../../../src/core/types.ts';
import { PLAYBACK_DEFAULTS, playbackSkip, playbackStart, sponsorSkipTarget, type ShowPlayback } from '../../../src/core/podcast-playback.ts';
import { SkipBumper } from './skip-bumper.ts';
import {
  IDLE_SLEEP_TIMER,
  chooseSleepTimer,
  effectiveSleepVolume,
  extendSleepTimer,
  pauseSleepTimer,
  resumeSleepTimer,
  seekSleepTimer,
  sleepTimerShortLabel,
  tickSleepTimer,
  type SleepTimerOption,
  type SleepTimerState,
} from './sleep-timer.ts';
import { VoiceBoost } from './voice-boost.ts';
import { api, apiBase } from './api.ts';
import { useApp } from './context.ts';
import { onTurnEnded } from './live-turn.ts';
import type { Item } from './types.ts';
import type { PodcastEpisode } from './podcasts.ts';

export const playbackPath = (id?: string) => id ? `/podcasts/sources/${encodeURIComponent(id)}/playback` : '/podcasts/playback';
export const playbackChanged = () => window.dispatchEvent(new Event('podcast-playback-changed'));

type Episode = Pick<QueuedEpisode, 'id' | 'title' | 'sourceName'>;
type Playing = { item: Episode; detail: PodcastEpisode };
export type ExcerptTarget = Playing & { at: number; duration: number; first?: number };
type Panel = 'queue' | 'transcript' | 'chapters' | 'passage' | null;
export const episodePath = (id: string) => `/podcasts/episodes/${encodeURIComponent(id)}`;

const LAST_EPISODE_KEY = 'fn-podcast-last-episode';
function readRememberedEpisode(): Episode | null {
  try {
    const raw = localStorage.getItem(LAST_EPISODE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Episode>;
    if (typeof parsed.id === 'string' && parsed.id && typeof parsed.title === 'string' && typeof parsed.sourceName === 'string') {
      return { id: parsed.id, title: parsed.title, sourceName: parsed.sourceName };
    }
  } catch { /* Ignore corrupt storage. */ }
  return null;
}
function writeRememberedEpisode(item: Episode) {
  try { localStorage.setItem(LAST_EPISODE_KEY, JSON.stringify({ id: item.id, title: item.title, sourceName: item.sourceName })); }
  catch { /* Private mode or quota. */ }
}
function clearRememberedEpisode() {
  try { localStorage.removeItem(LAST_EPISODE_KEY); } catch { /* Ignore. */ }
}

function usePlayback() {
  const { fail, announce, epoch, server } = useApp();
  const [excerpt, setExcerpt] = useState<ExcerptTarget | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef<Playing | null>(null);
  const [track, setTrack] = useState<Playing | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTimeState] = useState(0);
  const [duration, setDurationState] = useState(0);
  const [seekTick, setSeekTick] = useState(0);
  const timeRef = useRef(0);
  const durationRef = useRef(0);
  const setTime = useCallback((next: number) => {
    timeRef.current = next;
    setTimeState(next);
  }, []);
  const setDuration = useCallback((next: number) => {
    durationRef.current = next;
    setDurationState(next);
  }, []);
  const currentTime = useCallback(() => timeRef.current, []);
  const currentDuration = useCallback(() => durationRef.current, []);
  const speed = track?.detail.playback?.settings.speed ?? 1;
  const skipSponsors = track?.detail.playback?.settings.skipSponsors ?? false;
  const chosenTime = useRef<number | null>(null);
  const [boost] = useState(() => new VoiceBoost());
  const [bumper] = useState(() => new SkipBumper());
  const speedWrites = useRef(Promise.resolve());
  const [volume, setVolume] = useState(1);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const [sleepTimer, setSleepTimerState] = useState<SleepTimerState>(IDLE_SLEEP_TIMER);
  const sleepRef = useRef(sleepTimer);
  sleepRef.current = sleepTimer;
  const applySleepState = useCallback((next: SleepTimerState, isPlayingNow: boolean) => {
    sleepRef.current = next;
    setSleepTimerState(next);
    if (audio.current) audio.current.volume = effectiveSleepVolume(next, volumeRef.current, isPlayingNow);
  }, []);
  const setSleepTimer = useCallback((option: SleepTimerOption) => {
    const isPlayingNow = Boolean(audio.current && !audio.current.paused);
    const next = chooseSleepTimer(option, {
      playing: isPlayingNow,
      nowMs: Date.now(),
      currentTime: audio.current?.currentTime ?? 0,
      chapters: active.current?.detail.chapters ?? [],
    });
    applySleepState(next, isPlayingNow);
  }, [applySleepState]);
  const addSleepTime = useCallback((extraSeconds = 5 * 60) => {
    const isPlayingNow = Boolean(audio.current && !audio.current.paused);
    const next = extendSleepTimer(sleepRef.current, extraSeconds, { playing: isPlayingNow, nowMs: Date.now() });
    applySleepState(next, isPlayingNow);
  }, [applySleepState]);
  const [savedProgress, setSavedProgress] = useState<Pick<PodcastEpisode, 'itemId' | 'position' | 'duration' | 'completed'> | null>(null);
  const [passage, setPassage] = useState<{ item: Item; seconds: number | null } | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [queue, setQueue] = useState<UpNext | null>(null);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const [recent, setRecent] = useState<RecentlyPlayedEpisode[]>([]);
  const [waiting, setWaiting] = useState(false);
  const selection = useRef(0);
  const queueRead = useRef(0);
  const recentRead = useRef(0);
  const restored = useRef(false);
  const requestedTime = useRef<number | null>(null);
  const lastWrite = useRef(0);
  const writes = useRef(Promise.resolve());
  const finished = useRef(false);
  const dirtyProgress = useRef(false);

  const refreshQueue = useCallback(async () => {
    const request = ++queueRead.current;
    const result = await api<UpNext>('/podcasts/queue');
    if (request === queueRead.current) setQueue(result);
    return result;
  }, []);
  const refreshRecent = useCallback(async () => {
    const request = ++recentRead.current;
    try {
      const result = await api<{ items: RecentlyPlayedEpisode[] }>('/podcasts/recent?limit=20');
      if (request === recentRead.current) setRecent(result.items);
      return result.items;
    } catch {
      return [];
    }
  }, []);
  useEffect(() => {
    if (server.state !== 'running') return;
    const refresh = () => {
      void refreshQueue().catch(fail);
      void refreshRecent();
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('podcast-playback-changed', refresh);
    const stop = onTurnEnded(refresh);
    return () => {
      ++queueRead.current;
      ++recentRead.current;
      stop();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('podcast-playback-changed', refresh);
    };
  }, [server.state, epoch, fail, refreshQueue, refreshRecent]);
  useEffect(() => {
    if (!waiting && panel !== 'queue') return;
    void refreshQueue().catch(fail);
    void refreshRecent();
    const timer = setInterval(() => void refreshQueue().catch(fail), 4000);
    return () => clearInterval(timer);
  }, [panel, waiting, refreshQueue, refreshRecent, fail]);

  const change = useCallback(async (input: UpNextEdit) => {
    ++queueRead.current;
    try {
      await api('/podcasts/queue', { method: 'PATCH', body: { ...input, revision: queueRef.current?.revision } });
    } finally { await refreshQueue(); }
  }, [refreshQueue]);
  // Capture the episode and observation time before enqueuing the write, even if another episode starts immediately.
  const save = useCallback((complete: boolean) => {
    const player = audio.current, current = active.current;
    if (!current || !player || !Number.isFinite(player.duration) || requestedTime.current !== null) return Promise.resolve();
    if (finished.current && !complete) return writes.current;
    // Never overwrite newer progress synced from another device when closing a paused or freshly restored player.
    if (!complete && !dirtyProgress.current) return Promise.resolve();
    dirtyProgress.current = false;
    lastWrite.current = Date.now();
    const body = { position: player.currentTime, duration: player.duration, completed: complete, at: new Date(lastWrite.current).toISOString() };
    const path = episodePath(current.item.id);
    const write = writes.current.then(() => api<PodcastEpisode>(`${path}/progress`, { method: 'PATCH', body, keepalive: true }))
      .then(({ itemId, position, duration, completed }) => {
        setSavedProgress({ itemId, position, duration, completed });
        void refreshRecent();
      });
    writes.current = write.catch(fail);
    return write;
  }, [fail, refreshRecent]);
  useEffect(() => {
    const flush = () => { if (!audio.current?.paused) void save(false).catch(() => {}); };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [save]);

  const stop = useCallback(() => {
    ++selection.current;
    void save(false).catch(() => {});
    clearRememberedEpisode();
    active.current = null;
    audio.current?.pause();
    audio.current?.removeAttribute('src');
    audio.current?.load();
    applySleepState(IDLE_SLEEP_TIMER, false);
    setTrack(null); setPlaying(false); setTime(0); setDuration(0); setWaiting(false); setPanel(null);
  }, [save, applySleepState]);
  // Restore the last active in-progress episode paused in the bar when reopening the window.
  useEffect(() => {
    if (server.state !== 'running' || restored.current || active.current) return;
    restored.current = true;
    const saved = readRememberedEpisode();
    if (!saved) return;
    const request = selection.current;
    void api<PodcastEpisode>(episodePath(saved.id)).then(detail => {
      if (request !== selection.current || active.current) return;
      if (!detail.downloaded || detail.completed) {
        clearRememberedEpisode();
        return;
      }
      const player = audio.current;
      if (!player) return;
      active.current = { item: saved, detail };
      setTrack(active.current);
      chosenTime.current = null;
      requestedTime.current = detail.position;
      player.defaultPlaybackRate = detail.playback?.settings.speed ?? 1;
      finished.current = false;
      dirtyProgress.current = false;
      setTime(detail.position);
      setDuration(detail.duration || detail.details?.duration || 0);
      const revision = detail.audioRevision ? `?revision=${encodeURIComponent(detail.audioRevision)}` : '';
      player.src = `${apiBase()}/api/v1${episodePath(saved.id)}/audio${revision}`;
      lastWrite.current = Date.now();
    }).catch(() => {});
  }, [server.state]);
  const updateDetail = useCallback((detail: PodcastEpisode) => {
    if (active.current?.item.id !== detail.itemId) return;
    if (active.current.detail.audioRevision && detail.audioRevision !== active.current.detail.audioRevision) {
      stop();
      return;
    }
    active.current = { ...active.current, detail };
    setTrack(active.current);
  }, [stop]);
  const play = useCallback(async (item: Episode, at?: number, known?: PodcastEpisode) => {
    const request = ++selection.current;
    setWaiting(false);
    const player = audio.current;
    if (!player) return;
    const same = active.current?.item.id === item.id;
    if (!same) {
      const detail = known ?? await api<PodcastEpisode>(episodePath(item.id));
      if (request !== selection.current) return;
      if (!detail.downloaded) throw new Error('Download this episode to play it.');
      void save(false).catch(() => {});
      player.pause();
      active.current = { item, detail };
      setTrack(active.current);
      writeRememberedEpisode(item);
      chosenTime.current = at ?? null;
      requestedTime.current = at ?? (detail.completed ? 0 : detail.position);
      player.defaultPlaybackRate = detail.playback?.settings.speed ?? 1;
      finished.current = false;
      dirtyProgress.current = false;
      setTime(requestedTime.current); setDuration(detail.duration || detail.details?.duration || 0);
      if (sleepRef.current.option === 'end_of_chapter') {
        applySleepState(seekSleepTimer(sleepRef.current, requestedTime.current, detail.chapters), false);
      }
      const revision = detail.audioRevision ? `?revision=${encodeURIComponent(detail.audioRevision)}` : '';
      player.src = `${apiBase()}/api/v1${episodePath(item.id)}/audio${revision}`;
      lastWrite.current = 0;
    } else if (at !== undefined || finished.current) {
      chosenTime.current = at ?? null;
      const position = playbackStart(at ?? 0, player.duration, active.current!.detail.playback?.settings ?? PLAYBACK_DEFAULTS, at !== undefined, active.current!.detail.adBreaks, active.current!.detail.chapterSource ?? null);
      if (player.readyState >= 1) {
        player.currentTime = Math.min(position, player.duration || position);
        setTime(player.currentTime);
      } else {
        requestedTime.current = position;
        setTime(position);
      }
      setSeekTick(n => n + 1);
      finished.current = false;
    }
    if (active.current) void boost.apply(player, active.current.detail.playback?.settings.voiceBoost ?? false).catch(fail);
    try { await player.play(); }
    catch (error) { if (request === selection.current && (error as Error).name !== 'AbortError') throw error; }
  }, [save, boost, fail]);
  const openPassage = useCallback(async (item: Episode, seconds: number | null) => {
    const request = ++selection.current;
    setWaiting(false);
    const detail = await api<PodcastEpisode>(episodePath(item.id));
    if (request !== selection.current) return;
    if (seconds !== null && detail.downloaded) {
      setPanel('transcript');
      await play(item, seconds, detail);
    } else {
      const episode = await api<Item>(`/items/${encodeURIComponent(item.id)}`);
      if (request !== selection.current) return;
      setPassage({ item: episode, seconds });
      setPanel('passage');
    }
  }, [play]);
  const pause = useCallback(() => {
    ++selection.current;
    setWaiting(false);
    audio.current?.pause();
  }, []);
  const toggle = useCallback(() => {
    ++selection.current;
    setWaiting(false);
    if (active.current && audio.current?.paused) void play(active.current.item).catch(fail);
    else audio.current?.pause();
  }, [play, fail]);
  const seek = useCallback((seconds: number) => {
    const player = audio.current;
    if (player && Number.isFinite(player.duration)) {
      chosenTime.current = Math.min(Math.max(0, seconds), player.duration);
      player.currentTime = chosenTime.current;
      setTime(player.currentTime);
      setSeekTick(n => n + 1);
      finished.current = false;
      dirtyProgress.current = true;
      if (sleepRef.current.option === 'end_of_chapter') {
        applySleepState(seekSleepTimer(sleepRef.current, player.currentTime, active.current?.detail.chapters ?? []), !player.paused);
      }
    }
  }, [applySleepState, setTime]);
  const skipAd = useCallback((seconds: number) => {
    seek(seconds);
    bumper.play(volumeRef.current);
  }, [seek, bumper]);
  const ended = async () => {
    const request = selection.current;
    setPlaying(false);
    finished.current = true;
    const stopForSleep = sleepRef.current.option === 'end_of_episode' || sleepRef.current.option === 'end_of_chapter';
    const sleepEndNotice = sleepRef.current.option === 'end_of_chapter'
      ? 'Sleep timer paused at end of chapter.'
      : 'Sleep timer paused at end of episode.';
    if (stopForSleep) applySleepState(IDLE_SLEEP_TIMER, false);
    await save(true);
    const next = await refreshQueue();
    if (request !== selection.current) return;
    if (stopForSleep) {
      announce(sleepEndNotice);
      return;
    }
    announce('Episode finished.');
    const first = next.items[0];
    if (first?.downloaded) await play(first);
    else if (first) {
      setPanel(open => open ?? 'queue');
      // Wait only for a download that's on its way. Otherwise Up Next shows the episode with its Download button.
      if (first.downloading) setWaiting(true);
      else announce(`Download ${first.title} to keep listening.`);
    } else {
      clearRememberedEpisode();
    }
  };
  useEffect(() => {
    if (!waiting || !queue) return;
    const first = queue.items[0];
    if (!first || (!first.downloaded && !first.downloading)) setWaiting(false);
    else if (first.downloaded) void play(first).catch(fail);
  }, [waiting, queue, play, fail]);

  const markCompleted = useCallback(async (id: string, detail: PodcastEpisode, completed: boolean) => {
    const current = active.current?.item.id === id;
    const body = { position: current ? timeRef.current : detail.position, duration: current ? durationRef.current : detail.duration,
      completed, at: new Date().toISOString() };
    if (current) finished.current = completed;
    const write = writes.current.then(() => api<PodcastEpisode>(`${episodePath(id)}/progress`, { method: 'PATCH', body }));
    writes.current = write.then(() => {}, () => {});
    try {
      const result = await write;
      const { itemId, position, duration, completed: saved } = result;
      setSavedProgress({ itemId, position, duration, completed: saved });
      updateDetail(result); await Promise.all([refreshQueue(), refreshRecent()]); return result;
    } catch (error) {
      if (current && active.current?.item.id === id) finished.current = detail.completed;
      throw error;
    }
  }, [updateDetail, refreshQueue, refreshRecent]);

  const detailId = track?.item.id;
  const scanPending = track?.detail.chapterScanPending || track?.detail.playback?.silenceState === 'pending';
  const processing = track?.detail.jobs.some(job => job.state === 'queued' || job.state === 'running');
  useEffect(() => {
    if (!detailId || server.state !== 'running') return;
    let current = true, sequence = 0;
    const read = () => {
      const request = ++sequence;
      void api<PodcastEpisode>(episodePath(detailId)).then(detail => { if (current && request === sequence) updateDetail(detail); }).catch(error => { if (current) fail(error); });
    };
    read();
    const timer = scanPending || processing ? setInterval(read, 2500) : undefined;
    window.addEventListener('podcast-playback-changed', read);
    window.addEventListener('focus', read);
    const unsubscribe = onTurnEnded(read);
    return () => { current = false; clearInterval(timer); unsubscribe(); window.removeEventListener('podcast-playback-changed', read); window.removeEventListener('focus', read); };
  }, [detailId, panel, processing, scanPending, fail, updateDetail, epoch, server.state]);
  useEffect(() => {
    const openQueue = () => { void refreshQueue(); void refreshRecent(); setPanel('queue'); };
    window.addEventListener('fn:open-up-next', openQueue);
    return () => window.removeEventListener('fn:open-up-next', openQueue);
  }, [refreshQueue, refreshRecent]);
  const setSpeed = useCallback((value: number) => {
    const id = active.current?.detail.playback?.sourceId;
    if (!id) return;
    speedWrites.current = speedWrites.current.then(async () => {
      const result = await api<ShowPlayback>(playbackPath(id), { method: 'PATCH', body: { settings: { speed: value } } });
      const detail = active.current?.detail;
      if (detail?.playback?.sourceId === id) updateDetail({ ...detail, playback: { ...detail.playback, settings: result.settings } });
      playbackChanged();
    }).catch(fail);
  }, [updateDetail, fail]);
  const setSkipSponsors = useCallback((value: boolean) => {
    const id = active.current?.detail.playback?.sourceId;
    if (!id) return;
    const current = active.current?.detail;
    if (current?.playback?.sourceId === id) updateDetail({ ...current, playback: { ...current.playback, settings: { ...current.playback.settings, skipSponsors: value } } });
    speedWrites.current = speedWrites.current.then(async () => {
      const result = await api<ShowPlayback>(playbackPath(id), { method: 'PATCH', body: { settings: { skipSponsors: value } } });
      const detail = active.current?.detail;
      if (detail?.playback?.sourceId === id) updateDetail({ ...detail, playback: { ...detail.playback, settings: result.settings } });
      playbackChanged();
    }).catch(fail);
  }, [updateDetail, fail]);
  const voiceBoost = track?.detail.playback?.settings.voiceBoost ?? false;
  useEffect(() => {
    if (audio.current && (!voiceBoost || playing)) void boost.apply(audio.current, voiceBoost).catch(fail);
  }, [boost, playing, voiceBoost, fail]);
  useEffect(() => () => { boost.close(); bumper.close(); }, [boost, bumper]);

  const mediaActions = useRef({ play: () => {}, pause: () => {}, seek, skip: (_delta: number) => {} });
  mediaActions.current = {
    play: () => { if (active.current) void play(active.current.item).catch(fail); },
    pause: () => { ++selection.current; setWaiting(false); audio.current?.pause(); },
    seek, skip: delta => seek((audio.current?.currentTime ?? 0) + delta),
  };
  useEffect(() => {
    const media = navigator.mediaSession;
    if (!media || !track || typeof MediaMetadata === 'undefined') return;
    media.metadata = new MediaMetadata({ title: track.item.title, artist: track.item.sourceName });
    const actions: Partial<Record<MediaSessionAction, MediaSessionActionHandler>> = {
      play: () => mediaActions.current.play(), pause: () => mediaActions.current.pause(),
      seekbackward: event => mediaActions.current.skip(-(event.seekOffset ?? 15)),
      seekforward: event => mediaActions.current.skip(event.seekOffset ?? 30),
      seekto: event => { if (event.seekTime !== undefined) mediaActions.current.seek(event.seekTime); },
    };
    const registered: MediaSessionAction[] = [];
    for (const [key, handler] of Object.entries(actions)) {
      try { media.setActionHandler(key as MediaSessionAction, handler); registered.push(key as MediaSessionAction); }
      catch { /* This webview does not support this media key. */ }
    }
    return () => { for (const key of registered) media.setActionHandler(key, null); media.metadata = null; };
  }, [track?.item]);
  useEffect(() => {
    if (navigator.mediaSession) navigator.mediaSession.playbackState = !track ? 'none' : playing ? 'playing' : 'paused';
  }, [track, playing]);
  useEffect(() => { if (audio.current) audio.current.playbackRate = speed; }, [speed]);

  useEffect(() => {
    if (audio.current) audio.current.volume = effectiveSleepVolume(sleepRef.current, volume, playing);
  }, [volume, playing]);
  useEffect(() => {
    if (!playing || sleepTimer.option === 'off') return;
    const timer = setInterval(() => {
      const player = audio.current;
      if (!player || player.paused) return;
      const { next, triggeredNotice } = tickSleepTimer(sleepRef.current, {
        playing: true,
        nowMs: Date.now(),
        currentTime: player.currentTime,
      });
      if (triggeredNotice) {
        applySleepState(IDLE_SLEEP_TIMER, false);
        player.pause();
        player.volume = volumeRef.current;
        announce(triggeredNotice);
      } else {
        applySleepState(next, true);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [playing, sleepTimer.option, applySleepState, announce]);

  const audioEvents = {
    onLoadedMetadata: () => {
      const player = audio.current;
      if (!player || !active.current) return;
      const settings = active.current.detail.playback?.settings ?? PLAYBACK_DEFAULTS;
      if (requestedTime.current !== null) player.currentTime = Math.min(playbackStart(requestedTime.current, player.duration, settings, chosenTime.current !== null, active.current.detail.adBreaks, active.current.detail.chapterSource ?? null), player.duration || 0);
      requestedTime.current = null;
      player.playbackRate = settings.speed; setDuration(player.duration); setTime(player.currentTime); setSeekTick(n => n + 1);
    },
    onPlay: () => {
      window.dispatchEvent(new Event('fn:podcast-started'));
      dirtyProgress.current = true;
      setPlaying(true);
      if (sleepRef.current.option !== 'off') {
        applySleepState(resumeSleepTimer(sleepRef.current, Date.now()), true);
      }
    },
    onPause: () => {
      setPlaying(false);
      if (sleepRef.current.option !== 'off') {
        applySleepState(pauseSleepTimer(sleepRef.current, Date.now()), false);
      }
      if (!audio.current?.ended) void save(false).catch(() => {});
    },
    onTimeUpdate: () => {
      const player = audio.current;
      if (!player || requestedTime.current !== null) return;
      const playback = active.current?.detail.playback;
      if (playback && !player.paused && !player.seeking) {
        dirtyProgress.current = true;
        const sponsorTarget = sponsorSkipTarget(player.currentTime, player.duration, playback.settings, chosenTime.current, active.current?.detail.adBreaks, active.current?.detail.chapterSource ?? null);
        const target = sponsorTarget ?? playbackSkip(player.currentTime, player.duration, playback.settings, playback.silences, chosenTime.current, active.current?.detail.adBreaks, active.current?.detail.chapterSource ?? null);
        if (target !== null) {
          player.currentTime = target;
          if (sponsorTarget !== null) bumper.play(volumeRef.current);
        }
      }
      setTime(player.currentTime);
      if (!player.paused && player.currentTime >= 1 && (lastWrite.current === 0 || Date.now() - lastWrite.current > 10000)) void save(false).catch(() => {});
    },
    onSeeked: () => { if (audio.current?.paused && !audio.current.ended) void save(false).catch(() => {}); },
    onEnded: () => void ended().catch(fail),
    onError: () => { if (active.current) { setPlaying(false); fail(new Error('This audio could not be played. Check the episode’s download.')); } },
  };
  const sleepTimerLabel = sleepTimerShortLabel(sleepTimer);
  // Keep high-frequency time ticks in their own context while keeping low-frequency duration and scrub updates here.
  const playbackValue = useMemo(() => ({
    excerpt, setExcerpt, track, playing, duration, seekTick, currentTime, currentDuration, speed, setSpeed, skipSponsors, setSkipSponsors,
    volume, setVolume, sleepTimer, sleepTimerLabel, setSleepTimer, extendSleepTimer: addSleepTime, savedProgress, queue,
    recent, change, refreshQueue, refreshRecent, waiting, play, pause, openPassage, passage, toggle, seek, skipAd, stop,
    markCompleted, panel, setPanel, updateDetail,
  }), [
    excerpt, track, playing, duration, seekTick, currentTime, currentDuration, speed, setSpeed, skipSponsors, setSkipSponsors,
    volume, sleepTimer, sleepTimerLabel, setSleepTimer, addSleepTime, savedProgress, queue,
    recent, change, refreshQueue, refreshRecent, waiting, play, pause, openPassage, passage, toggle, seek, skipAd, stop,
    markCompleted, panel, updateDetail,
  ]);
  const timeValue = useMemo(() => ({ time, duration }), [time, duration]);
  return { audio, audioEvents, playbackValue, timeValue };
}

type PlaybackContextValue = ReturnType<typeof usePlayback>['playbackValue'];
type PlaybackTimeValue = ReturnType<typeof usePlayback>['timeValue'];
const PlaybackContext = createContext<PlaybackContextValue | null>(null);
const PlaybackTimeContext = createContext<PlaybackTimeValue | null>(null);
export function PlaybackProvider({ children }: { children: ReactNode }) {
  const { audio, audioEvents, playbackValue, timeValue } = usePlayback();
  return (
    <PlaybackContext.Provider value={playbackValue}>
      <PlaybackTimeContext.Provider value={timeValue}>
        <audio ref={audio} crossOrigin="anonymous" preload="metadata" {...audioEvents} />
        {children}
      </PlaybackTimeContext.Provider>
    </PlaybackContext.Provider>
  );
}
export function usePodcastPlayback() {
  const player = useContext(PlaybackContext);
  if (!player) throw new Error('Podcast playback requires the window player.');
  return player;
}
export function usePodcastTime() {
  const clock = useContext(PlaybackTimeContext);
  if (!clock) throw new Error('Podcast playback requires the window player.');
  return clock;
}
