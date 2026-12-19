import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { InternetService } from '../dist/core/service.js';
import { Agent } from '../dist/core/agent.js';
import { checkPage, HomeRefused } from '../dist/core/home.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

function connector(id, itemsFn, extra = {}) {
  return {
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({ cursor: {}, items: itemsFn(source) }),
    ...extra,
  };
}

function elements(nodes) {
  return nodes.flatMap(node => typeof node === 'string' ? [] : [node, ...elements(node.c ?? [])]);
}

test('Living Home 2.0: data-note widgets, folder/source/up-next/people/duration lists, new fields, and safe actions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase4-home-'));
  const service = new InternetService(dir, [
    connector('rss', () => [
      { externalId: 'rss-1', url: 'https://techblog.example.com/post-1', title: 'Systems Essay', summary: 'Deep dive', kind: 'article', text: 'Full text of systems essay.', textWhole: true },
    ]),
    connector('podcast', () => [
      { externalId: 'pod-short', url: 'https://pod.example.com/short', title: 'Short Commute', summary: '20 min show', kind: 'article', podcast: { audioUrl: 'https://pod.example.com/short.mp3', duration: 1200, transcripts: [] } },
      { externalId: 'pod-long', url: 'https://pod.example.com/long', title: 'Long Interview', summary: '2 hour show', kind: 'article', podcast: { audioUrl: 'https://pod.example.com/long.mp3', duration: 7200, transcripts: [] } },
    ]),
    connector('bluesky', () => [
      { externalId: 'bsky-1', url: 'https://bsky.app/profile/alice.bsky.social/post/1', title: 'Alice post', summary: 'Great read', kind: 'post' },
    ]),
  ]);
  const runtime = new ScriptedRuntime([], { id: 'codex', name: 'Codex' });
  const agent = new Agent(service, { runtimes: [runtime] });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const rss = service.sourceAdd({ connectorId: 'rss', name: 'Tech Blog', folder: 'Engineering', config: { url: 'https://techblog.example.com/feed' } });
  const pod = service.sourceAdd({ connectorId: 'podcast', name: 'Dev Pod', config: { url: 'https://pod.example.com/feed' } });
  const bsky = service.sourceAdd({ connectorId: 'bluesky', name: 'Alice', config: { handle: 'alice.bsky.social' } });
  await service.sync(rss.id);
  await service.sync(pod.id);
  await service.sync(bsky.id);

  const rssItem = service.itemList({ sourceId: rss.id }).items[0];
  const note = service.noteSave({ title: 'Daily Briefing', body: `Top read today: item:${rssItem.id}.` }, 'agent');

  // Create a note automation and run it so data-note="latest:AUTOMATION_ID" resolves
  const auto = agent.createAutomation({ name: 'Morning Auto', instruction: 'Brief me', target: 'note', hours: [7] });
  runtime.scripts.push([{ say: `Automated note referencing item:${rssItem.id}.` }]);
  const run = await agent.startAutomation(auto.id, new AbortController().signal);
  await run.finished;

  // Reject invalid data-note and reserved attributes
  assert.throws(() => checkPage('<section data-note="abc"><p>not empty</p></section>'), HomeRefused);
  assert.throws(() => checkPage('<button data-note-open="abc">x</button>'), HomeRefused);
  assert.throws(() => checkPage('<button data-open-item="abc">x</button>'), HomeRefused);
  assert.throws(() => checkPage('<section data-list="latest:podcast" data-min-minutes="40" data-max-minutes="20"><template><p data-field="source"></p></template></section>'), HomeRefused);

  const page = `
    <main>
      <section data-note="${note.id}"></section>
      <section data-note="latest:${auto.id}"></section>
      <section data-list="folder:Engineering" data-limit="5">
        <template>
          <article data-open>
            <span data-field="source"></span>
            <span data-field="folder"></span>
            <span data-field="has-text"></span>
            <h2 data-field="title"></h2>
            <button data-action="save">Save</button>
            <button data-action="read">Mark read</button>
            <button data-action="queue">Queue</button>
            <button data-action="ask">Ask</button>
          </article>
        </template>
      </section>
      <section data-list="latest:podcast" data-max-minutes="30" data-limit="5">
        <template>
          <article data-open>
            <span data-field="source"></span>
            <span data-field="duration"></span>
            <h2 data-field="title"></h2>
            <button data-action="queue">Queue</button>
          </article>
        </template>
      </section>
      <section data-list="latest:people" data-limit="5">
        <template>
          <article data-open>
            <span data-field="source"></span>
            <p data-field="title"></p>
          </article>
        </template>
      </section>
    </main>
  `;
  service.homePublish({ source: page, label: 'Living Home 2.0' }, 'person');
  const view = service.homeRead();
  assert.equal(view.problem, null);
  assert.equal(view.notes?.length, 2, 'Both direct note and latest:automation note should resolve');

  const all = elements(view.tree);
  // Note open buttons and clickable citation buttons exist
  assert.ok(all.some(el => el.a?.['data-note-open'] === note.id));
  assert.ok(all.some(el => el.a?.['data-open-item'] === rssItem.id));

  // Folder list rendered Engineering + Full text, and omitted Queue on RSS article
  const rssArticle = all.find(el => el.t === 'article' && el.a?.['data-item'] === rssItem.id);
  assert.ok(rssArticle);
  const rssChildren = elements(rssArticle.c ?? []);
  assert.ok(rssChildren.some(el => el.a?.['data-field'] === 'folder' && el.c?.[0] === 'Engineering'));
  assert.ok(rssChildren.some(el => el.a?.['data-field'] === 'has-text' && el.c?.[0] === 'Full text'));
  assert.ok(!rssChildren.some(el => el.a?.['data-action'] === 'queue'), 'Queue button must be omitted on non-podcast items');
  assert.ok(rssChildren.some(el => el.a?.['data-action'] === 'read'));
  assert.ok(rssChildren.some(el => el.a?.['data-action'] === 'ask'));

  // Duration-filtered podcast list included only the 20-min episode and kept Queue button
  const podArticles = all.filter(el => el.t === 'article' && el.a?.['data-kind'] === 'podcast');
  assert.equal(podArticles.length, 1);
  const podChildren = elements(podArticles[0].c ?? []);
  assert.ok(podChildren.some(el => el.a?.['data-field'] === 'title' && el.c?.[0] === 'Short Commute'));
  assert.ok(podChildren.some(el => el.a?.['data-field'] === 'duration' && el.c?.[0] === '20 min'));
  assert.ok(podChildren.some(el => el.a?.['data-action'] === 'queue'));

  // latest:people included Bluesky post
  assert.ok(all.some(el => el.t === 'article' && el.a?.['data-kind'] === 'post'));
});

