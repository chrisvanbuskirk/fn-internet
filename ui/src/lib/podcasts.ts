import type { AdBreak, PodcastChapter, ReviewedMarkers } from '../../../src/core/types.ts';

export function chapterCredit(source?: 'embedded' | 'publisher' | 'agent' | null, pending?: boolean, generating?: boolean) {
  if (source === 'embedded') return 'Chapters from the downloaded audio.';
  if (source === 'publisher') return 'Chapters from the publisher’s feed.';
  if (source === 'agent') return 'Chapters created by the agent from the transcript.';
  if (generating) return 'Creating chapters with the agent…';
  if (pending) return 'Reading chapters from this download…';
}

export interface PodcastDetails { audioUrl?: string; mime?: string; bytes?: number; duration?: number; notes?: string; transcripts: { url: string; type: string; language?: string }[]; chaptersUrl?: string }
export interface PodcastSettings { hours: number[]; latest: number; keepDays: number | null; maxMiB: number; removePlayed: boolean; transcripts: 'manual' | 'publisher' | 'local' | 'local-only' | 'prefer-local'; newEpisodes: boolean; queueNewEpisodes: boolean; notify: boolean }
export type PodcastTranscriptOrigin = 'publisher' | 'local' | 'elevenlabs';
export type PodcastJobStage = 'downloading' | 'fetching' | 'converting' | 'uploading' | 'transcribing';
export interface PodcastTranscriptSegment { start: number | null; end: number | null; text: string; speaker?: string }
export interface PodcastTranscript { origin: PodcastTranscriptOrigin; audioMatch?: 'current' | 'different' | 'unknown'; createdAt: string; speakers?: Record<string, string>; segments: PodcastTranscriptSegment[] }
export interface PodcastJob {
  title: string; itemId: string; kind: 'download' | 'transcript'; state: string; error: string | null; automatic: boolean; localDownloadOnly?: boolean;
  stage?: PodcastJobStage; progress?: number | null; provider?: PodcastTranscriptOrigin; paused?: boolean;
}
export interface TranscriptionStatus { available: boolean; ffmpeg: boolean; whisper: boolean; model: boolean; elevenlabs?: boolean }
export interface PodcastStatus {
  sourceId: string; settings: PodcastSettings; paused: boolean; nextAt: string | null; lastRunAt: string | null;
  storage: { downloads: number; bytes: number; pinned: number; transcripts: number; readyToTranscribe?: number }; jobs: PodcastJob[]; transcription: TranscriptionStatus; maxFileMiB: number;
  /** True while the show has no download or transcript choices of its own, so they're the Podcasts defaults. */
  followsDefaults: boolean;
}
/** What every show follows until it has a choice of its own here. */
export type PodcastDefaults = Pick<PodcastSettings, 'hours' | 'latest' | 'newEpisodes' | 'transcripts'>;
/** The Podcasts defaults, and one storage ceiling for all podcast audio, in MiB. */
export interface PodcastLibrary { defaults: PodcastDefaults; limitMiB: number; autoChapters?: boolean; bytes: number; full: boolean; shows: number; following: number; transcription: TranscriptionStatus }
export interface PodcastEpisode {
  playback: import('../../../src/core/podcast-playback.ts').EpisodePlayback;
  itemId: string; position: number; duration: number; completed: boolean; pinned: boolean; bytes: number; downloadedAt: string | null;
  available: boolean; downloaded: boolean; transcriptSource?: 'publisher' | 'local'; details: PodcastDetails | null; transcript: PodcastTranscript | null;
  chapters: PodcastChapter[]; audioRevision?: string | null; chapterSource?: 'embedded' | 'publisher' | 'agent' | null; chapterScanPending?: boolean; chapterGenerating?: boolean; canGenerateChapters?: boolean; adBreaks?: AdBreak[]; reviewedMarkers?: ReviewedMarkers[]; jobs: PodcastJob[]; transcription: TranscriptionStatus;
}
export interface DownloadPreview { removes: number; bytes: number; token: string; defaults?: PodcastDefaults }
export function audioTime(seconds: number): string { return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`; }

export function usesPublisher(episode: PodcastEpisode) {
  return episode.transcriptSource ? episode.transcriptSource === 'publisher' : Boolean(episode.details?.transcripts.length);
}
export function transcriptOriginLabel(origin: PodcastTranscriptOrigin): string {
  if (origin === 'publisher') return 'Provided by the publisher.';
  if (origin === 'elevenlabs') return 'Transcribed with ElevenLabs.';
  return 'Transcribed on this computer.';
}
export function transcriptTiming(transcript: PodcastTranscript): string | undefined {
  if (transcript.origin === 'publisher') return;
  if (transcript.audioMatch === 'current') return 'Times match this download.';
  if (transcript.audioMatch === 'different') return 'Times come from a different download. Ads and passages may start at different times.';
  return 'This older transcript does not identify its audio download.';
}
export function speakerLabel(id: string, speakers?: Record<string, string>): string {
  const custom = speakers?.[id]?.trim();
  if (custom) return custom;
  const match = /^speaker_(\d+)$/i.exec(id);
  if (match) return `Speaker ${Number(match[1]) + 1}`;
  return id;
}
export function transcriptSpeakerIds(transcript: PodcastTranscript | null | undefined): string[] {
  if (!transcript) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const segment of transcript.segments) {
    if (segment.speaker && !seen.has(segment.speaker)) {
      seen.add(segment.speaker);
      ids.push(segment.speaker);
    }
  }
  return ids;
}
export function elevenLabsEstimate(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '~$0.22/hr';
  const dollars = Math.max(0.01, (seconds / 3600) * 0.22);
  return `~$${dollars.toFixed(2)}`;
}
export function samePodcastSetting(a: unknown, b: unknown): boolean {
  if ((typeof a === 'number' && Number.isNaN(a)) || (typeof b === 'number' && Number.isNaN(b))) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** True when at least one key in `next` changes the normalized effective setting compared to `shown`. */
export function hasEffectivePodcastEdit(shown: PodcastSettings | null, next: Partial<PodcastSettings>): boolean {
  if (!shown) return true;
  return !Object.entries(next).every(([key, value]) => samePodcastSetting(value, shown[key as keyof PodcastSettings]));
}

export function jobStatusLabel(job: PodcastJob): string {
  if (job.paused) {
    return job.kind === 'download' ? 'Automatic download paused (scheduled work is off)' : 'Automatic transcript paused (scheduled work is off)';
  }
  if (job.state === 'queued') {
    if (job.kind === 'download') return 'Download queued…';
    if (job.provider === 'elevenlabs') return 'Queued for ElevenLabs…';
    return 'Transcript queued…';
  }
  switch (job.stage) {
    case 'downloading': return 'Downloading audio…';
    case 'fetching': return 'Fetching publisher transcript…';
    case 'converting': return 'Converting audio…';
    case 'uploading': return 'Uploading to ElevenLabs…';
    case 'transcribing': return job.provider === 'elevenlabs' ? 'Transcribing with ElevenLabs…' : 'Transcribing on this computer…';
    default: return job.kind === 'transcript' ? 'Preparing transcript…' : 'Downloading audio…';
  }
}
