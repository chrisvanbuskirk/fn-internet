import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { selectEditionItems } from '../dist/core/edition.js';
import { InternetService } from '../dist/core/service.js';

function library(t, nowIso = '2026-12-06T12:00:00.000Z') {
  const dir = mkdtempSync(join(tmpdir(), 'fn-edition-ranking-'));
  const now = Date.parse(nowIso);
  const feeds = {};
  const make = id => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({ items: feeds[source.name] ?? [] }),
  });
  const service = new InternetService(dir, [make('rss'), make('podcast'), make('youtube'), make('bluesky')], { now: () => now });
  t.after(() => { try { service.close(); } catch {} rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return {
    service, feeds, now,
    add: (connectorId, name, weight = 1) => service.sourceAdd({ connectorId, name, weight, config: { key: name } }),
  };
}

test('busy social follows cannot crowd out weekly podcasts or websites from Today', async t => {
  const { service, feeds, add, now } = library(t);
  const hourAgo = hours => new Date(now - hours * 3_600_000).toISOString();

  // Many active social accounts with high priority posting constantly.
  for (let i = 0; i < 12; i++) {
    add('bluesky', `Poster ${i}`, 6);
    feeds[`Poster ${i}`] = [
      { externalId: `b-${i}-1`, url: `https://bsky.example/${i}/1`, title: `Hot post ${i}`, kind: 'post', publishedAt: hourAgo(1) },
      { externalId: `b-${i}-2`, url: `https://bsky.example/${i}/2`, title: `Second post ${i}`, kind: 'post', publishedAt: hourAgo(2) },
    ];
  }
  // A weekly podcast published 3 days ago, a website article from yesterday, and a YouTube video from yesterday.
  add('podcast', 'Weekly Show', 1);
  feeds['Weekly Show'] = [
    { externalId: 'p1', url: 'https://pod.example/1', title: 'Episode 42', kind: 'article', publishedAt: hourAgo(72) },
    { externalId: 'p2', url: 'https://pod.example/2', title: 'Episode 41', kind: 'article', publishedAt: hourAgo(120) },
  ];
  add('rss', 'Quiet Blog', 1);
  feeds['Quiet Blog'] = [
    { externalId: 'r1', url: 'https://blog.example/1', title: 'Deep Essay', kind: 'article', publishedAt: hourAgo(20) },
    { externalId: 'r2', url: 'https://blog.example/2', title: 'Follow-up Note', kind: 'article', publishedAt: hourAgo(30) },
  ];
  add('youtube', 'Studio Channel', 1);
  feeds['Studio Channel'] = [
    { externalId: 'y1', url: 'https://yt.example/1', title: 'Documentary', kind: 'video', publishedAt: hourAgo(18) },
  ];
  await service.sync();

  const edition = service.edition({ limit: 12, perSource: 3 });
  assert.equal(edition.items.length, 12);
  const bySection = connector => edition.items.filter(item => item.connectorId === connector);
  assert.equal(bySection('podcast').length, 2, 'weekly podcast episodes keep their share');
  assert.equal(bySection('rss').length, 2, 'website articles keep their share');
  assert.equal(bySection('youtube').length, 1, 'youtube keeps its share');
  assert.equal(bySection('bluesky').length, 7, 'social fills only the remaining slots');

  // Every reason is written in plain words with no raw scores or ratios.
  for (const item of edition.items) {
    assert.ok(item.reasons.length > 0);
    for (const reason of item.reasons) {
      assert.doesNotMatch(reason, /\/10|half-life|\d+\.\d+/, `plain words only: ${reason}`);
    }
  }
  assert.ok(bySection('podcast')[0].reasons.includes('Balanced across your sections'));
});

test('freshness is weighed by kind and one step of source weight no longer outweighs all of freshness', () => {
  const now = Date.parse('2026-12-06T12:00:00.000Z');
  const ago = hours => new Date(now - hours * 3_600_000).toISOString();
  const make = (id, connectorId, kind, ageHours, weight) => ({
    weight,
    item: {
      id, sourceId: `src-${id}`, sourceName: `Source ${id}`, connectorId, externalId: id,
      url: `https://example.com/${id}`, title: id, kind,
      publishedAt: ago(ageHours), fetchedAt: ago(ageHours), read: false, saved: false,
    },
  });

  // A 3-day-old weekly podcast outscores a 3-day-old social post at equal weight.
  const [podcast, post] = selectEditionItems([
    make('pod', 'podcast', 'article', 72, 1),
    make('post', 'bluesky', 'post', 72, 1),
  ], [], { now, limit: 2, perSource: 2 });
  assert.equal(podcast.id, 'pod');
  assert.ok(podcast.score > post.score);

  // Within the same section, a brand-new article from a weight-2 source beats a 10-day-old article from a weight-3 source.
  const [fresh, stale] = selectEditionItems([
    make('stale', 'rss', 'article', 240, 3),
    make('fresh', 'rss', 'article', 1, 2),
  ], [], { now, limit: 2, perSource: 2 });
  assert.equal(fresh.id, 'fresh');
  assert.ok(fresh.score > stale.score);
});

test('per-section candidate pool preserves older weekly podcasts behind hundreds of newer social posts', async t => {
  const { service, feeds, add, now } = library(t);
  const hourAgo = hours => new Date(now - hours * 3_600_000).toISOString();
  add('bluesky', 'Firehose', 1);
  feeds.Firehose = Array.from({ length: 600 }, (_, i) => ({
    externalId: `f-${i}`, url: `https://bsky.example/f/${i}`, title: `Chatter ${i}`, kind: 'post', publishedAt: hourAgo(1 + i * 0.01),
  }));
  add('podcast', 'Monthly Deep Dive', 1);
  feeds['Monthly Deep Dive'] = [
    { externalId: 'm1', url: 'https://pod.example/m1', title: 'Monthly Episode', kind: 'article', publishedAt: hourAgo(200) },
  ];
  await service.sync();

  const edition = service.edition({ limit: 5, perSource: 3 });
  assert.ok(edition.items.some(item => item.title === 'Monthly Episode'), 'podcast is still in the candidate pool and picked');
});
