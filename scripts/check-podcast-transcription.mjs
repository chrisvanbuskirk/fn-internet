// By hand on a Mac. Uses only generated speech, a local model and the app's actual transcription pipeline.
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { podcastTools, transcribePodcast, transcriptionTools } from '../dist/core/podcast-transcripts.js';

const { values } = parseArgs({ options: { minutes: { type: 'string', default: '1' }, model: { type: 'string' } } });
const minutes = Number(values.minutes);
if (process.platform !== 'darwin' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
  throw new Error('Run on a Mac with --minutes 1 through 60 and an installed Whisper model.');
}
const tools = podcastTools();
if (values.model) tools.model = values.model;
const available = transcriptionTools(tools);
if (!available.available) throw new Error('Provide FFmpeg, whisper-cli and --model /absolute/path/to/model.bin.');
const directory = await mkdtemp(join(tmpdir(), 'fn-podcast-benchmark-'));
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
try {
  const text = join(directory, 'speech.txt');
  const voice = join(directory, 'voice.aiff');
  const input = join(directory, 'episode.wav');
  const places = ['garden', 'market', 'greenhouse', 'orchard', 'museum', 'village', 'station', 'library'];
  const subjects = ['weather records', 'stone bridges', 'apple trees', 'pottery', 'water pumps', 'bicycle routes', 'leaf shapes', 'steam engines'];
  const lines = places.flatMap((place, i) => subjects.map((subject, j) =>
    `At the ${place}, we recorded a story about ${subject}. Interview number ${i * subjects.length + j + 1} lasted ${12 + i + j} minutes. The next morning we returned to compare our notes and listen to the recording.`));
  await writeFile(text, lines.join('\n'));
  execFileSync('/usr/bin/say', ['-f', text, '-o', voice]);
  execFileSync(available.ffmpeg, ['-nostdin', '-v', 'error', '-stream_loop', '-1', '-i', voice, '-t', String(minutes * 60), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', input]);
  const started = performance.now();
  const segments = await transcribePodcast(input, join(directory, 'result'), tools, controller.signal);
  const seconds = (performance.now() - started) / 1000;
  const end = Math.max(...segments.map(segment => segment.end ?? 0));
  const words = segments.map(segment => segment.text).join(' ').split(/\s+/).length;
  if (end < minutes * 60 - 10 || words < minutes * 30 || !segments.some(segment => /garden|market|notes|record/i.test(segment.text))) {
    throw new Error(`Recognition did not cover the test speech (${words} words, last cue ${end}s).`);
  }
  console.log(JSON.stringify({ processor: cpus()[0]?.model, model: basename(tools.model), audioMinutes: minutes,
    elapsedSeconds: Number(seconds.toFixed(2)), timesRealtime: Number((minutes * 60 / seconds).toFixed(2)),
    passages: segments.length, words, lastCueSeconds: end }, null, 2));
} finally {
  await rm(directory, { recursive: true, force: true });
}
