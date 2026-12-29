import { z } from 'zod';
import { parseFeedUrl } from '../connectors/http.js';

const publicUrl = z.string().max(4096).refine(value => { try { return parseFeedUrl(value).href === value; } catch { return false; } }, 'Use a public HTTPS address.');
export const podcastDetails = z.strictObject({
  audioUrl: publicUrl.optional(), mime: z.string().max(100).optional(), bytes: z.number().int().min(0).max(10_000_000_000).optional(),
  duration: z.number().min(0).max(604800).optional(), notes: z.string().max(16000).optional(),
  transcripts: z.array(z.strictObject({ url: publicUrl, type: z.enum(['text/plain', 'text/html', 'text/vtt', 'application/x-subrip', 'application/json']), language: z.string().max(40).optional() })).max(5),
  chaptersUrl: publicUrl.optional(),
});
export type PodcastDetails = z.infer<typeof podcastDetails>;
export const PODCAST_DEFAULTS = 'podcast.defaults';
const transcriptChoice = z.enum(['manual', 'publisher', 'local', 'local-only', 'prefer-local']);
export const podcastSettings = z.strictObject({
  hours: z.array(z.number().int().min(0).max(23)).max(24).transform(hours => [...new Set(hours)].sort((a, b) => a - b)).default([]),
  latest: z.number().int().min(1).max(20).default(3),
  keepDays: z.number().int().min(1).max(36500).nullable().default(null),
  maxMiB: z.number().int().min(100).max(102400).default(10240),
  removePlayed: z.boolean().default(false),
  transcripts: transcriptChoice.default('manual'),
  /** Download the newest playable episode on the first refresh, then newly published episodes as later refreshes find them. */
  newEpisodes: z.boolean().default(false),
  queueNewEpisodes: z.boolean().default(false),
  notify: z.boolean().default(false),
});
/** Partial settings changes keep unspecified choices; transport defaults must never reset a show. */
export const podcastSettingsPatch = z.strictObject({
  hours: z.array(z.number().int().min(0).max(23)).max(24).optional(),
  latest: z.number().int().min(1).max(20).optional(),
  keepDays: z.number().int().min(1).max(36500).nullable().optional(),
  maxMiB: z.number().int().min(100).max(102400).optional(),
  removePlayed: z.boolean().optional(),
  transcripts: transcriptChoice.optional(),
  newEpisodes: z.boolean().optional(),
  queueNewEpisodes: z.boolean().optional(),
  notify: z.boolean().optional(),
});
export const podcastSettingsChange = podcastSettingsPatch.refine(value => Object.keys(value).length > 0, 'Provide a setting to change.');
export type PodcastSettings = z.infer<typeof podcastSettings>;

