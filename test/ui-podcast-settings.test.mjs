import test from 'node:test';
import assert from 'node:assert/strict';
import { hasEffectivePodcastEdit, samePodcastSetting } from '../ui/src/lib/podcasts.ts';

const baseSettings = {
  hours: [7],
  latest: 3,
  keepDays: null,
  maxMiB: 1024,
  removePlayed: false,
  transcripts: 'prefer-local',
  newEpisodes: false,
  queueNewEpisodes: false,
  notify: false,
};

test('equivalent normalized numeric drafts (1 GiB -> 1.0001 GiB) do not count as an effective edit and never invalidate pending previews (H-05)', () => {
  const GiB = 1024;
  const fromOne = Math.round(1 * GiB);
  const fromOnePoint0001 = Math.round(1.0001 * GiB);
  assert.equal(fromOne, 1024);
  assert.equal(fromOnePoint0001, 1024);
  assert.equal(samePodcastSetting(fromOnePoint0001, baseSettings.maxMiB), true);
  assert.equal(hasEffectivePodcastEdit(baseSettings, { maxMiB: fromOnePoint0001 }), false);

  // Genuine numeric edits and NaN (cleared input) DO count as effective edits.
  assert.equal(hasEffectivePodcastEdit(baseSettings, { maxMiB: Math.round(2 * GiB) }), true);
  assert.equal(hasEffectivePodcastEdit(baseSettings, { maxMiB: Number.NaN }), true);
  assert.equal(hasEffectivePodcastEdit(baseSettings, { keepDays: 30 }), true);
  assert.equal(hasEffectivePodcastEdit(baseSettings, { removePlayed: true }), true);
  assert.equal(hasEffectivePodcastEdit(baseSettings, { removePlayed: false }), false);
});
