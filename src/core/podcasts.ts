import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, createReadStream, existsSync, fstatSync, openSync, readFileSync, statSync, unlinkSync, readdirSync } from 'node:fs';
import { chmod, rename, rm, statfs } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { z } from 'zod';
import { fetchPodcastMedia, type PodcastFetcher } from '../connectors/podcast-media.js';
import { uploadElevenLabsSpeechToText, type ElevenLabsTranscriber } from '../connectors/api-http.js';
import { privateDirectory } from './credentials.js';
import { podcastAudio } from './podcast-audio.js';
import { isDue, nextRun } from './schedule.js';
import { PODCAST_AUTO_CHAPTERS, PODCAST_DEFAULT_KEYS, PODCAST_DEFAULTS, PODCAST_LIBRARY_MIB, UP_NEXT_LIMIT, queueChange, upNextPlanInput, type QueueChange, type UpNext, type UpNextPlan, podcastLibraryChange, podcastSettings, podcastSettingsChange, podcastSettingsPatch, transcriptSpeakersPatch, type PodcastDefaults, type PodcastSettings, type PodcastJob, type PodcastJobKind, type PodcastJobStage, type PodcastTranscriptOrigin, type PodcastTranscriptProvider, type TranscriptSegment } from './podcast-types.js';
import { elevenLabsKeyterms, ffmpegExecutable, ffprobeExecutable, parseElevenLabsTranscript, parseTranscript, podcastTools, transcribePodcast, transcriptionStatus, type PodcastTranscriber } from './podcast-transcripts.js';
import { PLAYBACK_DEFAULTS, type EpisodePlayback, type PlaybackPatch, type PlaybackPreferences, type ShowPlayback } from './podcast-playback.js';
import { playbackChange } from './podcast-types.js';
import { embeddedChapters, markerEvidence, markerProblem, markerRanges, podcastAdBreaks, PROBE_DEADLINE, publisherChapters } from './podcast-chapters.js';
import { NEW_EPISODE_MARGIN_MS, relatedShows } from './podcast-discovery.js';
import { clipInput, cutPodcastClip } from './podcast-clips.js';
import { MAX_CLIP_SECONDS, podcastQuote } from './podcast-excerpts.js';
import { detectSilences, SILENCE_DEADLINE } from './podcast-silences.js';
import { WhisperDownloads } from './whisper-models.js';
import type { AdRange, Item, PodcastChapter, RecentlyPlayedPodcasts } from './types.js';
import type { Store } from './store.js';

const MiB = 1024 * 1024;
const MAX_FILE = 512 * MiB;
const MAX_JOBS = 100;
const DAY = 86400000;
/** `at` is when the person was there, on the device they listened on. A later position already saved wins. */
const progressInput = z.strictObject({ position: z.number().min(0).max(604800), duration: z.number().min(0).max(604800), completed: z.boolean(), at: z.iso.datetime({ offset: true }).optional() });
const FILE = /^[a-f0-9-]{36}\.(?:media|partial|wav|json)$/;

/** Podcast jobs and library rules. Every adapter uses this same boundary. */
/** A refusal a client can act on carries the code that says how. Anything else is an invalid request. */
export type PodcastRefusal = 'stale' | 'limit_reached' | 'busy' | 'not_set_up';
export class PodcastError extends Error { constructor(message: string, readonly code?: PodcastRefusal) { super(message); } }
export class PodcastClipBusy extends PodcastError {}
/** There is nothing to play: no file here, or a link that has run out or was never made. */
export class AudioMissing extends Error {}
/** A range the file can't give. `size` is the file's, for the answer's `Content-Range`. */
export class AudioRangeError extends Error { constructor(readonly size: number) { super('The requested range is outside the audio file.'); } }

/** Opens a local audio file once and prepares a full or HTTP byte-range stream without a stat/open race. */
export function openAudioRange(file: string, mime: string, range: string | undefined, missingMessage: string) {
  let fd: number;
  try { fd = openSync(file, 'r'); }
  catch { throw new AudioMissing(missingMessage); }
  try {
    const size = fstatSync(fd).size;
    if (!size) { closeSync(fd); throw new AudioMissing(missingMessage); }
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) { closeSync(fd); throw new AudioRangeError(size); }
      if (!match[1]) start = Math.max(0, size - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
        closeSync(fd);
        throw new AudioRangeError(size);
      }
    }
    let consumed = false;
    const openedFd = fd;
    return {
      status: range ? 206 : 200,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
      stream: () => {
        consumed = true;
        return createReadStream('', { fd: openedFd, autoClose: true, start, end });
      },
      close: () => {
        if (!consumed) { consumed = true; try { closeSync(openedFd); } catch { /* Already closed. */ } }
      },
    };
  } catch (error) {
    if (!(error instanceof AudioMissing) && !(error instanceof AudioRangeError)) {
      try { closeSync(fd); } catch { /* Already closed. */ }
    }
    throw error;
  }
}

/** How long a link to play an episode works: long enough for a long episode, paused and picked up again. */
export const AUDIO_LINK_HOURS = 12;
const MOST_AUDIO_LINKS = 500;
/** The two lanes jobs run in, side by side. */
const LANES: readonly PodcastJobKind[] = ['download', 'transcript'];
/** How long a transcription may take: as long as the episode, from an hour up to six, the most a local file can hold. */
const TRANSCRIBE_LEAST_MS = 60 * 60_000;
const TRANSCRIBE_MOST_MS = 6 * 60 * 60_000;
const PODCAST_LIBRARY_LIMIT = 'podcast.libraryMaxMiB';
const LIBRARY_FULL = 'Podcast audio for the whole library has reached its storage limit, so automatic downloads wait. Remove some downloads, or raise the limit on the Podcasts page.';
const hashed = (value: string) => createHash('sha256').update(value).digest('hex');

/** Where a phone plays an episode from. A link to the library is a short-lived address a system player can open as it is. */
export type PodcastPlay =
  | { from: 'library'; token: string; expiresAt: string; mime: string; bytes: number }
  | { from: 'publisher'; url: string; mime: string | null; bytes: number | null };

