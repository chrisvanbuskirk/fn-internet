import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { elevenLabsKeyterms, parseElevenLabsTranscript, parseWhisperProgress, transcribePodcast, transcriptionStatus, whisperThreads } from '../dist/core/podcast-transcripts.js';

// Stand-ins verify the real subprocess contract without downloading a model or making a model request.
test('local transcription uses exact bounded commands, reports live progress, and cleans its temporary files', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-podcast-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, 'tool with spaces.mjs');
  writeFileSync(program, `#!${process.execPath}
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const args=process.argv.slice(2);
assert.equal(process.env.PODCAST_TEST_SECRET, undefined);
if(args[0]==='-nostdin') {
 assert.equal(args[args.indexOf('-protocol_whitelist')+1], 'file');
 assert.equal(args[args.indexOf('-ar')+1], '16000');
 assert.equal(args[args.indexOf('-fs')+1], '700000000');
 assert.ok(args.includes('-vn'));
 writeFileSync(args.at(-1), 'synthetic wav');
} else {
 assert.ok(args.includes('-oj'));
 assert.ok(args.includes('-pp'));
 assert.equal(args[args.indexOf('-l')+1], 'auto');
 assert.equal(args[args.indexOf('-bs')+1], '1');
 assert.equal(args[args.indexOf('-bo')+1], '1');
 assert.equal(args[args.indexOf('-mc')+1], '64');
 const threads = Number(args[args.indexOf('-t')+1]);
 assert.ok(Number.isInteger(threads) && threads >= 1 && threads <= 8);
 process.stderr.write('whisper_print_progress_callback: progress =  15%\\nwhisper_print_progress_callback: progress =  60%\\nwhisper_print_progress_callback: progress = 100%\\n');
 writeFileSync(args[args.indexOf('-of')+1]+'.json',JSON.stringify({transcription:[{offsets:{from:1200,to:3400},text:' Synthetic spoken words.'}]}));
}
`, { mode: 0o700 });
  const model = join(dir, 'synthetic-model.bin'); writeFileSync(model, 'test');
  const input = join(dir, 'input.media'); writeFileSync(input, 'test');
  const tools = { ffmpeg: program, whisper: program, model };
  assert.equal(transcriptionStatus(tools).available, true);
  process.env.PODCAST_TEST_SECRET = 'synthetic-sentinel';
  const updates = [];
  try {
    const result = await transcribePodcast(input, join(dir, 'temporary'), tools, new AbortController().signal, update => updates.push(update));
    assert.deepEqual(result, [{ start: 1.2, end: 3.4, text: 'Synthetic spoken words.' }]);
  } finally { delete process.env.PODCAST_TEST_SECRET; }
  assert.deepEqual(updates, [
    { stage: 'converting', progress: null },
    { stage: 'transcribing', progress: 0 },
    { stage: 'transcribing', progress: 15 },
    { stage: 'transcribing', progress: 60 },
    { stage: 'transcribing', progress: 100 },
  ]);
  assert.equal(readdirSync(dir).some(name => name.startsWith('temporary')), false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(transcribePodcast(input, join(dir, 'cancelled'), tools, controller.signal));
  assert.equal(readdirSync(dir).some(name => name.startsWith('cancelled')), false);
});

test('whisperThreads scales safely with host core count', () => {
  assert.equal(whisperThreads(1), 1);
  assert.equal(whisperThreads(2), 2);
  assert.equal(whisperThreads(4), 4);
  assert.equal(whisperThreads(8), 4);
  assert.equal(whisperThreads(12), 6);
  assert.equal(whisperThreads(16), 8);
  assert.equal(whisperThreads(32), 8);
});

test('parseWhisperProgress extracts bounded integer percentages', () => {
  assert.equal(parseWhisperProgress('whisper_print_progress_callback: progress =   0%'), 0);
  assert.equal(parseWhisperProgress('whisper_print_progress_callback: progress =  42%'), 42);
  assert.equal(parseWhisperProgress('progress=100%'), 100);
  assert.equal(parseWhisperProgress('progress = 140%'), 100);
  assert.equal(parseWhisperProgress('loading model...'), null);
});

test('parseElevenLabsTranscript groups diarized words by speaker turns and keeps inferred speaker names', () => {
  const parsed = parseElevenLabsTranscript({
    text: 'Hi, I am Dana. Welcome, Sam!',
    speaker_names: { speaker_0: '  Dana Kim  ', speaker_1: 'Sam Patel', speaker_9: 'Unused Person' },
    words: [
      { text: 'Hi,', start: 0.1, end: 0.4, type: 'word', speaker_id: 'speaker_0' },
      { text: ' ', type: 'spacing' },
      { text: 'I', start: 0.45, end: 0.5, type: 'word', speaker_id: 'speaker_0' },
      { text: ' ', type: 'spacing' },
      { text: 'am', start: 0.52, end: 0.65, type: 'word', speaker_id: 'speaker_0' },
      { text: ' ', type: 'spacing' },
      { text: 'Dana.', start: 0.7, end: 1.0, type: 'word', speaker_id: 'speaker_0' },
      { text: '(laughter)', start: 1.05, end: 1.2, type: 'audio_event', speaker_id: 'speaker_1' },
      { text: ' ', type: 'spacing' },
      { text: 'Welcome,', start: 1.5, end: 1.9, type: 'word', speaker_id: 'speaker_1' },
      { text: ' ', type: 'spacing' },
      { text: 'Sam!', start: 1.95, end: 2.3, type: 'word', speaker_id: 'speaker_1' },
    ],
  });
  assert.deepEqual(parsed.speakers, { speaker_0: 'Dana Kim', speaker_1: 'Sam Patel' });
  assert.deepEqual(parsed.segments, [
    { start: 0.1, end: 1, text: 'Hi, I am Dana.', speaker: 'speaker_0' },
    { start: 1.5, end: 2.3, text: 'Welcome, Sam!', speaker: 'speaker_1' },
  ]);

  const plain = parseElevenLabsTranscript({ text: 'Just plain fallback text.' });
  assert.equal(plain.speakers, undefined);
  assert.deepEqual(plain.segments, [{ start: null, end: null, text: 'Just plain fallback text.' }]);
});

test('elevenLabsKeyterms deduplicates and bounds show, host, and episode hints', () => {
  assert.deepEqual(elevenLabsKeyterms({
    showName: '  Radio Lab  ',
    hosts: [{ name: 'Dana Kim' }, { name: 'dana kim' }, { name: 'A' }, { name: 'x'.repeat(80) }],
    episodeTitle: 'Interview with Sam Patel',
  }), ['Radio Lab', 'Dana Kim', 'Interview with Sam Patel']);
  assert.deepEqual(elevenLabsKeyterms({
    showName: 'Show',
    episodeTitle: 'A very long episode title that exceeds fifty characters and should not be passed as a single keyterm',
  }), ['Show']);
});
