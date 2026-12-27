import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { extractPublicArticle } from '../dist/core/pages.js';
import { InternetService } from '../dist/core/service.js';

const LONG_BODY = Array.from({ length: 10 }, (_, idx) => `<p>Paragraph ${idx + 1}: Public journalism without a paywall delivers clear reporting directly into the reader library.</p>`).join('\n');
const ARTICLE_HTML = title => `<!doctype html><html><head><title>${title}</title></head><body>
  <header><nav><a href="/">Home</a><a href="/about">About</a></nav></header>
  <aside><article><h2>Promo card</h2><p>Short sidebar promo.</p></article></aside>
  <article>
    <h1>${title}</h1>
    ${LONG_BODY}
    <article class="related"><p>Nested related card inside article.</p></article>
    <p>Closing paragraph after the nested related block so balanced scanning keeps everything.</p>
  </article>
  <footer><p>Copyright footer text</p></footer>
</body></html>`;

const PAYWALLED_LD_HTML = `<!doctype html><html><head><title>Subscriber Story</title>
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","headline":"Subscriber Story","isAccessibleForFree":false}]}</script>
</head><body><article>${LONG_BODY}</article></body></html>`;

const CHALLENGE_HTML = `<!doctype html><html><head><title>Just a moment...</title></head><body><div class="cf-browser-verification">Checking your browser</div></body></html>`;

const TEASER_HTML = `<!doctype html><html><head><title>Paid Teaser</title></head><body><article>
  <p>This is a brief opening paragraph that looks real at first glance and gives a couple of sentences of context.</p>
  <p>There is a second short paragraph here so length clears two hundred characters before cutting off cleanly.</p>
  <p>Continue reading</p>
</article></body></html>`;

test('extractPublicArticle picks the longest balanced article and rejects paywalls, challenges, teasers, and thin pages', () => {
  const ok = extractPublicArticle(ARTICLE_HTML('Open Technology Report'), 'text/html', 'Short RSS summary.', 'Open Technology Report');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.whole, true);
  assert.equal(ok.truncated, false);
  assert.match(ok.text, /Paragraph 1:/);
  assert.match(ok.text, /Closing paragraph after the nested related block/);
  assert.doesNotMatch(ok.text, /Copyright footer text/);
  assert.doesNotMatch(ok.text, /Short sidebar promo/);
  assert.ok(!ok.text.startsWith('Open Technology Report\n'), 'duplicated leading headline should be trimmed');

  const noisyHtml = `<!doctype html><html><head><title>Clean Story | Example</title></head><body><article>
    <h1>Clean Story</h1>
    <figure><img src="/x.jpg"><figcaption>Image source, Getty Images</figcaption></figure>
    <p>Published 24 December 2026</p>
    ${LONG_BODY}
    <div data-print-layout="hide"><span>Explore more on these topics</span><ul><li>Topic A</li></ul></div>
    <div class="loop-card"><h3>Unrelated popular story</h3><span>Other Author</span></div>
    <p>Related topics</p><ul><li>News</li></ul>
  </article></body></html>`;
  const cleaned = extractPublicArticle(noisyHtml, 'text/html', 'Short summary.', 'Clean Story');
  assert.equal(cleaned.status, 'ok');
  assert.doesNotMatch(cleaned.text, /Image source, Getty Images/);
  assert.doesNotMatch(cleaned.text, /Explore more on these topics/);
  assert.doesNotMatch(cleaned.text, /Unrelated popular story/);
  assert.doesNotMatch(cleaned.text, /Related topics/);

  assert.equal(extractPublicArticle(PAYWALLED_LD_HTML, 'text/html').status, 'paywalled');
  assert.equal(extractPublicArticle(CHALLENGE_HTML, 'text/html').status, 'blocked');
  assert.equal(extractPublicArticle(TEASER_HTML, 'text/html').status, 'paywalled');
  assert.equal(extractPublicArticle('<html><body><article><p>Too short.</p></article></body></html>', 'text/html').status, 'no_text');

  // If the RSS summary is already as rich as the page text, do not overwrite it.
  const sameSummary = ok.text;
  assert.equal(extractPublicArticle(ARTICLE_HTML('Open Technology Report'), 'text/html', sameSummary).status, 'no_text');

  // Hostile unclosed markup remains linear and fast.
  const start = Date.now();
  for (const hostile of ['<article>'.repeat(50_000), '<div class="loop-card">'.repeat(50_000), '<script>'.repeat(50_000), '<!--'.repeat(50_000)]) {
    extractPublicArticle(hostile, 'text/html');
  }
  assert.ok(Date.now() - start < 2_000, 'hostile input should finish linearly');
});