test('cross-medium link graph matches normalized URLs across RSS and Bluesky, and blogroll_discover surfaces unfollowed hosts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase4-graph-'));
  const service = new InternetService(dir, [
    connector('rss', () => [
      { externalId: 'e1', url: 'https://daring.example.com/2026/essay/', title: 'The Big Essay', summary: 'Essay body', kind: 'article' },
    ]),
    connector('bluesky', source => source.name === 'Alice'
      ? [{
        externalId: 'b1',
        url: 'https://bsky.app/profile/alice/post/1',
        title: 'Must read',
        summary: 'Must read https://daring.example.com/2026/essay?utm_source=bsky',
        kind: 'post',
        post: {
          text: 'Must read https://daring.example.com/2026/essay?utm_source=bsky and https://newblog.example.org/post-a',
          links: [
            { start: 10, end: 63, href: 'https://daring.example.com/2026/essay?utm_source=bsky', kind: 'link' },
            { start: 68, end: 102, href: 'https://newblog.example.org/post-a', kind: 'link' },
          ],
          media: [],
        },
      }]
      : [{
        externalId: 'b2',
        url: 'https://bsky.app/profile/bob/post/2',
        title: 'Also good',
        summary: 'Check out newblog.example.org',
        kind: 'post',
        post: {
          text: 'Great piece on https://newblog.example.org/post-b',
          links: [{ start: 15, end: 49, href: 'https://newblog.example.org/post-b', kind: 'link' }],
          media: [],
        },
      }],
    ),
  ]);
  const runtime = new ScriptedRuntime([], { id: 'codex', name: 'Codex' });
  const agent = new Agent(service, { runtimes: [runtime] });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const rss = service.sourceAdd({ connectorId: 'rss', name: 'Daring Example', config: { url: 'https://daring.example.com/feed' } });
  const alice = service.sourceAdd({ connectorId: 'bluesky', name: 'Alice', config: { handle: 'alice.bsky.social' } });
  const bob = service.sourceAdd({ connectorId: 'bluesky', name: 'Bob', config: { handle: 'bob.bsky.social' } });
  await service.sync(rss.id);
  await service.sync(alice.id);
  await service.sync(bob.id);

  const essay = service.itemList({ sourceId: rss.id }).items[0];
  const alicePost = service.itemList({ sourceId: alice.id }).items[0];

  // HTTP GET /api/v1/items/{id}/related finds Alice's Bluesky share of the RSS essay (even across trailing slash + utm_source)
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const port = server.address().port;

  const related = await fetch(`http://127.0.0.1:${port}/api/v1/items/${encodeURIComponent(essay.id)}/related`).then(r => r.json());
  assert.equal(related.items.length, 1);
  assert.equal(related.items[0].id, alicePost.id);

  // Agent item_related respects sharing (hiding bluesky hides Alice's post)
  agent.updateSharing({ readable: ['rss'] });
  runtime.scripts.push([
    { call: { name: 'item_related', args: { id: essay.id } } },
    { say: 'Checked.' },
  ]);
  await agent.ask({ question: 'Who shared this?' });
  assert.deepEqual(runtime.results.at(-1).data.items, []);

  // Re-enable bluesky: both item_related and blogroll_discover see newblog.example.org (cited by 2 people, excluding already-subscribed daring.example.com)
  agent.updateSharing({ readable: ['rss', 'bluesky'] });
  runtime.scripts.push([
    { call: { name: 'item_related', args: { id: essay.id } } },
    { call: { name: 'blogroll_discover', args: { limit: 10 } } },
    { say: 'Found.' },
  ]);
  await agent.ask({ question: 'Who shared this and what new blogs are people linking?' });
  assert.equal(runtime.results.at(-2).data.items.length, 1);
  const blogroll = runtime.results.at(-1).data.items;
  assert.equal(blogroll[0].host, 'newblog.example.org');
  assert.equal(blogroll[0].sources, 2);
  assert.ok(!blogroll.some(entry => entry.host === 'daring.example.com'), 'Already-subscribed host must be excluded');
  assert.ok(!blogroll.some(entry => entry.host === 'bsky.app'), 'Platform host must be excluded');
});