/** The download and transcript choices a show follows until someone sets it up on its own page. Nothing that removes. */
export const PODCAST_DEFAULT_KEYS = ['hours', 'latest', 'newEpisodes', 'transcripts'] as const satisfies readonly (keyof PodcastSettings)[];
export type PodcastDefaults = Pick<PodcastSettings, typeof PODCAST_DEFAULT_KEYS[number]>;
/** The least, most, and standard storage for all podcast audio in a library, in MiB. 20 GiB, as the owner chose. */
export const PODCAST_LIBRARY_MIB = { least: 1024, most: 1_048_576, standard: 20_480 } as const;
export const PODCAST_AUTO_CHAPTERS = 'podcast.autoChapters';
/** A change to the Podcasts defaults, the library's storage ceiling, or auto-chapters. Unspecified choices stay as they are. */
const podcastLibraryDefaultsChange = z.strictObject({
  hours: z.array(z.number().int().min(0).max(23)).max(24).optional(),
  latest: z.number().int().min(1).max(20).optional(),
  newEpisodes: z.boolean().optional(),
  transcripts: transcriptChoice.optional(),
}).refine(value => Object.keys(value).length > 0, 'Provide a default to change.');
export const podcastLibraryChange = z.strictObject({
  defaults: podcastLibraryDefaultsChange.optional(),
  limitMiB: z.number().int().min(PODCAST_LIBRARY_MIB.least).max(PODCAST_LIBRARY_MIB.most).optional(),
  autoChapters: z.boolean().optional(),
}).refine(value => value.defaults !== undefined || value.limitMiB !== undefined || value.autoChapters !== undefined, 'Provide defaults, limitMiB, or autoChapters.');
/** Agent-facing change to Podcasts defaults or storage ceiling. Excludes autoChapters, which triggers recurring per-episode model requests. */
export const podcastLibraryToolChange = z.strictObject({
  defaults: podcastLibraryDefaultsChange.optional(),
  limitMiB: z.number().int().min(PODCAST_LIBRARY_MIB.least).max(PODCAST_LIBRARY_MIB.most).optional(),
}).refine(value => value.defaults !== undefined || value.limitMiB !== undefined, 'Provide defaults or limitMiB.');
export const playbackPatch = z.strictObject({
  speed: z.number().min(0.5).max(3).optional(),
  introSeconds: z.number().int().min(0).max(3600).optional(), outroSeconds: z.number().int().min(0).max(3600).optional(),
  shortenSilences: z.boolean().optional(), voiceBoost: z.boolean().optional(), skipSponsors: z.boolean().nullable().optional(),
});
export const playbackChange = z.strictObject({
  settings: playbackPatch.refine(value => Object.keys(value).length > 0, 'Choose a playback setting.').nullable(),
  token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export const UP_NEXT_LIMIT = 500;
export const queueChange = z.strictObject({
  id: z.string().min(1).max(200), action: z.enum(['add', 'move', 'remove']),
  position: z.number().int().min(1).max(UP_NEXT_LIMIT).optional(),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).refine(value => (value.action === 'move') === (value.position !== undefined), 'Give a position only when moving an episode.');
export type QueueChange = z.infer<typeof queueChange>;
export const upNextPlanInput = z.strictObject({
  mode: z.enum(['append', 'replace']),
  episodeIds: z.array(z.string().min(1).max(200)).min(1).max(20).refine(ids => new Set(ids).size === ids.length, 'Episode IDs must be unique.'),
});
export type UpNextPlan = z.infer<typeof upNextPlanInput>;
export type { UpNext } from './types.js';
export type PodcastTranscriptProvider = 'local' | 'elevenlabs';
export type PodcastTranscriptOrigin = 'publisher' | 'local' | 'elevenlabs';
export type PodcastJobStage = 'downloading' | 'fetching' | 'converting' | 'uploading' | 'transcribing';
export const transcribeRequest = z.strictObject({
  provider: z.enum(['local', 'elevenlabs']).optional(),
});
export const transcriptSpeakersPatch = z.strictObject({
  speakers: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), z.string().max(80)).refine(value => Object.keys(value).length <= 64, 'At most 64 speaker names can be saved.'),
});
export interface TranscriptSegment { start: number | null; end: number | null; text: string; speaker?: string }
export interface PodcastTranscript { origin: PodcastTranscriptOrigin; createdAt: string; segments: TranscriptSegment[]; speakers?: Record<string, string> }
export interface PodcastEpisodeState {
  itemId: string; position: number; duration: number; completed: boolean; pinned: boolean;
  file: string | null; bytes: number; mime: string | null; downloadedAt: string | null; blocked: boolean;
}
export type PodcastJobKind = 'download' | 'transcript';
export interface PodcastJob {
  title: string; itemId: string; kind: PodcastJobKind;
  state: 'queued' | 'running' | 'complete' | 'error' | 'cancelled';
  error: string | null; token: string | null; leaseUntil: number; automatic: boolean; localDownloadOnly?: boolean;
  stage?: PodcastJobStage; progress?: number | null; provider?: PodcastTranscriptOrigin;
}