function makeService(t, feedItems, { registerCleanup = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-public-article-'));
  const rssConnector = {
    id: 'rss',
    name: 'RSS / Atom',
    description: 'Stand-in RSS connector for public article tests.',
    configSchema: z.object({ url: z.string().url() }).strict(),
    async sync() {
      return { items: feedItems() };
    },
  };
  const service = new InternetService(dir, [rssConnector]);
  service.autoFetchArticles = true;
  service.autoFetchPauseMs = 0;
  if (registerCleanup) {
    t.after(() => {
      service.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
  }
  return registerCleanup ? service : { service, dir };
}

test('auto-fetch enriches up to 5 new excerpt items, skips already-whole feed items, and auto-pauses on paywalls or blocks', async t => {
  let batch = Array.from({ length: 7 }, (_, i) => ({
    externalId: `post-${i + 1}`,
    url: `https://openblog.example.org/post-${i + 1}`,
    title: `Post ${i + 1}`,
    summary: `Short RSS excerpt for post ${i + 1}.`,
    publishedAt: new Date(Date.UTC(2026, 11, 20, 12, i)).toISOString(),
    kind: 'article',
    ...(i === 6 ? { text: 'Already whole article text straight from RSS feed. '.repeat(20), textWhole: true } : {}),
  }));
  const service = makeService(t, () => batch);
  const fetchedUrls = [];
  service.pageFetcher = async url => {
    fetchedUrls.push(url);
    return { url, contentType: 'text/html', body: ARTICLE_HTML(`Full ${url}`) };
  };

  const openSource = service.sourceAdd({ connectorId: 'rss', name: 'Open Blog', config: { url: 'https://openblog.example.org/feed.xml' } });
  const results = await service.sync(openSource.id);
  assert.equal(results[0].status, 'ok');
  assert.equal(results[0].inserted, 7);
  // Post 7 already had textWhole: true, so only the newest 5 excerpt items (posts 6..2) should be fetched.
  assert.equal(fetchedUrls.length, 5);
  assert.ok(!fetchedUrls.includes('https://openblog.example.org/post-7'));
  const items = service.itemList({ sourceId: openSource.id, limit: 20 }).items;
  const post6 = items.find(entry => entry.externalId === 'post-6');
  assert.equal(post6.hasText, true);
  assert.equal(post6.textWhole, true);
  const post6Text = service.itemText(post6.id);
  assert.equal(post6Text.origin, 'saved');
  assert.equal(post6Text.whole, true);
  assert.match(post6Text.text, /Paragraph 1:/);
  assert.equal(service.sourceFullTextGet(openSource.id).mode, 'auto');
  assert.equal(service.sourceFullTextGet(openSource.id).pausedReason, undefined);
  assert.equal(service.sourceFullTextGet(openSource.id).lastFetched, 5);

  // Paywalled site stops after 2 hard stops in a run and auto-pauses once 3 consecutive paywalls accumulate.
  const blockedUrls = [];
  let paywallBatch = Array.from({ length: 4 }, (_, i) => ({
    externalId: `pw-${i + 1}`,
    url: `https://paidpaper.example.org/story-${i + 1}`,
    title: `Paid Story ${i + 1}`,
    summary: `Short paid summary ${i + 1}.`,
    publishedAt: new Date(Date.UTC(2026, 11, 21, 12, i)).toISOString(),
    kind: 'article',
  }));
  batch = paywallBatch;
  service.pageFetcher = async url => {
    blockedUrls.push(url);
    return { url, contentType: 'text/html', body: PAYWALLED_LD_HTML };
  };
  const paidSource = service.sourceAdd({ connectorId: 'rss', name: 'Paid Paper', config: { url: 'https://paidpaper.example.org/feed.xml' } });
  await service.sync(paidSource.id);
  // Polite stop after 2 consecutive paywalls in one run.
  assert.equal(blockedUrls.length, 2);
  assert.equal(service.sourceFullTextGet(paidSource.id).pausedReason, undefined);

  // Next new article hits the 3rd consecutive paywall and triggers auto-pause.
  paywallBatch = [...paywallBatch, {
    externalId: 'pw-5',
    url: 'https://paidpaper.example.org/story-5',
    title: 'Paid Story 5',
    summary: 'Short paid summary 5.',
    publishedAt: new Date(Date.UTC(2026, 11, 22, 12, 0)).toISOString(),
    kind: 'article',
  }];
  batch = paywallBatch;
  await service.sync(paidSource.id);
  assert.equal(blockedUrls.length, 3);
  assert.equal(service.sourceFullTextGet(paidSource.id).pausedReason, 'paywalled');

  // Further new articles make ZERO page requests while auto-paused.
  paywallBatch = [...paywallBatch, {
    externalId: 'pw-6',
    url: 'https://paidpaper.example.org/story-6',
    title: 'Paid Story 6',
    summary: 'Short paid summary 6.',
    publishedAt: new Date(Date.UTC(2026, 11, 23, 12, 0)).toISOString(),
    kind: 'article',
  }];
  batch = paywallBatch;
  await service.sync(paidSource.id);
  assert.equal(blockedUrls.length, 3);

  // Switching mode to 'off' also prevents fetches; setting 'auto' clears pause.
  service.sourceUpdate(paidSource.id, { fullTextMode: 'auto' });
  assert.equal(service.sourceFullTextGet(paidSource.id).pausedReason, undefined);
  service.sourceUpdate(paidSource.id, { fullTextMode: 'off' });
  assert.equal(service.sourceFullTextGet(paidSource.id).mode, 'off');
});

test('HTTP POST /api/v1/items/{id}/fetch-text and POST /api/v1/sources/{id}/fetch-text work on demand and enforce source settings', async t => {
  const feedItems = [
    { externalId: 'a1', url: 'https://news.example.org/a1', title: 'Open Article', summary: 'Short summary one.', publishedAt: '2026-12-24T10:00:00Z', kind: 'article' },
    { externalId: 'a2', url: 'https://news.example.org/a2', title: 'Blocked Article', summary: 'Short summary two.', publishedAt: '2026-12-24T09:00:00Z', kind: 'article' },
  ];
  const { service, dir } = makeService(t, () => feedItems, { registerCleanup: false });
  service.autoFetchArticles = false;
  service.pageFetcher = async url => {
    if (url.endsWith('/a2')) throw new Error('Feed returned HTTP 403.');
    return { url, contentType: 'text/html', body: ARTICLE_HTML('Open Article Full') };
  };
  const source = service.sourceAdd({ connectorId: 'rss', name: 'News', config: { url: 'https://news.example.org/rss.xml' } });
  await service.sync(source.id);

  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'content-type': 'application/json', 'x-fn-internet': '1' };

  const itemsRes = await fetch(`${base}/api/v1/items?sourceId=${encodeURIComponent(source.id)}`);
  const { items } = await itemsRes.json();
  const a1 = items.find(entry => entry.externalId === 'a1');
  const a2 = items.find(entry => entry.externalId === 'a2');

  // On-demand fetch for a public article succeeds and upgrades item_texts.
  const fetch1 = await fetch(`${base}/api/v1/items/${encodeURIComponent(a1.id)}/fetch-text`, { method: 'POST', headers, body: '{}' });
  assert.equal(fetch1.status, 200);
  const body1 = await fetch1.json();
  assert.equal(body1.status, 'fetched');
  assert.equal(body1.text.whole, true);
  assert.equal(body1.item.textWhole, true);

  // Calling again returns already_whole without error.
  const fetch1Again = await fetch(`${base}/api/v1/items/${encodeURIComponent(a1.id)}/fetch-text`, { method: 'POST', headers, body: '{}' });
  assert.equal((await fetch1Again.json()).status, 'already_whole');

  // Blocked page returns clean 200 blocked status with a plain message.
  const fetch2 = await fetch(`${base}/api/v1/items/${encodeURIComponent(a2.id)}/fetch-text`, { method: 'POST', headers, body: '{}' });
  assert.equal(fetch2.status, 200);
  const body2 = await fetch2.json();
  assert.equal(body2.status, 'blocked');
  assert.match(body2.message, /did not allow plain article fetching/i);

  // PATCH /api/v1/sources/{id} updates fullTextMode and source view exposes fullText.
  const patchRes = await fetch(`${base}/api/v1/sources/${encodeURIComponent(source.id)}`, {
    method: 'PATCH', headers, body: JSON.stringify({ fullTextMode: 'on' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.fullText.mode, 'on');

  // POST /api/v1/sources/{id}/fetch-text backfills remaining excerpt items.
  const batchRes = await fetch(`${base}/api/v1/sources/${encodeURIComponent(source.id)}/fetch-text`, { method: 'POST', headers, body: '{}' });
  assert.equal(batchRes.status, 200);
  const batchBody = await batchRes.json();
  assert.equal(batchBody.attempted, 1); // Only a2 lacked whole text
  assert.equal(batchBody.fetched, 0);
  assert.equal(batchBody.skipped, 1);
});