test('thread_read and items_fetch_articles require outbound confirmation and work cleanly on approval', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase4-outbound-'));
  const pageFetcher = async url => ({
    url,
    contentType: 'text/html; charset=utf-8',
    body: `<html><head><title>Fetched Title</title></head><body><article><p>${'Full article paragraph content. '.repeat(20)}</p></article></body></html>`,
  });
  const service = new InternetService(dir, [
    connector('rss', () => [
      { externalId: 'art-1', url: 'https://pub.example.com/one', title: 'Article One', summary: 'Short blurb', kind: 'article' },
      { externalId: 'art-2', url: 'https://pub.example.com/two', title: 'Article Two', summary: 'Short blurb', kind: 'article' },
    ]),
    connector('bluesky', () => [
      { externalId: 'at://did:plc:1/app.bsky.feed.post/1', url: 'https://bsky.app/profile/alice/post/1', title: 'Thread root', summary: 'Root post', kind: 'post' },
    ], {
      thread: async () => ({
        ancestors: [],
        moreAncestors: false,
        replies: [{
          externalId: 'at://did:plc:2/app.bsky.feed.post/2',
          url: 'https://bsky.app/profile/bob/post/2',
          publishedAt: '2026-12-19T12:00:00Z',
          post: { author: { name: 'Bob', handle: 'bob.bsky.social' }, text: 'Great point!', links: [], media: [] },
          replies: [],
          moreReplies: false,
        }],
        full: false,
      }),
    }),
    connector('x', () => [
      { externalId: 'x-1', url: 'https://x.com/user/status/1', title: 'X post', summary: 'Tweet', kind: 'post' },
    ]),
  ]);
  service.pageFetcher = pageFetcher;
  const runtime = new ScriptedRuntime([], { id: 'codex', name: 'Codex' });
  const agent = new Agent(service, { runtimes: [runtime] });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const rss = service.sourceAdd({ connectorId: 'rss', name: 'Pub', config: { url: 'https://pub.example.com/feed' } });
  const bsky = service.sourceAdd({ connectorId: 'bluesky', name: 'Alice', config: { handle: 'alice.bsky.social' } });
  const xSrc = service.sourceAdd({ connectorId: 'x', name: 'XUser', config: { username: 'user' } });
  await service.sync(rss.id);
  await service.sync(bsky.id);
  await service.sync(xSrc.id);

  const [art1, art2] = service.itemList({ sourceId: rss.id }).items;
  const bskyPost = service.itemList({ sourceId: bsky.id }).items[0];
  const xPost = service.itemList({ sourceId: xSrc.id }).items[0];

  // thread_read refuses X, proposes outbound card for Bluesky; items_fetch_articles proposes outbound card for both articles
  runtime.scripts.push([
    { call: { name: 'thread_read', args: { id: xPost.id } } },
    { call: { name: 'thread_read', args: { id: bskyPost.id } } },
    { call: { name: 'items_fetch_articles', args: { ids: [art1.id, art2.id] } } },
    { say: 'Ready for your approval.' },
  ]);
  const res = await agent.ask({ question: 'Read those threads and fetch both articles.' });
  assert.equal(res.tools[0].status, 'refused', 'X thread_read must be refused');
  assert.equal(res.proposals.length, 2);
  assert.equal(res.proposals[0].level, 'outbound');
  assert.equal(res.proposals[1].level, 'outbound');

  // Apply thread_read card
  const threadApplied = await agent.decide(res.proposals[0].id, { digest: res.proposals[0].digest, decision: 'apply' }, 'person');
  assert.equal(threadApplied.status, 'applied');
  assert.match(threadApplied.detail ?? '', /Loaded 1 related post/);

  // Apply items_fetch_articles card -> stores full text for both articles
  const fetchApplied = await agent.decide(res.proposals[1].id, { digest: res.proposals[1].digest, decision: 'apply' }, 'person');
  assert.equal(fetchApplied.status, 'applied');
  assert.match(fetchApplied.detail ?? '', /Saved full text for 2 articles/);
  assert.ok(service.itemText(art1.id)?.text.includes('Full article paragraph content'));
  assert.ok(service.itemText(art2.id)?.text.includes('Full article paragraph content'));
});
