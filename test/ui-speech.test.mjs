import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseBestSystemVoice,
  chunksForArticle,
  chunksForChat,
  sortSystemVoices,
  stripMarkdownForSpeech,
} from '../ui/src/lib/speech-text.ts';

test('stripMarkdownForSpeech removes markdown syntax, code blocks, and item citations cleanly', () => {
  const input = [
    '# Morning Briefing',
    '',
    'See **Packetcraft** [the article](https://example.com/a) (item:abc-123, item:def-456@42.5) and `inline()`.',
    '',
    '```js',
    'console.log("skip me");',
    '```',
    '',
    '- First *bullet* point [item:xyz-9]',
    '> Quoted note',
    '---',
    '| Source | Count |',
    '| --- | --- |',
    '| Blog | 3 |',
  ].join('\n');

  const spoken = stripMarkdownForSpeech(input);
  assert.ok(spoken.includes('Morning Briefing'));
  assert.ok(spoken.includes('See Packetcraft the article and inline().'));
  assert.ok(spoken.includes('First bullet point'));
  assert.ok(spoken.includes('Quoted note'));
  assert.ok(spoken.includes('Source, Count'));
  assert.ok(spoken.includes('Blog, 3'));
  assert.equal(spoken.includes('skip me'), false);
  assert.equal(spoken.includes('item:'), false);
  assert.equal(spoken.includes('https://'), false);
});

test('chunksForArticle prefers whole text, avoids repeating matching title, and splits long paragraphs', () => {
  const longPara = Array.from({ length: 12 }, (_, i) => `Sentence number ${i + 1} explains calm software design clearly.`).join(' ');
  const chunks = chunksForArticle('Calm Software', longPara, 'Short summary', 180);
  assert.equal(chunks[0], 'Calm Software');
  assert.ok(chunks.length >= 4);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 180, `chunk exceeded limit: ${chunk.length}`);
  }
  assert.equal(chunks.join(' ').includes('Short summary'), false);

  const deduped = chunksForArticle('Calm Software', 'Calm Software is built to last.', null, 180);
  assert.deepEqual(deduped, ['Calm Software is built to last.']);

  const fallback = chunksForArticle('Headline', null, 'Summary paragraph here.', 180);
  assert.deepEqual(fallback, ['Headline', 'Summary paragraph here.']);
});

test('chunksForChat strips citations and returns empty list when nothing speakable remains', () => {
  assert.deepEqual(chunksForChat('```ts\nconst x = 1;\n```\n(item:1)'), []);
  const chunks = chunksForChat('Here are **two** updates (item:a1).\n\nSecond paragraph here.');
  assert.deepEqual(chunks, ['Here are two updates.', 'Second paragraph here.']);
});

test('chooseBestSystemVoice honors explicit choice and ranks natural voices ahead of novelty voices', () => {
  const voices = [
    { voiceURI: 'com.apple.speech.synthesis.voice.zarvox', name: 'Zarvox', lang: 'en-US', localService: true, default: false },
    { voiceURI: 'com.apple.voice.compact.fr-FR.Thomas', name: 'Thomas', lang: 'fr-FR', localService: true, default: false },
    { voiceURI: 'com.apple.speech.synthesis.voice.bells', name: 'Bells', lang: 'en-US', localService: true, default: true },
    { voiceURI: 'com.apple.voice.enhanced.en-US.Samantha', name: 'Samantha (Enhanced)', lang: 'en-US', localService: true, default: false },
    { voiceURI: 'com.apple.voice.compact.en-GB.Daniel', name: 'Daniel', lang: 'en-GB', localService: true, default: false },
  ];

  const auto = chooseBestSystemVoice(voices, '', 'en-US');
  assert.equal(auto?.name, 'Samantha (Enhanced)');

  const explicit = chooseBestSystemVoice(voices, 'com.apple.voice.compact.fr-FR.Thomas', 'en-US');
  assert.equal(explicit?.name, 'Thomas');

  const sorted = sortSystemVoices(voices, 'en-US');
  assert.equal(sorted[0]?.name, 'Samantha (Enhanced)');
  assert.ok(sorted.findIndex(v => v.name === 'Daniel') < sorted.findIndex(v => v.name === 'Zarvox'));
});

test('chooseBestSystemVoice prefers native macOS premium quality tier over enhanced and compact voices', () => {
  const voices = [
    { voiceURI: 'com.apple.voice.compact.en-US.Samantha', name: 'Samantha', lang: 'en-US', localService: true, default: true, quality: 'default' },
    { voiceURI: 'com.apple.siri.natural.Nora', name: 'Siri Voice 4 (Enhanced)', lang: 'en-US', localService: true, default: false, quality: 'enhanced' },
    { voiceURI: 'com.apple.voice.premium.en-US.Zoe', name: 'Zoe (Premium)', lang: 'en-US', localService: true, default: false, quality: 'premium' },
  ];

  const auto = chooseBestSystemVoice(voices, '', 'en-US');
  assert.equal(auto?.voiceURI, 'com.apple.voice.premium.en-US.Zoe');

  const sorted = sortSystemVoices(voices, 'en-US');
  assert.deepEqual(sorted.map(v => v.name), ['Zoe (Premium)', 'Siri Voice 4 (Enhanced)', 'Samantha']);
});
