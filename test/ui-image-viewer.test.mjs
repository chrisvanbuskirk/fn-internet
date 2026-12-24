import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampLightboxZoom,
  collectPostLightboxImages,
  imageAskPrompt,
  imageAskRequest,
  stepLightboxIndex,
  stepLightboxZoom,
} from '../ui/src/lib/image-viewer.ts';
import { parseDailyAllowanceCents } from '../ui/src/lib/format.ts';

test('zoom clamping and step helpers stay within 1x to 4x', () => {
  assert.equal(clampLightboxZoom(0.5), 1);
  assert.equal(clampLightboxZoom(9), 4);
  assert.equal(clampLightboxZoom(Number.NaN), 1);

  assert.equal(stepLightboxZoom(1, 1), 1.5);
  assert.equal(stepLightboxZoom(1.5, 1), 2);
  assert.equal(stepLightboxZoom(2, 1), 3);
  assert.equal(stepLightboxZoom(3, 1), 4);
  assert.equal(stepLightboxZoom(4, 1), 4);
  assert.equal(stepLightboxZoom(4, -1), 3);
  assert.equal(stepLightboxZoom(1, -1), 1);
});

test('stepLightboxIndex clamps cleanly at gallery boundaries', () => {
  assert.equal(stepLightboxIndex(0, -1, 4), 0);
  assert.equal(stepLightboxIndex(0, 1, 4), 1);
  assert.equal(stepLightboxIndex(3, 1, 4), 3);
  assert.equal(stepLightboxIndex(0, 1, 0), 0);
});

test('collectPostLightboxImages skips broken or previewless slots and maps original indices', () => {
  const media = [
    { kind: 'image', preview: 'https://example.com/1.jpg', alt: 'First photo' },
    { kind: 'video' },
    { kind: 'image', preview: 'https://example.com/2.jpg', alt: 'Broken photo' },
    { kind: 'image', preview: 'https://example.com/3.jpg', alt: 'Third photo' },
  ];
  const { items, indexMap } = collectPostLightboxImages(media, slot => `/img/${slot}`, 'media', [2], 'Dana Kim');
  assert.equal(items.length, 2);
  assert.equal(items[0].src, '/img/media-0');
  assert.equal(items[1].src, '/img/media-3');
  assert.equal(items[0].context, 'Dana Kim');
  assert.equal(indexMap.get(0), 0);
  assert.equal(indexMap.get(3), 1);
  assert.equal(indexMap.has(1), false);
  assert.equal(indexMap.has(2), false);
});

test('imageAskPrompt formats contextual prompts with alt text, multi-image numbering, or article titles', () => {
  assert.equal(
    imageAskPrompt({ src: '/img/media-1', alt: 'A chart of solar costs' }, 1, 3),
    'About image 2 of 3 (“A chart of solar costs”): ',
  );
  assert.equal(
    imageAskPrompt({ src: '/img/media-0', alt: 'Diagram' }, 0, 1),
    'About this image (“Diagram”): ',
  );
  assert.equal(
    imageAskPrompt({ src: '/img/media-2', context: 'Quoted post by Sam' }, 2, 4),
    'About image 3 of 4 (Quoted post by Sam): ',
  );
  assert.equal(
    imageAskPrompt({ src: '/img/item' }, 0, 1, 'Solar Power Trends'),
    'About the image in “Solar Power Trends”: ',
  );
});

test('collectPostLightboxImages and imageAskRequest attach stored item slots only when attachable', () => {
  const media = [
    { kind: 'image', preview: 'https://example.com/1.jpg', alt: 'Chart A' },
    { kind: 'image', preview: 'https://example.com/2.jpg', alt: 'Chart B' },
  ];
  const attachable = collectPostLightboxImages(media, slot => `/img/${slot}`, 'quote-media', [], 'Quoted', true);
  assert.equal(attachable.items[0].slot, 'quote-media-0');
  assert.equal(attachable.items[1].slot, 'quote-media-1');

  const req = imageAskRequest(attachable.items[1], 1, 2, 'Post title');
  assert.equal(req.prompt, '');
  assert.deepEqual(req.attachment, {
    slot: 'quote-media-1',
    src: '/img/quote-media-1',
    label: 'Image 2 of 2',
    alt: 'Chart B',
  });

  const nonAttachable = collectPostLightboxImages(media, slot => `/thread/${slot}`, 'media', [], 'Reply', false);
  assert.equal(nonAttachable.items[0].slot, undefined);
  const fallback = imageAskRequest(nonAttachable.items[0], 0, 2, 'Post title');
  assert.equal(fallback.attachment, undefined);
  assert.equal(fallback.prompt, 'About image 1 of 2 (“Chart A”): ');
});

test('parseDailyAllowanceCents parses custom dollar budgets cleanly within $0.01 to $100.00', () => {
  assert.equal(parseDailyAllowanceCents('2'), 200);
  assert.equal(parseDailyAllowanceCents('$2.50'), 250);
  assert.equal(parseDailyAllowanceCents(' 0.01 '), 1);
  assert.equal(parseDailyAllowanceCents('.25'), 25);
  assert.equal(parseDailyAllowanceCents('100.00'), 10_000);
  assert.equal(parseDailyAllowanceCents('0'), null);
  assert.equal(parseDailyAllowanceCents('0.00'), null);
  assert.equal(parseDailyAllowanceCents('100.01'), null);
  assert.equal(parseDailyAllowanceCents('1.234'), null);
  assert.equal(parseDailyAllowanceCents('-5'), null);
  assert.equal(parseDailyAllowanceCents('abc'), null);
});