export class PodcastLibrary {
  fetcher: PodcastFetcher = fetchPodcastMedia;
  silenceDetector = detectSilences;
  chapterProbe = embeddedChapters;
  clipCutter = cutPodcastClip;
  private clipping: AbortController | null = null;
  private probing: { token: string; controller: AbortController } | null = null;
  private scanning: { token: string; controller: AbortController } | null = null;
  transcriber: PodcastTranscriber = transcribePodcast;
  elevenLabsTranscriber: ElevenLabsTranscriber = uploadElevenLabsSpeechToText;
  chapterGenerator: ((input: {
    itemId: string; title: string; sourceName: string; duration: number;
    segments: readonly TranscriptSegment[]; speakers?: Record<string, string>;
    scheduled: boolean;
  }, signal: AbortSignal) => Promise<PodcastChapter[]>) | null = null;
  private readonly chapterTasks = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  tools = podcastTools();
  readonly modelDownloads = new WhisperDownloads();
  private readonly directory: string;
  private running: Promise<void> | null = null;
  /** Each lane's worker, and the job each is running. */
  private readonly scanRequested = new Set<'silence' | 'chapters'>();
  private readonly lanes = new Map<PodcastJobKind | 'silence' | 'chapters', Promise<void>>();
  private readonly active = new Map<PodcastJobKind, {
    itemId: string; token: string; controller: AbortController;
    stage?: PodcastJobStage; progress?: number | null; provider?: PodcastTranscriptOrigin;
  }>();
  private closed = false;
  private automatic = true;
  private isOffline: (() => boolean) | undefined;
  /**
   * Whether this process looks through every download for chapters and pauses. A command that waits for one episode
   * turns it off, so it doesn't wait for the whole library, and the app or a scheduled refresh does those.
   */
  scans = true;
  private lastFileSweep = 0;
  /** Links to play an episode, by a hash of their token, in memory, so a restart ends them all. */
  private readonly links = new Map<string, { itemId: string; holder: string | null; expires: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  constructor(
    private readonly store: Store,
    dataDir: string,
    private readonly now: () => number,
    private readonly protect: () => readonly string[],
    private readonly elevenLabsKey: () => string | undefined = () => undefined,
  ) {
    this.directory = join(dataDir, 'podcast-media');
  }
  private hasElevenLabsKey(): boolean {
    try { return Boolean(this.elevenLabsKey()); } catch { return false; }
  }
  private transcriptionInfo() {
    return { ...transcriptionStatus(this.tools), elevenlabs: this.hasElevenLabsKey() };
  }
  private setProgress(lane: PodcastJobKind, token: string, update: { stage?: PodcastJobStage; progress?: number | null; provider?: PodcastTranscriptOrigin }) {
    const current = this.active.get(lane);
    if (!current || current.token !== token) return;
    if (update.stage !== undefined) current.stage = update.stage;
    if (update.progress !== undefined) current.progress = update.progress;
    if (update.provider !== undefined) current.provider = update.provider;
  }
  private publicJob(entry: PodcastJob) {
    const { token: _token, leaseUntil: _lease, ...job } = entry;
    const running = job.state === 'running' ? this.active.get(job.kind) : undefined;
    if (running && running.itemId === job.itemId) {
      return {
        ...job,
        ...(running.stage !== undefined ? { stage: running.stage } : {}),
        ...(running.progress !== undefined ? { progress: running.progress } : {}),
        ...(running.provider !== undefined ? { provider: running.provider } : {}),
      };
    }
    const paused = job.state === 'queued' && job.automatic && !job.localDownloadOnly && !this.automatic;
    if (job.kind === 'transcript' && job.state === 'queued') {
      const chosen = this.store.settingGet(`podcast.provider.${job.itemId}`);
      if (chosen === 'elevenlabs' || chosen === 'local') return { ...job, provider: chosen, ...(paused ? { paused: true } : {}) };
    }
    return paused ? { ...job, paused: true } : job;
  }
  private folder() { privateDirectory(this.directory); return this.directory; }
  private path(file: string) { if (!FILE.test(file)) throw new PodcastError('Invalid podcast file.'); return join(this.directory, file); }
  private item(id: string) {
    const item = this.store.itemGet(id);
    if (item.connectorId !== 'podcast') throw new PodcastError('This item is not a podcast episode.');
    return item;
  }
  private source(id: string) { const source = this.store.sourceGet(id); if (source.connectorId !== 'podcast') throw new PodcastError('This source is not a podcast.'); return source; }
  private playbackDefaults(): PlaybackPreferences {
    return { ...PLAYBACK_DEFAULTS, ...this.store.settingGet('podcast.playback.defaults') as Partial<PlaybackPreferences> };
  }
  private effectivePlayback(sourceId: string) { return { ...this.playbackDefaults(), ...this.store.podcasts.playbackOverrides(sourceId) }; }
  playback(sourceId: string | null): ShowPlayback {
    if (sourceId !== null) this.source(sourceId);
    const overrides = sourceId === null ? {} : this.store.podcasts.playbackOverrides(sourceId);
    return { settings: { ...this.playbackDefaults(), ...overrides }, overrides, ffmpeg: Boolean(ffmpegExecutable(this.tools)) };
  }
  playbackPreview(sourceId: string | null, change: PlaybackPatch | null) {
    const defaults = this.playbackDefaults();
    const current = sourceId === null ? defaults : this.store.podcasts.playbackOverrides(sourceId);
    const { skipSponsors, ...other } = change ?? {};
    const settings: Partial<PlaybackPreferences> = change === null ? {} : { ...current, ...other };
    if (skipSponsors === null) delete settings.skipSponsors;
    else if (skipSponsors !== undefined) settings.skipSponsors = skipSponsors;
    return { settings: { ...(sourceId === null ? PLAYBACK_DEFAULTS : defaults), ...settings }, overrides: sourceId === null ? {} : settings };
  }
  playbackToken(sourceId: string | null) {
    const { settings, overrides } = this.playback(sourceId);
    return hashed(JSON.stringify([sourceId, this.playbackDefaults(), settings, overrides]));
  }
  setPlayback(sourceId: string | null, input: unknown): ShowPlayback {
    const { settings, token } = playbackChange.parse(input);
    this.store.atomically(() => {
      const before = this.playback(sourceId);
      if (token && token !== this.playbackToken(sourceId)) throw new PodcastError('Playback preferences changed. Review the current settings and try again.', 'stale');
      const defaults = this.playbackDefaults();
      const preview = this.playbackPreview(sourceId, settings);
      const nextDefaults = sourceId === null ? preview.settings : defaults;
      if (sourceId === null) this.store.settingSet('podcast.playback.defaults', nextDefaults);
      const ids = sourceId === null ? this.store.allSources().filter(s => s.connectorId === 'podcast').map(s => s.id) : [sourceId];
      for (const id of ids) {
        const old = sourceId === null ? this.store.podcasts.playbackOverrides(id) : before.overrides;
        const overrides = sourceId === null ? old : preview.overrides;
        const previous = { ...defaults, ...old }, next = { ...nextDefaults, ...overrides };
        if (JSON.stringify(previous) === JSON.stringify(next) && JSON.stringify(old) === JSON.stringify(overrides)) continue;
        this.store.podcasts.setPlaybackOverrides(id, overrides);
        if (previous.shortenSilences !== next.shortenSilences) {
          if (next.shortenSilences) this.store.podcasts.queueSilences(id);
          else this.store.podcasts.cancelPendingSilences(id);
        }
      }
    });
    if (this.scanning && !this.store.podcasts.ownsSilences(this.scanning.token)) this.scanning.controller.abort();
    this.kick('silence');
    return this.playback(sourceId);
  }
  private episodePlayback(item: Item, file: string | null): EpisodePlayback {
    const settings = this.effectivePlayback(item.sourceId);
    const result = settings.shortenSilences && file ? this.store.podcasts.silenceResult(item.id, file) : null;
    const silenceState = !result ? 'off' : result.spans !== null ? 'ready' : result.failed ? 'failed' : ffmpegExecutable(this.tools) ? 'pending' : 'unavailable';
    return { sourceId: item.sourceId, settings, silenceState, silences: result?.spans ?? [] };
  }
  /** What's stored for a show. The choices the Podcasts defaults make are in it only once the show makes its own. */
  private ownSettings(id: string): Partial<PodcastSettings> {
    return (this.store.settingGet(`podcast.settings.${id}`) ?? {}) as Partial<PodcastSettings>;
  }
  /** A show's own settings, with the Podcasts defaults for the choices they make until the show makes its own. */
  settings(id: string): PodcastSettings {
    this.source(id);
    return { ...podcastSettings.parse({ ...(this.followsDefaults(id) ? this.defaults() : {}), ...this.ownSettings(id) }), notify: this.store.podcasts.notifyEnabled(id) };
  }
  private relatedRows(id: string) {
    this.source(id);
    const credits = this.store.podcasts.discovery(id);
    if (!credits.hosts.length && !credits.recommendations.length) return [];
    return relatedShows(id, credits, this.store.podcasts.discoverySources(credits.hosts.length > 0));
  }
  related(id: string) {
    return { items: this.relatedRows(id).map(({ url: _privateFeed, ...row }) => row) };
  }
  recommendation(id: string, key: string) {
    return this.relatedRows(id).find(row => row.publisher && row.id === key);
  }
  takeReleaseNotice() {
    const refresh = this.store.podcasts.pendingRelease(this.now());
    return refresh ? this.store.atomically(() => this.store.podcasts.takeRelease(refresh)) : null;
  }
  /** Whether a show follows the Podcasts defaults, because nobody gave it download or transcript choices of its own. */
  followsDefaults(id: string): boolean {
    const own = this.ownSettings(id);
    return !PODCAST_DEFAULT_KEYS.some(key => key in own);
  }
  /** The Podcasts defaults. A damaged row is no defaults, never an error, so no show stops working over it. */
  defaults(): PodcastDefaults {
    const stored = podcastSettings.safeParse(this.store.settingGet(PODCAST_DEFAULTS) ?? {});
    const { hours, latest, newEpisodes, transcripts } = stored.success ? stored.data : podcastSettings.parse({});
    return { hours, latest, newEpisodes, transcripts };
  }
  /** The most audio the whole library keeps from automatic downloads, in MiB. */
  libraryLimit(): number {
    const stored = this.store.settingGet(PODCAST_LIBRARY_LIMIT);
    return typeof stored === 'number' && Number.isInteger(stored) && stored >= PODCAST_LIBRARY_MIB.least && stored <= PODCAST_LIBRARY_MIB.most ? stored : PODCAST_LIBRARY_MIB.standard;
  }
  /** Whether automatic downloads have to wait, with `more` bytes on the way. A download someone asks for doesn't. */
  libraryFull(more = 0): boolean { return this.store.podcasts.downloadedBytes() + more > this.libraryLimit() * MiB; }
  /** Whether the agent automatically creates chapters after transcription when an episode has none. Off by default. */
  autoChapters(): boolean {
    return this.store.settingGet(PODCAST_AUTO_CHAPTERS) === true;
  }
  /** The defaults, the library's ceiling and what it holds, and how many shows follow the defaults. */
  library() {
    const shows = this.store.allSources().filter(source => source.connectorId === 'podcast');
    return { defaults: this.defaults(), limitMiB: this.libraryLimit(), autoChapters: this.autoChapters(), bytes: this.store.podcasts.downloadedBytes(), full: this.libraryFull(),
      shows: shows.length, following: shows.filter(source => this.followsDefaults(source.id)).length, transcription: this.transcriptionInfo() };
  }
  /** What a change would do: the defaults it makes, and whether shows following them would reach the publisher more. */
  libraryPreview(input: unknown) {
    const change = podcastLibraryChange.parse(input);
    const current = this.defaults();
    const defaults: PodcastDefaults = { ...current, ...change.defaults, hours: [...new Set(change.defaults?.hours ?? current.hours)].sort((a, b) => a - b) };
    const queueingFollowing = this.store.allSources().filter(source => source.connectorId === 'podcast' && this.followsDefaults(source.id) && this.ownSettings(source.id).queueNewEpisodes).length;
    const reachesOut = defaults.hours.some(hour => !current.hours.includes(hour)) ||
      (defaults.latest > current.latest && (defaults.hours.length > 0 || defaults.newEpisodes || queueingFollowing > 0)) ||
      (defaults.newEpisodes && !current.newEpisodes) || (defaults.transcripts !== 'manual' && defaults.transcripts !== current.transcripts);
    return { defaults, limitMiB: change.limitMiB ?? this.libraryLimit(), autoChapters: change.autoChapters ?? this.autoChapters(), reachesOut, following: this.library().following, queueingFollowing };
  }
  libraryToken() {
    const followers = this.store.allSources()
      .filter(s => s.connectorId === 'podcast' && this.followsDefaults(s.id))
      .map(s => [s.id, this.ownSettings(s.id).queueNewEpisodes] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    return hashed(JSON.stringify([this.defaults(), this.libraryLimit(), this.autoChapters(), followers]));
  }
  /** Shows following the defaults start their new download schedule from now when download or transcript defaults actually change. */
  setLibrary(input: unknown, token?: string) {
    this.store.atomically(() => {
      if (token && token !== this.libraryToken()) throw new PodcastError('The Podcasts defaults or the shows following them changed. Review them again.');
      const current = this.defaults();
      const preview = this.libraryPreview(input);
      const defaultsChanged = JSON.stringify(preview.defaults) !== JSON.stringify(current);
      const downloadDefaultsChanged = JSON.stringify(preview.defaults.hours) !== JSON.stringify(current.hours)
        || preview.defaults.latest !== current.latest
        || preview.defaults.newEpisodes !== current.newEpisodes;
      const transcriptDefaultsChanged = preview.defaults.transcripts !== current.transcripts;
      const limitChanged = preview.limitMiB !== this.libraryLimit();
      const chaptersChanged = preview.autoChapters !== this.autoChapters();
      if (!defaultsChanged && !limitChanged && !chaptersChanged) return;
      if (defaultsChanged) this.store.settingSet(PODCAST_DEFAULTS, preview.defaults);
      if (limitChanged) this.store.settingSet(PODCAST_LIBRARY_LIMIT, preview.limitMiB);
      if (chaptersChanged) this.store.settingSet(PODCAST_AUTO_CHAPTERS, preview.autoChapters);
      if (downloadDefaultsChanged || transcriptDefaultsChanged) {
        for (const source of this.store.allSources()) {
          if (source.connectorId !== 'podcast' || !this.followsDefaults(source.id)) continue;
          if (downloadDefaultsChanged) {
            this.store.settingSet(`podcast.last.${source.id}`, new Date(this.now()).toISOString());
            this.store.podcasts.cancelAutomatic(source.id, 'download');
          }
          if (transcriptDefaultsChanged) {
            this.cancelPolicyTranscripts(source.id);
          }
        }
      }
    });
    this.checkActive();
    return this.library();
  }
  private batchFiles(id: string) {
    const slots = Math.max(0, MAX_JOBS - this.store.podcasts.activeJobCount());
    if (!slots) return [];
    const files = [];
    for (const row of this.store.podcasts.missingTranscripts(id)) {
      if (existsSync(this.path(row.file))) files.push(row);
      if (files.length === slots) break;
    }
    return files;
  }
  transcribeDownloadsPreview(id: string) {
    this.source(id);
    const files = this.batchFiles(id);
    return { count: files.length, token: this.batchToken(id, files), available: transcriptionStatus(this.tools).available };
  }
  private batchToken(id: string, files: ReturnType<PodcastLibrary['batchFiles']>) {
    return hashed(JSON.stringify([id, files, this.tools]));
  }
  /** Each approved job is bound to local audio and can never fetch a replacement. */
  transcribeDownloads(id: string, token?: string) {
    this.source(id);
    if (!transcriptionStatus(this.tools).available) throw new PodcastError('Set up local transcription in Settings first.', 'not_set_up');
    return this.store.atomically(() => {
      const files = this.batchFiles(id);
      if (token && token !== this.batchToken(id, files)) throw new PodcastError('The downloads or transcription setup changed. Review them again.');
      for (const row of files) {
        this.store.settingRemove(`podcast.request.${row.id}.transcript`);
        this.store.podcasts.enqueue(row.id, 'transcript', true, row.file);
      }
      return { queued: files.length };
    });
  }
  status(id: string) {
    const source = this.source(id);
    const settings = this.settings(id);
    const files = this.store.podcasts.files(id);
    const next = source.enabled ? nextRun(settings.hours, this.now()) : null;
    return { sourceId: id, settings, paused: !source.enabled, nextAt: next === null ? null : new Date(next).toISOString(),
      lastRunAt: this.store.settingGet(`podcast.checked.${id}`) ?? null,
      storage: { downloads: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), pinned: files.filter(file => file.pinned).length, transcripts: this.store.podcasts.transcriptCount(id), readyToTranscribe: this.batchFiles(id).length },
      jobs: this.store.podcasts.jobs(id).slice(-100).map(job => this.publicJob(job)),
      transcription: this.transcriptionInfo(), maxFileMiB: MAX_FILE / MiB, followsDefaults: this.followsDefaults(id),
    };
  }
  /**
   * The length of the file, measured by playing it or reading it, takes precedence. Before either, a moment counts if
   * it's inside the feed's length or the transcript, because a show that inserts ads at download makes the file longer
   * than the feed says, and a citation usually comes from a transcript of that file.
   */
  containsMoment(item: Item, seconds: number): boolean {
    if (item.connectorId !== 'podcast' || !Number.isFinite(seconds) || seconds < 0) return false;
    const { file, duration } = this.store.podcasts.state(item.id);
    const measured = duration || (file ? this.store.podcasts.fileChapters(item.id, file)?.duration ?? 0 : 0);
    if (measured) return seconds < measured;
    const spoken = this.store.podcasts.transcript(item.id)?.segments.reduce((end, cue) => Math.max(end, cue.end ?? cue.start ?? 0), 0) ?? 0;
    return seconds < (item.podcast?.duration || 0) || seconds <= spoken;
  }
  read(id: string) { return this.episode(id).detail; }
  private episode(id: string) {
    const item = this.item(id);
    const { file, ...state } = this.store.podcasts.state(id);
    const downloaded = Boolean(file && existsSync(this.path(file)));
    const transcript = this.store.podcasts.transcript(id);
    const recordedFile = transcript && transcript.origin !== 'publisher' ? this.store.podcasts.transcriptFile(id) : null;
    const audioMatch = !recordedFile ? 'unknown' : downloaded && recordedFile === file ? 'current' : 'different';
    const publisher = this.store.podcasts.chapters(id, item.podcast?.chaptersUrl);
    const embedded = downloaded && file ? this.store.podcasts.fileChapters(id, file) : null;
    const generated = !publisher.length && !(embedded?.chapters.length) ? this.store.podcasts.generatedChapters(id) : [];
    const chapters = publisher.length ? publisher : embedded?.chapters.length ? embedded.chapters : generated;
    const chapterSource = publisher.length ? 'publisher' as const : embedded?.chapters.length ? 'embedded' as const : generated.length ? 'agent' as const : null;
    const local = audioMatch === 'current' ? transcript!.segments : [];
    // Measured from this file first: read from it, played, or as long as its own transcript runs. The feed's figure is a
    // last resort, because it can be longer than the file, and the quarter-of-the-episode cap on reviewed markers uses this.
    const length = embedded?.duration || state.duration || local.reduce((end, cue) => Math.max(end, cue.end ?? 0), 0) || item.podcast?.duration || 0;
    const markers = downloaded ? this.store.podcasts.markerState(id, file) : { revision: null, batches: [] };
    const detail = { ...state, available: Boolean(podcastAudio(item.podcast)), downloaded,
      audioRevision: downloaded && file ? hashed(file) : null,
      chapters, chapterSource, chapterScanPending: downloaded && !embedded && Boolean(ffprobeExecutable(this.tools)),
      chapterGenerating: !this.closed && this.chapterTasks.has(id),
      canGenerateChapters: Boolean(this.chapterGenerator),
      reviewedMarkers: markers.batches, adBreaks: podcastAdBreaks(chapterSource === 'agent' ? [] : chapters, local, length, markers.batches.flatMap(b => b.ranges)), playback: this.episodePlayback(item, downloaded ? file : null),
      transcriptSource: this.publisherFirst(item) ? 'publisher' as const : 'local' as const,
      details: item.podcast ?? null, transcript: transcript ? { ...transcript, audioMatch } : null,
      jobs: this.store.podcasts.jobs(item.sourceId).filter(job => job.itemId === id).map(job => this.publicJob(job)),
      transcription: this.transcriptionInfo(),
    };
    return { detail, length, revision: markers.revision };
  }
  markers(id: string) {
    const { detail, length } = this.episode(id);
    return { duration: length, currentLocalTranscript: detail.transcript?.audioMatch === 'current', batches: detail.reviewedMarkers, breaks: detail.adBreaks };
  }
  markerPreview(id: string, ranges: AdRange[]) {
    const sorted = markerRanges.parse(ranges).sort((a, b) => a.start - b.start);
    const { detail, length, revision } = this.episode(id);
    const transcript = detail.transcript;
    const evidence = sorted.map(range => markerEvidence(range, transcript?.segments ?? []));
    const problem = transcript?.audioMatch !== 'current' ? 'Make a local transcript of the current download before proposing ad markers.'
      : markerProblem(sorted, detail.reviewedMarkers.flatMap(b => b.ranges), detail.adBreaks, evidence, length);
    const token = hashed(JSON.stringify([id, detail.audioRevision, length, revision, transcript, sorted]));
    return { ranges: sorted, evidence, token, problem };
  }
  addMarkers(id: string, ranges: AdRange[], token: string) {
    return this.store.atomically(() => {
      const preview = this.markerPreview(id, ranges);
      if (token !== preview.token) throw new PodcastError('This recording, transcript or its markers changed. Review a new proposal.');
      if (preview.problem) throw new PodcastError(preview.problem);
      const { batches } = this.store.podcasts.markerState(id);
      this.store.podcasts.setMarkers(id, randomUUID(), [...batches, { batch: token, ranges: preview.ranges }]);
      return { added: ranges.length };
    });
  }
  /** Each approval has its own batch. Undo can never replace another decision or touch a new recording. */
  undoMarkers(id: string, batch: string) {
    this.item(id);
    return this.store.atomically(() => {
      const { batches } = this.store.podcasts.markerState(id);
      const found = batches.find(b => b.batch === batch);
      if (!found) return { undone: 0 };
      this.store.podcasts.setMarkers(id, randomUUID(), batches.filter(b => b.batch !== batch));
      return { undone: found.ranges.length };
    });
  }
  upNext(): UpNext {
    const rows = this.store.podcasts.upNext();
    return { revision: hashed(JSON.stringify(rows.map(row => row.id))), items: rows.map(({ id, title, sourceName, file, download }) => {
      const downloaded = Boolean(file && existsSync(this.path(file)));
      // An automatic job only runs where the schedule does, so without it nothing is coming and a player shouldn't wait.
      return { id, title, sourceName, downloaded, downloading: !downloaded && download !== null && (!download.automatic || this.automatic) };
    }) };
  }
  /** Most recently played podcast episodes across all shows, newest first. */
  recentlyPlayed(limit = 20): RecentlyPlayedPodcasts {
    const safe = Math.min(50, Math.max(1, Math.trunc(limit)));
    const rows = this.store.podcasts.recentlyPlayed(safe);
    return {
      items: rows.map(({ id, sourceId, sourceName, title, position, duration, completed, playedAt, file }) => ({
        id, sourceId, sourceName, title, position, duration, completed,
        downloaded: Boolean(file && existsSync(this.path(file))),
        playedAt,
      })),
    };
  }
  /** Active, paused, and failed podcast download and transcription jobs across the whole library. */
  jobs() {
    return {
      items: this.store.podcasts.jobs()
        .filter(job => job.state === 'queued' || job.state === 'running' || job.state === 'error')
        .slice(-100)
        .map(job => this.publicJob(job)),
    };
  }
  /** Bind a proposal to both the order the person saw and the media destinations a missing download would contact. */
  upNextPreview(change: QueueChange, queue = this.upNext()) {
    const item = this.item(change.id);
    const adds = change.action === 'add' && !queue.items.some(row => row.id === item.id);
    const media = adds ? this.requestPreview(item.id, 'download') : null;
    const download = media && !media.downloaded ? media : null;
    return { download, token: hashed(JSON.stringify([change, queue.revision, media?.token])) };
  }
  changeUpNext(input: unknown, approval?: string) {
    const change = queueChange.parse(input);
    return this.store.atomically(() => {
      const queue = this.upNext();
      if (change.revision && change.revision !== queue.revision) throw new PodcastError('Up Next changed. Read it again.', 'stale');
      const preview = this.upNextPreview(change, queue);
      if (approval && approval !== preview.token) throw new PodcastError('Up Next or this episode changed. Request a new approval.', 'stale');
      const before = queue.items.map(row => row.id);
      const after = [...before];
      const index = before.indexOf(change.id);
      if (change.action === 'add' && index < 0) {
        if (before.length >= UP_NEXT_LIMIT) throw new PodcastError('Up Next is full. Remove an episode first.', 'limit_reached');
        if (preview.download) this.enqueue(change.id, 'download', false, preview.download.token);
        this.store.podcasts.ensure(change.id);
        after.push(change.id);
      } else if (change.action === 'move') {
        if (index < 0 || change.position! > before.length) throw new PodcastError('Choose an episode and a position in Up Next.');
        after.splice(index, 1);
        after.splice(change.position! - 1, 0, change.id);
      } else if (change.action === 'remove' && index >= 0) {
        after.splice(index, 1);
      }
      this.store.podcasts.setUpNext(after, new Date(this.now()).toISOString(), change.action === 'remove' ? change.id : undefined);
      return { before, queue: this.upNext(), download: Boolean(preview.download) };
    });
  }
  /** Undo only the ordering. A newer queue wins and no download is requested or removed. */
  undoUpNext(before: readonly string[], after: UpNext, id: string) {
    this.store.atomically(() => {
      if (this.upNext().revision !== after.revision) throw new PodcastError('Up Next has changed since then.', 'stale');
      if (before.includes(id)) { this.item(id); this.store.podcasts.ensure(id); }
      this.store.podcasts.setUpNext(before, new Date(this.now()).toISOString(), before.includes(id) ? undefined : id);
    });
  }

  /** Preview a multi-episode Up Next playlist plan, bound to queue revision and every download destination. */
  upNextPlanPreview(input: UpNextPlan, queue = this.upNext()) {
    const plan = upNextPlanInput.parse(input);
    const before = queue.items.map(row => row.id);
    const existing = new Set(before);
    const episodes = plan.episodeIds.map(id => {
      const item = this.item(id);
      const state = this.store.podcasts.state(id);
      const durationSeconds = state.duration || item.podcast?.duration || 0;
      const alreadyQueued = existing.has(id);
      const adding = plan.mode === 'replace' ? true : !alreadyQueued;
      const media = adding ? this.requestPreview(id, 'download') : null;
      const download = media && !media.downloaded ? media : null;
      if (download && !podcastAudio(item.podcast)) {
        throw new PodcastError(`Episode "${item.title}" has no downloadable audio link.`);
      }
      const transcriptSetting = this.settings(item.sourceId).transcripts;
      return { id, title: item.title, sourceName: item.sourceName, durationSeconds, alreadyQueued, download, transcriptSetting };
    });
    const addedIds = plan.mode === 'replace'
      ? [...plan.episodeIds]
      : plan.episodeIds.filter(id => !existing.has(id));
    const after = plan.mode === 'replace'
      ? [...plan.episodeIds]
      : [...before, ...addedIds];
    const afterSet = new Set(after);
    const droppedCount = before.filter(id => !afterSet.has(id)).length;
    if (after.length > UP_NEXT_LIMIT) throw new PodcastError(`Up Next holds at most ${UP_NEXT_LIMIT} episodes.`, 'limit_reached');
    const downloads = episodes.filter((entry): entry is typeof entry & { download: NonNullable<typeof entry.download> } => Boolean(entry.download));
    const totalDurationSeconds = episodes.reduce((sum, entry) => sum + entry.durationSeconds, 0);
    const token = hashed(JSON.stringify([plan, queue.revision, downloads.map(entry => [entry.id, entry.download.token])]));
    return { plan, episodes, addedIds, after, droppedCount, downloads, totalDurationSeconds, token };
  }

  /** Builds a verified timestamped quote from stored transcript segments overlapping [startSeconds, endSeconds]. */
  quoteRange(id: string, startSeconds: number, endSeconds: number) {
    const item = this.item(id);
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds) {
      throw new PodcastError('Choose an end time after the start time.');
    }
    if (endSeconds - startSeconds > MAX_CLIP_SECONDS) {
      throw new PodcastError(`Choose a quote span of at most ${MAX_CLIP_SECONDS} seconds.`);
    }
    const transcript = this.store.podcasts.transcript(id);
    if (!transcript?.segments.length) throw new PodcastError('This episode does not have a stored transcript yet.');
    const segments = transcript.segments;
    let firstIdx = -1;
    let lastIdx = -1;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index]!;
      if (segment.start === null) continue;
      const segStart = segment.start;
      const segEnd = segment.end ?? segments[index + 1]?.start ?? segStart + 5;
      if (segEnd > startSeconds && segStart < endSeconds) {
        if (firstIdx === -1) firstIdx = index;
        lastIdx = index;
      }
    }
    if (firstIdx === -1 || lastIdx === -1) throw new PodcastError('No timed transcript passages were found in that range.');
    const state = this.store.podcasts.state(id);
    const duration = state.duration || item.podcast?.duration || 0;
    const quote = podcastQuote(item, segments, firstIdx, lastIdx, duration);
    if (!quote || !quote.words.trim()) throw new PodcastError('No transcript text was found in that range.');
    const digest = hashed(JSON.stringify([id, quote.start, quote.end, quote.words]));
    return { item, quote, passageCount: lastIdx - firstIdx + 1, digest };
  }

  /** Atomically apply a planned Up Next playlist and enqueue any needed audio downloads. */
  applyUpNextPlan(input: unknown, approval?: string) {
    const plan = upNextPlanInput.parse(input);
    return this.store.atomically(() => {
      const queue = this.upNext();
      const preview = this.upNextPlanPreview(plan, queue);
      if (approval && approval !== preview.token) throw new PodcastError('Up Next or one of these episodes changed. Request a new approval.', 'stale');
      for (const entry of preview.downloads) this.enqueue(entry.id, 'download', false, entry.download.token);
      for (const id of preview.after) this.store.podcasts.ensure(id);
      this.store.podcasts.setUpNext(preview.after, new Date(this.now()).toISOString(), undefined, plan.mode === 'replace');
      return {
        before: queue.items.map(row => row.id),
        queue: this.upNext(),
        downloads: preview.downloads.length,
        totalDurationSeconds: preview.totalDurationSeconds,
      };
    });
  }

  /** Restores Up Next order before a playlist plan ran, if Up Next has not changed since. */
  undoUpNextPlan(before: readonly string[], after: UpNext) {
    this.store.atomically(() => {
      if (this.upNext().revision !== after.revision) throw new PodcastError('Up Next has changed since then.', 'stale');
      for (const id of before) { this.item(id); this.store.podcasts.ensure(id); }
      this.store.podcasts.setUpNext(before, new Date(this.now()).toISOString(), undefined, true);
    });
  }
  progress(id: string, input: unknown) {
    this.item(id);
    const value = progressInput.parse(input);
    // A device's clock can be ahead, and nothing counts as later than now.
    const at = new Date(value.at === undefined ? this.now() : Math.min(Date.parse(value.at), this.now())).toISOString();
    this.store.podcasts.progress(id, Math.min(value.position, value.duration || value.position), value.duration, value.completed, at);
    return this.read(id);
  }
  pin(id: string, pinned: boolean) { this.item(id); this.store.podcasts.pin(id, z.boolean().parse(pinned)); return this.read(id); }
  private candidates(id: string, settings: PodcastSettings, all: boolean) {
    // Up Next is a list of what the person means to hear, so its audio stays, like saved episodes and today's selection.
    const protectedIds = new Set([...this.protect(), ...this.store.podcasts.upNext().map(row => row.id)]);
    const files = this.store.podcasts.files(id);
    let total = files.reduce((sum, file) => sum + file.bytes, 0);
    return files.filter(file => {
      if (file.pinned || file.saved || protectedIds.has(file.itemId)) return false;
      const expired = settings.keepDays !== null && Date.parse(file.downloadedAt!) < this.now() - settings.keepDays * DAY;
      if (all || expired || (settings.removePlayed && file.completed) || total > settings.maxMiB * MiB) { total -= file.bytes; return true; }
      return false;
    });
  }
  /** A notification choice cannot pin inherited audio defaults, cancel jobs, or run audio cleanup. */
  private alertsOnly(current: PodcastSettings, next: PodcastSettings, patch: Partial<PodcastSettings>) {
    if (patch.notify === undefined) return false;
    if (Object.keys(patch).length === 1) return true;
    const { notify: previous, ...before } = current, { notify: selected, ...after } = next;
    return previous !== selected && JSON.stringify(before) === JSON.stringify(after);
  }
  preview(id: string, input?: unknown, all = false, followDefaults = false) {
    const current = this.settings(id);
    const defaults = this.defaults();
    const rawPatch = podcastSettingsPatch.parse(input === undefined ? {} : input);
    const patch = followDefaults ? { ...rawPatch, ...defaults } : rawPatch;
    const settings = podcastSettings.parse({ ...current, ...patch });
    const files = !all && !followDefaults && this.alertsOnly(current, settings, patch) ? [] : this.candidates(id, settings, all);
    const token = createHash('sha256').update(JSON.stringify({ id, current, defaults, followDefaults, settings, all, files: files.map(file => [file.itemId, file.file, file.bytes]) })).digest('hex');
    return { removes: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), token, ...(followDefaults ? { defaults } : {}) };
  }
  changePreview(id: string, input: unknown) {
    const current = this.settings(id);
    const settings = podcastSettings.parse({ ...current, ...podcastSettingsChange.parse(input) });
    const preview = this.preview(id, input);
    const keepsLess = preview.removes > 0 || settings.maxMiB < current.maxMiB ||
      (settings.keepDays !== null && (current.keepDays === null || settings.keepDays < current.keepDays)) ||
      (settings.removePlayed && !current.removePlayed);
    const reachesOut = settings.hours.some(hour => !current.hours.includes(hour)) ||
      ((settings.hours.length > 0 || settings.newEpisodes || settings.queueNewEpisodes) && settings.latest > current.latest) ||
      (settings.newEpisodes && !current.newEpisodes) || (settings.queueNewEpisodes && !current.queueNewEpisodes) ||
      (settings.transcripts !== 'manual' && settings.transcripts !== current.transcripts);
    return { ...preview, settings, keepsLess, reachesOut };
  }
  private transcriptMode(item: Item, preference = this.settings(item.sourceId).transcripts) {
    if (preference !== 'prefer-local') return preference;
    if (!transcriptionStatus(this.tools).available) return 'manual';
    if (podcastAudio(item.podcast)) return 'local-only';
    const file = this.store.podcasts.state(item.id).file;
    return file && existsSync(this.path(file)) ? 'local-only' : 'manual';
  }
  private publisherFirst(item: Item, mode = this.transcriptMode(item)) {
    return mode !== 'local-only' && Boolean(item.podcast?.transcripts.length);
  }
  private requestContext(id: string) {
    const item = this.item(id);
    const settings = this.settings(item.sourceId);
    const mode = this.transcriptMode(item, settings.transcripts);
    // Bind an adaptive choice to its actual destination, even if the selected model disappears at the same path.
    return { details: item.podcast, settings: { ...settings, transcripts: mode }, tools: { ...this.tools },
      ...(settings.transcripts === 'prefer-local' ? { preference: settings.transcripts } : {}) };
  }
  requestPreview(id: string, kind: PodcastJobKind, context = this.requestContext(id)) {
    const item = this.item(id);
    const file = this.store.podcasts.state(id).file;
    const downloaded = Boolean(file && existsSync(this.path(file)));
    // Binds a click to the stored destinations, automatic follow-up, and host tools, without exposing paths.
    const token = createHash('sha256').update(JSON.stringify({ id, kind, ...context, downloaded, ...(downloaded && kind === 'transcript' ? { file } : {}) })).digest('hex');
    return { token, publisherTranscript: this.publisherFirst(item, context.settings.transcripts), downloaded,
      audioHost: podcastAudio(item.podcast) ? new URL(podcastAudio(item.podcast)!).hostname : null,
      transcriptHosts: [...new Set(item.podcast?.transcripts.map(entry => new URL(entry.url).hostname) ?? [])] };
  }
  removalPreview(id: string, kind: 'download' | 'transcript') {
    this.item(id);
    const state = this.store.podcasts.state(id);
    const content = kind === 'download' ? { file: state.file, bytes: state.bytes, pinned: state.pinned } : this.store.podcasts.transcript(id);
    const audioFile = kind === 'transcript' ? this.store.podcasts.transcriptFile(id) : null;
    const token = createHash('sha256').update(JSON.stringify({ id, kind, content, ...(audioFile ? { audioFile } : {}) })).digest('hex');
    return { token, removes: Number(kind === 'download' ? Boolean(state.file) : Boolean(content)), bytes: kind === 'download' ? state.bytes : Buffer.byteLength(JSON.stringify(content ?? '')), pinned: state.pinned };
  }
  progressKeepsLess(id: string, input: unknown) {
    const value = progressInput.parse(input);
    const item = this.item(id);
    return value.completed && !this.read(id).completed && this.settings(item.sourceId).removePlayed;
  }
  pinKeepsLess(id: string, pinned: boolean) { return !pinned && this.read(id).pinned; }
  configure(id: string, input: unknown, token?: string, followDefaults = false) {
    const changedAudio = this.store.atomically(() => {
      const current = this.settings(id);
      const defaults = this.defaults();
      const rawChange = podcastSettingsPatch.parse(input === undefined ? {} : input);
      const change = followDefaults ? { ...rawChange, ...defaults } : rawChange;
      const settings = podcastSettings.parse({ ...current, ...change });
      const preview = this.preview(id, rawChange, false, followDefaults);
      if ((token || preview.removes || followDefaults) && preview.token !== token) throw new PodcastError('Downloads or podcast defaults changed. Preview again before saving.');
      if (change.notify !== undefined) this.store.podcasts.setNotify(id, change.notify);
      if (!followDefaults && this.alertsOnly(current, settings, change)) return false;
      for (const file of this.candidates(id, settings, false)) this.store.podcasts.forgetFile(file.itemId);
      const { notify: _notify, ...audio } = settings;
      // One switch on a show must not cut it off from the defaults, so their choices are kept only where the show's differ.
      const { hours, latest, newEpisodes, transcripts, ...rest } = audio;
      const follows = followDefaults || PODCAST_DEFAULT_KEYS.every(key => JSON.stringify(audio[key]) === JSON.stringify(defaults[key]));
      this.store.settingSet(`podcast.settings.${id}`, follows ? rest : { hours, latest, newEpisodes, transcripts, ...rest });
      const downloadScheduleChanged = JSON.stringify(settings.hours) !== JSON.stringify(current.hours)
        || settings.latest !== current.latest
        || settings.newEpisodes !== current.newEpisodes
        || settings.queueNewEpisodes !== current.queueNewEpisodes;
      const transcriptSettingChanged = settings.transcripts !== current.transcripts;
      if (downloadScheduleChanged) {
        // A changed download schedule starts from now, so enabling it never downloads an old missed slot immediately.
        this.store.settingSet(`podcast.last.${id}`, new Date(this.now()).toISOString());
        this.store.podcasts.cancelAutomatic(id, 'download');
      }
      if (transcriptSettingChanged) {
        this.cancelPolicyTranscripts(id);
      }
      return true;
    });
    if (changedAudio) { this.checkActive(); this.cleanFiles(); }
    return this.status(id);
  }
  removeDownloads(id: string, token: string) {
    this.source(id);
    const result = this.store.atomically(() => {
      const preview = this.preview(id, undefined, true);
      if (preview.token !== token) throw new PodcastError('Downloads changed. Preview their removal again.');
      this.store.podcasts.cancelAutomatic(id);
      for (const file of this.candidates(id, this.settings(id), true)) { this.store.podcasts.cancel(file.itemId); this.store.podcasts.forgetFile(file.itemId); }
      return preview;
    });
    this.checkActive(); this.cleanFiles();
    return result;
  }
  removeDownload(id: string, token?: string) {
    this.store.atomically(() => {
      this.item(id);
      if (token && this.removalPreview(id, 'download').token !== token) throw new PodcastError('This download changed. Preview its removal again.');
      this.cancel(id);
      this.store.podcasts.forgetFile(id);
    });
    this.cleanFiles();
    return this.read(id);
  }
  async removeTranscript(id: string, backup: () => Promise<unknown>, token?: string) {
    this.item(id);
    await backup();
    this.store.atomically(() => {
      if (token && this.removalPreview(id, 'transcript').token !== token) throw new PodcastError('This transcript changed. Preview its removal again.');
      this.cancel(id);
      this.store.podcasts.removeTranscript(id);
      // Prevent a later automatic download from recreating a deliberately removed transcript.
      this.store.settingSet(`podcast.noTranscript.${id}`, true);
    });
    return this.read(id);
  }
  cancel(id: string) {
    this.item(id);
    this.store.podcasts.cancel(id);
    this.store.settingRemove(`podcast.provider.${id}`);
    this.store.settingRemove(`podcast.elevenlabsDispatched.${id}`);
    this.checkActive();
    return this.read(id);
  }
  setTranscriptSpeakers(id: string, input: unknown) {
    this.item(id);
    const { speakers } = transcriptSpeakersPatch.parse(input);
    this.store.atomically(() => {
      const existing = this.store.podcasts.transcript(id);
      if (!existing) throw new PodcastError('This episode has no transcript.');
      const next: Record<string, string> = { ...(existing.speakers ?? {}) };
      for (const [key, raw] of Object.entries(speakers)) {
        const clean = raw.replace(/[\r\n\t\x00]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (clean) next[key] = clean;
        else delete next[key];
      }
      if (Object.keys(next).length > 64) throw new PodcastError('At most 64 speaker names can be saved.');
      const updated = { ...existing };
      if (Object.keys(next).length) updated.speakers = next;
      else delete updated.speakers;
      this.store.podcasts.setTranscript(id, updated, this.store.podcasts.transcriptFile(id));
    });
    return this.read(id);
  }
  private checkActive() { for (const job of this.active.values()) if (!this.store.podcasts.owns(job.token)) job.controller.abort(); }
  queue(id: string, kind: PodcastJobKind, automatic = false, requestToken?: string, provider?: PodcastTranscriptProvider) {
    this.store.atomically(() => {
      const item = this.item(id);
      if (kind === 'transcript') {
        if (provider === 'elevenlabs') {
          if (automatic) throw new PodcastError('ElevenLabs transcription must be requested manually.');
          if (!this.hasElevenLabsKey()) throw new PodcastError('Add your ElevenLabs API key in Settings → API Providers first.', 'not_set_up');
          const state = this.store.podcasts.state(id);
          const downloaded = Boolean(state.file && existsSync(this.path(state.file)));
          if (!downloaded && !podcastAudio(item.podcast)) throw new PodcastError('This episode has no audio to transcribe.');
        } else if (provider === 'local') {
          if (!transcriptionStatus(this.tools).available) throw new PodcastError('Set up local transcription in Settings first.', 'not_set_up');
        } else if (!this.publisherFirst(item) && !transcriptionStatus(this.tools).available) {
          throw new PodcastError('Set up local transcription in Settings first.', 'not_set_up');
        }
      }
      this.enqueue(id, kind, automatic, requestToken, provider);
    });
    return this.read(id);
  }
  /** Reads stored approval token and whether a transcript job was queued as a policy follow-up after an audio download. */
  private readRequestApproval(id: string, kind: PodcastJobKind): { token: string | null; policy: boolean } | null {
    const raw = this.store.settingGet(`podcast.request.${id}.${kind}`);
    if (typeof raw === 'string') return { token: raw, policy: false };
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as { token?: unknown; policy?: unknown };
      return {
        token: typeof record.token === 'string' ? record.token : null,
        policy: record.policy === true,
      };
    }
    return null;
  }

  /** Cancels both automatic transcript jobs and policy-generated transcript follow-ups after manual downloads, preserving explicit transcribe() requests. */
  private cancelPolicyTranscripts(sourceId: string): void {
    this.store.podcasts.cancelAutomatic(sourceId, 'transcript');
    for (const job of this.store.podcasts.jobs(sourceId)) {
      if (job.kind !== 'transcript' || !['queued', 'running'].includes(job.state)) continue;
      if (this.readRequestApproval(job.itemId, 'transcript')?.policy) {
        this.store.podcasts.cancelKind(job.itemId, 'transcript');
      }
    }
  }

  /** Caller holds the library transaction, including a scheduled batch. */
  private enqueue(id: string, kind: PodcastJobKind, automatic: boolean, requestToken?: string, provider?: PodcastTranscriptProvider, policyFollowUp = false) {
    const item = this.item(id);
    if (requestToken) {
      if (this.requestPreview(id, kind).token !== requestToken) throw new PodcastError('This podcast request changed. Ask again for approval.');
    } else if (kind === 'transcript' && !provider && this.settings(item.sourceId).transcripts === 'prefer-local') {
      requestToken = this.requestPreview(id, kind).token;
    }
    if (kind !== 'download' && kind !== 'transcript') throw new PodcastError('Unknown podcast job.');
    if (kind === 'download' && !podcastAudio(item.podcast)) throw new PodcastError('This episode has no usable audio link. Refresh the show first.');
    if (this.store.podcasts.activeJobCount() >= MAX_JOBS) throw new PodcastError('The podcast queue is full. Wait for a job to finish.', 'busy');
    const existing = this.store.podcasts.jobs().find(job => job.itemId === id && job.kind === kind);
    const existingApproval = existing && kind === 'transcript' ? this.readRequestApproval(id, 'transcript') : null;
    const promotingPolicyTranscript = Boolean(
      existing
      && kind === 'transcript'
      && !automatic
      && !policyFollowUp
      && (existing.automatic || existingApproval?.policy),
    );
    // A duplicate request cannot replace the destinations an earlier explicit queued job was approved for,
    // but an explicit transcript request promotes compatible queued/running policy work so switching defaults to manual won't cancel it.
    if (!existing || !['queued', 'running'].includes(existing.state)) {
      if (policyFollowUp) this.store.settingSet(`podcast.request.${id}.${kind}`, { token: requestToken ?? null, policy: true });
      else if (requestToken) this.store.settingSet(`podcast.request.${id}.${kind}`, requestToken);
      else this.store.settingRemove(`podcast.request.${id}.${kind}`);
      if (kind === 'transcript') {
        if (provider) this.store.settingSet(`podcast.provider.${id}`, provider);
        else this.store.settingRemove(`podcast.provider.${id}`);
        this.store.settingRemove(`podcast.elevenlabsDispatched.${id}`);
      }
    } else if (promotingPolicyTranscript && existing.state === 'queued') {
      if (requestToken) this.store.settingSet(`podcast.request.${id}.${kind}`, requestToken);
      else this.store.settingRemove(`podcast.request.${id}.${kind}`);
      if (provider) this.store.settingSet(`podcast.provider.${id}`, provider);
      else this.store.settingRemove(`podcast.provider.${id}`);
      this.store.settingRemove(`podcast.elevenlabsDispatched.${id}`);
      this.store.podcasts.promoteManual(id, kind);
    } else if (existing.state === 'running' && kind === 'transcript' && !automatic && !policyFollowUp) {
      const activeProvider = this.store.settingGet(`podcast.provider.${id}`);
      if (provider && activeProvider !== provider) {
        throw new PodcastError('A transcript is already running for this episode. Wait for it to finish or cancel it first.', 'busy');
      }
      if (promotingPolicyTranscript) {
        if (existingApproval?.token) this.store.settingSet(`podcast.request.${id}.${kind}`, existingApproval.token);
        else this.store.settingRemove(`podcast.request.${id}.${kind}`);
        this.store.podcasts.promoteManual(id, kind);
      }
    }
    this.store.podcasts.enqueue(id, kind, automatic);
    if (!automatic && !policyFollowUp && kind === 'transcript') this.store.settingRemove(`podcast.noTranscript.${id}`);
  }
  /** Runs both lanes until neither has anything left, including jobs one lane queues for the other. */
  start(): Promise<void> {
    if (this.closed) return Promise.resolve();
    for (const lane of LANES) this.kick(lane);
    if (this.scans) { this.kick('silence'); this.kick('chapters'); }
    if (!this.running) this.running = (async () => { while (this.lanes.size) await Promise.allSettled([...this.lanes.values()]); })().finally(() => { this.running = null; });
    return this.running;
  }
  /** Starts a lane's worker unless it's running. One that finds nothing to do stops at once. */
  private kick(lane: PodcastJobKind | 'silence' | 'chapters') {
    if (this.closed || (!this.scans && (lane === 'silence' || lane === 'chapters'))) return;
    if (this.lanes.has(lane)) {
      if (lane === 'silence' || lane === 'chapters') this.scanRequested.add(lane);
      return;
    }
    const work = lane === 'chapters' ? this.scanChapters() : lane === 'silence' ? this.scanSilences() : this.work(lane);
    this.lanes.set(lane, work.finally(() => {
      this.lanes.delete(lane);
      if ((lane === 'silence' || lane === 'chapters') && this.scanRequested.delete(lane)) this.kick(lane);
    }));
  }
  private async scanChapters() {
    const program = ffprobeExecutable(this.tools);
    if (!program) return;
    while (!this.closed) {
      const token = randomUUID(), now = this.now();
      const claimed = this.store.podcasts.claimChapterFile(token, now, now + PROBE_DEADLINE + 5000, program);
      if (!claimed) return;
      const { id, file } = claimed;
      const controller = new AbortController();
      this.probing = { token, controller };
      try {
        const result = await this.chapterProbe(this.path(file), program, controller.signal);
        if (!this.closed) this.store.podcasts.finishChapterFile(token, result);
      } catch {
        // An unreadable container can still be played, so don't decode the same bad file every five seconds. A deadline
        // missed under load, or the wrong program in Settings, gets another try a day later or once the program changes.
        const before = this.store.podcasts.fileChapters(id, file)?.failed;
        const tries = before?.program === program ? before.tries + 1 : 1;
        if (!this.closed) this.store.podcasts.finishChapterFile(token, { chapters: [], duration: null, failed: { program, at: now, tries } });
      } finally { this.probing = null; }
    }
  }
  private async scanSilences() {
    const program = ffmpegExecutable(this.tools);
    if (!program) return;
    while (!this.closed) {
      const now = this.now();
      if (!this.store.podcasts.hasPendingSilences(now)) return;
      const token = randomUUID();
      const file = this.store.atomically(() => this.store.podcasts.claimSilences(token, now, now + SILENCE_DEADLINE + 30_000));
      if (!file) return;
      const controller = new AbortController();
      this.scanning = { token, controller };
      try {
        const spans = await this.silenceDetector(this.path(file), program, controller.signal);
        if (!this.closed) this.store.podcasts.finishSilences(token, spans);
      } catch {
        if (!this.closed) this.store.podcasts.finishSilences(token, null);
      } finally { this.scanning = null; }
    }
  }
  resume(track: (work: Promise<void>) => void, automatic = true, isOffline?: () => boolean) {
    this.automatic = automatic;
    this.isOffline = isOffline;
    this.closed = false;
    if (this.timer) return;
    track(this.start());
    this.timer = setInterval(() => { if (!this.closed) track(this.start()); }, 5000);
    this.timer.unref();
  }
  /** Starts agent chapter generation for an episode that has a timed transcript and no publisher/embedded chapters. */
  startChapterGeneration(id: string, { scheduled = false, force = false } = {}): { detail: ReturnType<PodcastLibrary['read']>; task: Promise<void> } {
    const item = this.item(id);
    if (!this.chapterGenerator) throw new PodcastError('The on-board agent is not available to create chapters.', 'not_set_up');
    const transcript = this.store.podcasts.transcript(id);
    if (!transcript || !transcript.segments.some(segment => segment.start !== null)) {
      throw new PodcastError('A timestamped transcript is needed before chapters can be created.');
    }
    const { detail, length } = this.episode(id);
    if (detail.chapterSource === 'publisher' || detail.chapterSource === 'embedded') {
      throw new PodcastError('This episode already has chapters.');
    }
    if (!force && detail.chapterSource === 'agent') return { detail, task: Promise.resolve() };
    const existing = this.chapterTasks.get(id);
    if (existing) return { detail: this.read(id), task: existing.promise };
    const generator = this.chapterGenerator;
    const controller = new AbortController();
    const show = this.source(item.sourceId);
    const promise = (async () => {
      try {
        const chapters = await generator({
          itemId: id,
          title: item.title,
          sourceName: show.name,
          duration: length,
          segments: transcript.segments,
          speakers: transcript.speakers,
          scheduled,
        }, controller.signal);
        if (this.closed || controller.signal.aborted || !chapters.length) return;
        this.store.atomically(() => {
          if (this.closed) return;
          const nowItem = this.item(id);
          const hasPublisher = this.store.podcasts.chapters(id, nowItem.podcast?.chaptersUrl).length > 0;
          const st = this.store.podcasts.state(id);
          const hasEmbedded = Boolean(st.file && this.store.podcasts.fileChapters(id, st.file)?.chapters.length);
          if (!hasPublisher && !hasEmbedded) this.store.podcasts.setGeneratedChapters(id, chapters);
        });
      } catch { /* Optional agent chapter generation never fails a completed transcript. */ }
      finally {
        if (this.chapterTasks.get(id)?.controller === controller) this.chapterTasks.delete(id);
      }
    })();
    this.chapterTasks.set(id, { controller, promise });
    return { detail: this.read(id), task: promise };
  }
  private maybeGenerateChapters(id: string, scheduled: boolean) {
    if (this.closed || !this.autoChapters() || !this.chapterGenerator) return;
    try {
      const { detail } = this.episode(id);
      if (detail.chapters.length || !detail.transcript?.segments.some(segment => segment.start !== null)) return;
      this.startChapterGeneration(id, { scheduled });
    } catch { /* Never interrupt transcript completion. */ }
  }
  close() {
    this.clipping?.abort();
    for (const task of this.chapterTasks.values()) task.controller.abort();
    if (this.closed) return;
    if (this.probing) { this.store.podcasts.finishChapterFile(this.probing.token, null); this.probing.controller.abort(); }
    if (this.scanning) { this.store.podcasts.releaseSilences(this.scanning.token); this.scanning.controller.abort(); }
    this.modelDownloads.stop();
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const [lane, job] of this.active.entries()) {
      const dispatchKey = `podcast.elevenlabsDispatched.${job.itemId}`;
      if (lane === 'transcript' && (job.provider === 'elevenlabs' || Boolean(this.store.settingGet(dispatchKey)))) {
        // Never re-queue a paid ElevenLabs upload across a restart; fail cleanly so the user can decide whether to retry.
        this.store.podcasts.finish(job.token, 'ElevenLabs transcription was interrupted after starting. Request it again if you still need it.');
        this.store.settingRemove(`podcast.provider.${job.itemId}`);
        this.store.settingRemove(dispatchKey);
      } else {
        this.store.podcasts.release(job.token);
      }
      job.controller.abort();
    }
  }
  async settled() {
    await this.running;
    while (this.lanes.size) await Promise.allSettled([...this.lanes.values()]);
    while (this.chapterTasks.size) await Promise.allSettled([...this.chapterTasks.values()].map(task => task.promise));
  }
  hours() { return [...new Set(this.store.allSources().filter(source => source.connectorId === 'podcast' && source.enabled).flatMap(source => this.settings(source.id).hours))]; }
  anyDue() { return this.store.allSources().some(source => source.connectorId === 'podcast' && source.enabled && this.due(source.id)); }
  /** A show added since the defaults were chosen counts from when it was added, so its first time isn't missed. */
  private due(id: string) {
    const last = this.store.settingGet(`podcast.last.${id}`);
    return isDue(this.settings(id).hours, Date.parse(typeof last === 'string' ? last : this.source(id).createdAt), this.now());
  }
  async scheduled() {
    for (const source of this.store.allSources().filter(source => source.connectorId === 'podcast')) {
      // Cleanup follows explicitly chosen rules even when downloads are paused.
      this.store.atomically(() => { for (const file of this.candidates(source.id, this.settings(source.id), false)) this.store.podcasts.forgetFile(file.itemId); });
      if (!source.enabled) { this.store.podcasts.cancelAutomatic(source.id); continue; }
      this.store.atomically(() => {
        if (!this.due(source.id)) return;
        const settings = this.settings(source.id);
        this.store.settingSet(`podcast.last.${source.id}`, new Date(this.now()).toISOString());
        this.store.settingSet(`podcast.checked.${source.id}`, new Date(this.now()).toISOString());
        const items = this.store.itemList({ sourceId: source.id, limit: settings.latest, offset: 0 }).items;
        for (const item of items) {
          if (this.store.podcasts.activeJobCount() >= MAX_JOBS || this.libraryFull()) break;
          const state = this.store.podcasts.state(item.id);
          if (podcastAudio(item.podcast) && !state.file && !state.blocked && !(settings.removePlayed && state.completed)) this.enqueue(item.id, 'download', true);
        }
      });
    }
    this.checkActive(); this.cleanFiles();
    await this.start();
  }
  /** Called inside the feed transaction. The first collection downloads one episode. Only later releases can join Up Next. */
  queueFromRefresh(sourceId: string, ids: readonly string[], lastRead: string | null): void {
    const source = this.store.sourceGet(sourceId);
    if (source.connectorId !== 'podcast' || !source.enabled) return;
    const settings = this.settings(sourceId);
    const first = lastRead === null;
    const queueNew = !first && settings.queueNewEpisodes;
    if (!settings.newEpisodes && !queueNew) return;

    // An infrequently published show can start with an old or undated episode. After that, allow two days for late feeds.
    const since = first ? null : Date.parse(lastRead) - NEW_EPISODE_MARGIN_MS;
    const items = ids.map(id => this.store.itemGet(id))
      .filter(item => podcastAudio(item.podcast) && (since === null || (item.publishedAt && Date.parse(item.publishedAt) >= since)))
      .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
      .slice(0, first ? 1 : settings.latest);
    const upNext = queueNew ? this.store.podcasts.upNext().map(row => row.id) : [];
    for (const item of items) {
      if (this.store.podcasts.activeJobCount() >= MAX_JOBS || this.libraryFull()) break;
      const state = this.store.podcasts.state(item.id);
      if (state.blocked || (settings.removePlayed && state.completed)) continue;
      const add = queueNew && !state.completed && upNext.length < UP_NEXT_LIMIT && !upNext.includes(item.id);
      if (!state.file && (settings.newEpisodes || add)) this.enqueue(item.id, 'download', true);
      if (add) { this.store.podcasts.ensure(item.id); upNext.push(item.id); }
    }
    if (queueNew) this.store.podcasts.setUpNext(upNext, new Date(this.now()).toISOString());
  }
  cleanFiles() {
    for (const file of this.store.podcasts.garbage()) {
      try { const path = this.path(file); if (existsSync(path)) unlinkSync(path); this.store.podcasts.cleared(file); } catch { /* Retry after an open player releases the file. */ }
    }
    if (!existsSync(this.directory) || this.now() - this.lastFileSweep < 60 * 60_000) return;
    this.lastFileSweep = this.now();
    const referenced = this.store.podcasts.referencedFiles();
    // Interrupted temporary files, including a crash between rename and commit, are not library records.
    // The age window exceeds every job deadline; never touch a current transfer or a referenced audio file.
    for (const file of readdirSync(this.directory)) if (FILE.test(file) && !referenced.has(file)) {
      try { const path = this.path(file); if (statSync(path).mtimeMs < this.now() - 2 * DAY) unlinkSync(path); } catch { /* In use or already removed. */ }
    }
  }
  private async capacity(sourceId: string, requested: number, alreadyAllocated = false) {
    this.folder();
    const bytes = this.store.podcasts.files(sourceId).reduce((sum, file) => sum + file.bytes, 0);
    const limit = this.settings(sourceId).maxMiB * MiB - bytes;
    const disk = await statfs(this.directory);
    const free = disk.bavail * disk.bsize - 1024 * MiB + (alreadyAllocated ? requested : 0);
    const maximum = Math.min(MAX_FILE, limit, free);
    if (maximum <= 0 || (requested > 0 && requested > maximum)) throw new PodcastError('Not enough podcast storage. Remove downloads or raise this show’s limit.');
    return Math.floor(maximum);
  }
  private async work(lane: PodcastJobKind) {
    this.cleanFiles();
    while (!this.closed) {
      const token = randomUUID();
      const job = this.store.podcasts.claim(token, this.now(), this.automatic && !(lane === 'download' && this.isOffline?.()), lane);
      if (!job) return;
      const controller = new AbortController();
      this.active.set(lane, { token, itemId: job.itemId, controller });
      const heartbeat = setInterval(() => {
        try {
          if (this.closed || !this.store.podcasts.heartbeat(token, this.now())) controller.abort();
          else if (!job.localFile) {
            const sourceId = this.item(job.itemId).sourceId;
            const settings = this.settings(sourceId);
            // Read current persisted automatic/policy status so an explicit request promoting a running job is never aborted.
            const stillAutomatic = this.store.podcasts.isAutomatic(token);
            const policyTranscript = job.kind === 'transcript' && (stillAutomatic || Boolean(this.readRequestApproval(job.itemId, 'transcript')?.policy));
            if (stillAutomatic && (!this.source(sourceId).enabled || (!settings.hours.length && !settings.newEpisodes && !settings.queueNewEpisodes))) {
              this.store.podcasts.cancelAutomatic(sourceId);
              controller.abort();
            } else if (policyTranscript && settings.transcripts === 'manual') {
              this.cancelPolicyTranscripts(sourceId);
              controller.abort();
            }
          }
        } catch { controller.abort(); }
      }, 2000);
      heartbeat.unref();
      const temporary = this.path(`${randomUUID()}.partial`);
      const cleanup = { unpublished: null as string | null };
      try {
        const { item, settings, tools, approval, stillAutomatic, policyTranscript } = this.store.atomically(() => {
          const item = this.item(job.itemId);
          const requestRecord = this.readRequestApproval(item.id, job.kind);
          const requestToken = requestRecord?.token ?? null;
          const context = this.requestContext(item.id);
          if (requestToken && this.requestPreview(item.id, job.kind, context).token !== requestToken) throw new PodcastError('This episode changed after approval. Request the job again.');
          const currentAutomatic = this.store.podcasts.isAutomatic(token);
          return {
            item,
            settings: context.settings,
            tools: context.tools,
            approval: requestToken ? JSON.stringify(context) : null,
            stillAutomatic: currentAutomatic,
            policyTranscript: job.kind === 'transcript' && (currentAutomatic || Boolean(requestRecord?.policy)),
          };
        });
        if (stillAutomatic && !job.localFile && (!this.source(item.sourceId).enabled || (!settings.hours.length && !settings.newEpisodes && !settings.queueNewEpisodes))) throw new PodcastError('Automatic downloads are paused.');
        if (policyTranscript && !job.localFile && settings.transcripts === 'manual') throw new PodcastError('Automatic transcription is paused.');
        if (job.kind === 'download') {
          await this.runDownloadJob(job, item, approval, token, temporary, controller.signal, cleanup);
        } else {
          await this.runTranscriptJob(job, item, settings, tools, token, temporary, controller.signal, policyTranscript);
        }
        if (!this.closed) this.store.podcasts.finish(token, null);
      } catch (error) {
        if (!this.closed) {
          if (job.kind === 'transcript') {
            this.store.settingRemove(`podcast.provider.${job.itemId}`);
            this.store.settingRemove(`podcast.elevenlabsDispatched.${job.itemId}`);
          }
          this.store.podcasts.finish(token, error instanceof Error && /^(No audio|Not enough|Set up|Add your ElevenLabs|ElevenLabs |Automatic downloads|Automatic transcription|Local transcription|This episode|Podcast audio for the whole library)/.test(error.message) ? error.message : 'Podcast processing failed or was interrupted. You can retry this episode.');
        }
      } finally {
        clearInterval(heartbeat); this.active.delete(lane);
        if (cleanup.unpublished) await rm(cleanup.unpublished, { force: true });
        await rm(temporary, { force: true });
        // A finished download can leave a transcript for the other lane, which may have stopped for want of one.
        if (lane === 'download') { this.kick('silence'); this.kick('chapters'); }
        for (const other of LANES) if (other !== lane) this.kick(other);
      }
    }
  }
  private async runDownloadJob(
    job: { automatic: boolean; localFile: string | null },
    item: Item,
    approval: string | null,
    token: string,
    temporary: string,
    signal: AbortSignal,
    cleanup: { unpublished: string | null },
  ) {
    const current = this.store.podcasts.state(item.id);
    if (!current.file || !existsSync(this.path(current.file))) {
      const address = podcastAudio(item.podcast);
      if (!address || !item.podcast) throw new PodcastError('No audio link is available. Refresh the show first.');
      if (job.automatic && this.libraryFull(item.podcast.bytes ?? 0)) throw new PodcastError(LIBRARY_FULL);
      const maxBytes = await this.capacity(item.sourceId, item.podcast.bytes ?? 0);
      this.setProgress('download', token, { stage: 'downloading', progress: null });
      const fetched = await this.fetcher(address, temporary, {
        signal, maxBytes, audio: true,
        onProgress: (loaded, total) => this.setProgress('download', token, { stage: 'downloading', progress: total ? Math.min(99, Math.floor((loaded / total) * 100)) : null }),
      });
      if (!this.closed && this.store.podcasts.owns(token)) {
        const file = `${randomUUID()}.media`;
        cleanup.unpublished = this.path(file);
        await rename(temporary, this.path(file));
        await chmod(this.path(file), 0o600);
        await this.capacity(item.sourceId, fetched.bytes, true);
        this.store.atomically(() => {
          if (!this.closed && this.store.podcasts.owns(token)) {
            this.store.podcasts.file(item.id, file, fetched.bytes, fetched.mime, new Date(this.now()).toISOString());
            if (this.effectivePlayback(item.sourceId).shortenSilences) this.store.podcasts.queueSilences(item.sourceId, item.id);
            cleanup.unpublished = null;
          }
        });
      }
    }
    if (this.closed || !this.store.podcasts.owns(token)) return;
    if (approval && JSON.stringify(this.requestContext(item.id)) !== approval) throw new PodcastError('This episode changed after approval. Request the follow-up again.');
    await this.chapters(item.id, item.podcast?.chaptersUrl, token, signal);
    const context = this.requestContext(item.id);
    const followUp = context.settings.transcripts;
    const needsTranscript = followUp === 'local-only'
      ? this.store.podcasts.transcriptFile(item.id) !== this.store.podcasts.state(item.id).file
      : !this.store.podcasts.transcript(item.id) && (followUp === 'local' || Boolean(item.podcast?.transcripts.length));
    if (followUp !== 'manual' && needsTranscript && !this.store.settingGet(`podcast.noTranscript.${item.id}`)) this.store.atomically(() => {
      if (approval && JSON.stringify(this.requestContext(item.id)) !== approval) throw new PodcastError('This episode changed after approval. Request the follow-up again.');
      const previewToken = this.requestPreview(item.id, 'transcript', context).token;
      this.enqueue(item.id, 'transcript', job.automatic, previewToken, undefined, true);
    });
  }
  private async resolveTranscriptAudio(
    item: Item,
    token: string,
    temporary: string,
    signal: AbortSignal,
    options: { requireLocalFile?: string | null; forbidDownload?: boolean; announceDownloading?: boolean } = {},
  ): Promise<{ audio: string; mime: string | null; recordedFile: string }> {
    const current = this.store.podcasts.state(item.id);
    const existing = current.file && existsSync(this.path(current.file)) ? this.path(current.file) : null;
    if (options.requireLocalFile && (!existing || current.file !== options.requireLocalFile || this.store.podcasts.transcript(item.id) || this.store.settingGet(`podcast.noTranscript.${item.id}`))) {
      throw new PodcastError('This episode changed after you queued its local audio.');
    }
    if (existing) return { audio: existing, mime: current.mime, recordedFile: current.file! };
    if (options.forbidDownload) throw new PodcastError('This episode’s local download is missing.');
    const address = podcastAudio(item.podcast);
    if (!address || !item.podcast) throw new PodcastError('This episode has no audio to transcribe.');
    if (options.announceDownloading) this.setProgress('transcript', token, { stage: 'downloading', progress: null });
    const fetched = await this.fetcher(address, temporary, {
      signal, maxBytes: await this.capacity(item.sourceId, item.podcast.bytes ?? 0), audio: true,
      onProgress: (loaded, total) => this.setProgress('transcript', token, { stage: 'downloading', progress: total ? Math.min(99, Math.floor((loaded / total) * 100)) : null }),
    });
    return { audio: temporary, mime: fetched.mime, recordedFile: basename(temporary) };
  }
  private async runTranscriptJob(
    job: { automatic: boolean; localFile: string | null },
    item: Item,
    settings: ReturnType<PodcastLibrary['requestContext']>['settings'],
    tools: ReturnType<typeof podcastTools>,
    token: string,
    temporary: string,
    signal: AbortSignal,
    policyTranscript = job.automatic,
  ) {
    const preferred = [...(item.podcast?.transcripts ?? [])].sort((a, b) => Number(!['text/vtt', 'application/x-subrip', 'application/json'].includes(a.type)) - Number(!['text/vtt', 'application/x-subrip', 'application/json'].includes(b.type)))[0];
    const requestedProvider = !job.localFile && !job.automatic ? this.store.settingGet(`podcast.provider.${item.id}`) : undefined;
    let segments;
    let speakers: Record<string, string> | undefined;
    let recordedFile: string | null = null;
    let origin: PodcastTranscriptOrigin = 'publisher';
    if (requestedProvider === 'elevenlabs') {
      origin = 'elevenlabs';
      const dispatchKey = `podcast.elevenlabsDispatched.${item.id}`;
      if (this.store.settingGet(dispatchKey)) {
        this.store.settingRemove(dispatchKey);
        this.store.settingRemove(`podcast.provider.${item.id}`);
        throw new PodcastError('ElevenLabs transcription was interrupted after starting. Request it again if you still need it to avoid duplicate charges.');
      }
      this.setProgress('transcript', token, { provider: 'elevenlabs', stage: 'downloading', progress: null });
      let apiKey: string | undefined;
      try { apiKey = this.elevenLabsKey(); }
      catch { throw new PodcastError("ElevenLabs can't be used while its saved key is locked or can't be read. Request this transcript again once saved keys open.", 'not_set_up'); }
      if (!apiKey) throw new PodcastError('Add your ElevenLabs API key in Settings → API Providers first.', 'not_set_up');
      const resolved = await this.resolveTranscriptAudio(item, token, temporary, signal);
      recordedFile = resolved.recordedFile;
      const show = this.source(item.sourceId);
      const credits = this.store.podcasts.discovery(item.sourceId);
      const keyterms = elevenLabsKeyterms({ showName: show.name, hosts: credits.hosts, episodeTitle: item.title });
      this.store.settingSet(dispatchKey, { file: recordedFile, at: new Date(this.now()).toISOString() });
      this.setProgress('transcript', token, { stage: 'uploading', progress: 0 });
      const response = await this.elevenLabsTranscriber({
        apiKey,
        filePath: resolved.audio,
        mime: resolved.mime,
        keyterms,
        signal,
        onUploadProgress: (loaded, total) => {
          if (total > 0 && loaded >= total) this.setProgress('transcript', token, { stage: 'transcribing', progress: null });
          else this.setProgress('transcript', token, { stage: 'uploading', progress: total > 0 ? Math.min(99, Math.floor((loaded / total) * 100)) : null });
        },
      });
      this.setProgress('transcript', token, { stage: 'transcribing', progress: null });
      const parsed = parseElevenLabsTranscript(response);
      segments = parsed.segments;
      speakers = parsed.speakers;
    } else if (!job.localFile && requestedProvider !== 'local' && this.publisherFirst(item, settings.transcripts) && preferred) {
      if (policyTranscript && settings.transcripts === 'manual') throw new PodcastError('Automatic transcription is paused.');
      this.setProgress('transcript', token, { provider: 'publisher', stage: 'fetching', progress: null });
      this.folder();
      const fetched = await this.fetcher(preferred.url, temporary, { signal, maxBytes: 2 * MiB, audio: false });
      segments = parseTranscript(readFileSync(temporary, 'utf8'), fetched.mime);
    } else {
      origin = 'local';
      this.setProgress('transcript', token, { provider: 'local', stage: 'converting', progress: null });
      if (!transcriptionStatus(tools).available) throw new PodcastError('Set up local transcription in Settings first.', 'not_set_up');
      if (policyTranscript && !job.localFile && settings.transcripts !== 'local' && settings.transcripts !== 'local-only') throw new PodcastError('Local transcription is not enabled for this show.');
      const resolved = await this.resolveTranscriptAudio(item, token, temporary, signal, {
        requireLocalFile: job.localFile,
        forbidDownload: job.automatic && settings.transcripts === 'local-only',
        announceDownloading: true,
      });
      recordedFile = resolved.recordedFile;
      const deadline = Math.min(TRANSCRIBE_MOST_MS, Math.max(TRANSCRIBE_LEAST_MS, (item.podcast?.duration ?? 0) * 1000));
      segments = await this.transcriber(
        resolved.audio,
        this.path(randomUUID() + '.partial').slice(0, -8),
        tools,
        AbortSignal.any([signal, AbortSignal.timeout(deadline)]),
        ({ stage, progress }) => this.setProgress('transcript', token, { stage, progress }),
      );
    }
    this.store.atomically(() => {
      if (this.closed || !this.store.podcasts.owns(token)) return;
      if (recordedFile?.endsWith('.media') && recordedFile !== this.store.podcasts.state(item.id).file) throw new PodcastError('This episode’s audio changed during transcription. Try again with the current download.');
      this.store.podcasts.setTranscript(item.id, { origin, createdAt: new Date(this.now()).toISOString(), segments, ...(speakers ? { speakers } : {}) }, recordedFile);
      this.store.settingRemove(`podcast.provider.${item.id}`);
      this.store.settingRemove(`podcast.elevenlabsDispatched.${item.id}`);
    });
    this.maybeGenerateChapters(item.id, this.store.podcasts.isAutomatic(token));
  }
  private async chapters(id: string, url: string | undefined, token: string, signal: AbortSignal) {
    if (!url) return;
    const temporary = this.path(`${randomUUID()}.partial`);
    try {
      await this.fetcher(url, temporary, { signal, maxBytes: MiB, audio: false });
      const body = JSON.parse(readFileSync(temporary, 'utf8'));
      const chapters = publisherChapters(body.chapters);
      this.store.atomically(() => {
        if (!this.closed && !signal.aborted && this.store.podcasts.owns(token)) this.store.podcasts.setChapters(id, chapters, url);
      });
    } catch { /* Optional chapters never fail a complete audio download. */ }
    finally { await rm(temporary, { force: true }); }
  }
  /** A bounded local stream; reading it never fetches a publisher. */
  /**
   * Where to play an episode. A downloaded one gets a link to the library that works for `AUDIO_LINK_HOURS` without any
   * header, for whoever holds it, so a system player can open it and a phone can keep its own copy. One that isn't
   * downloaded is played from the publisher's own address, which the publisher then sees.
   */
  play(id: string, holder: string | null): PodcastPlay {
    const item = this.item(id);
    const state = this.store.podcasts.state(id);
    if (state.file && existsSync(this.path(state.file))) {
      const now = this.now();
      for (const [key, link] of this.links) if (link.expires <= now) this.links.delete(key);
      // The oldest goes first, so a device that asks for many can't make the list grow.
      while (this.links.size >= MOST_AUDIO_LINKS) this.links.delete(this.links.keys().next().value!);
      const token = randomBytes(32).toString('base64url');
      const expires = now + AUDIO_LINK_HOURS * 3_600_000;
      this.links.set(hashed(token), { itemId: id, holder, expires });
      return { from: 'library', token, expiresAt: new Date(expires).toISOString(), mime: state.mime ?? 'audio/mpeg', bytes: state.bytes };
    }
    const address = podcastAudio(item.podcast);
    if (address) return { from: 'publisher', url: address, mime: item.podcast?.mime ?? null, bytes: item.podcast?.bytes ?? null };
    throw new AudioMissing('This episode has no audio to play.');
  }

  /** The episode and holder of a link that still works, or null. */
  linked(token: string): { itemId: string; holder: string | null } | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const link = this.links.get(hashed(token));
    if (!link) return null;
    if (link.expires <= this.now()) { this.links.delete(hashed(token)); return null; }
    return { itemId: link.itemId, holder: link.holder };
  }

  /** Ends every link a holder was given, such as a device that was removed. */
  unlink(holder: string): void {
    for (const [key, link] of this.links) if (link.holder === holder) this.links.delete(key);
  }

  async exportClip(id: string, input: unknown, signal: AbortSignal) {
    const { start, end, revision } = clipInput.parse(input);
    this.item(id);
    const state = this.store.podcasts.state(id);
    if (!state.file || hashed(state.file) !== revision || !existsSync(this.path(state.file))) throw new AudioMissing('This download has changed. Open the episode again.');
    const duration = this.store.podcasts.fileChapters(id, state.file)?.duration || state.duration;
    if (duration && end > duration + 0.05) throw new PodcastError('Choose a range within this recording.');
    const program = ffmpegExecutable(this.tools);
    if (!program) throw new PodcastError('Set up FFmpeg in Settings → Podcasts to export audio clips.', 'not_set_up');
    if (this.clipping) throw new PodcastClipBusy('Another clip is being exported.');
    const controller = new AbortController();
    this.clipping = controller;
    try {
      const clip = await this.clipCutter(this.path(state.file), state.mime ?? 'audio/mpeg', start, end, program, AbortSignal.any([signal, controller.signal]));
      if (this.closed || this.store.podcasts.state(id).file !== state.file) throw new AudioMissing('This download has changed. Open the episode again.');
      return clip;
    } catch (error) {
      if (error instanceof AudioMissing) throw error;
      throw new PodcastError('The clip could not be exported. Check its times or choose a shorter range.');
    } finally { this.clipping = null; }
  }

  audio(id: string, range?: string, revision?: string) {
    this.item(id);
    const state = this.store.podcasts.state(id);
    if (!state.file) throw new AudioMissing('Download this episode before playing it.');
    if (revision !== undefined && hashed(state.file) !== revision) throw new AudioMissing('This download has changed. Open the episode again.');
    return openAudioRange(this.path(state.file), state.mime ?? 'audio/mpeg', range, 'Download this episode before playing it.');
  }
}
