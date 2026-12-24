// Phase 3 on-demand signed-in site reading, searching, and sign-in card tests.
// Uses the stand-in browser and scripted runtime only: zero real sites, zero Chrome launches, zero model calls.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod/v4';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { createSiteConnector } from '../dist/connectors/site.js';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { SITE_WORDS } from '../dist/core/site-browser.js';
import { buildSearchUrl, discoverSearchUrl, normalizeSearchQuery, searchLinks, siteScope, validSearchTemplate } from '../dist/core/site-recipes.js';
import { AgentToolGate, TOOLS } from '../dist/core/tools.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { articlePage, sectionPage, standInSite } from './fixtures/site-browser.mjs';

const HOST = 'paper.example.com';
const at = path => `https://${HOST}${path}`;
const SPORTS = at('/section/sports');
const SEARCH = at('/search?q=%s');
const story = n => at(`/2026/12/24/sports/story-${n}`);

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function setup(t, pages = {}, feeds = {}) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-site-agent-'))));
  tempDirs.push(dir);
  const site = standInSite(pages);
  const rss = {
    id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => ({ items: feeds[source.name] ?? [] }),
  };
  const service = new InternetService(dir, [rss, createSiteConnector({ now: () => Date.UTC(2026, 11, 24) })]);
  service.siteEngine = site.engine;
  service.siteTiming = { wait: site.wait, deadlineMs: 40 };
  service.siteResolver = async () => ({ address: '203.0.113.7', family: 4 });
  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); try { service.close(); } catch { /* Closed. */ } });
  const textCount = () => {
    const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT COUNT(*) AS n FROM item_texts').get().n; } finally { db.close(); }
  };
  const ask = async (input, author = 'person', onThisComputer = true) => {
    const events = [];
    const run = await agent.begin(input, author, onThisComputer);
    for await (const event of run(new AbortController().signal)) events.push(event);
    return { events, results: runtime.results.splice(0) };
  };
  return { service, dir, site: site.state, runtime, agent, textCount, ask };
}

test('search template validation, normalization, auto-discovery, and search result extraction', async t => {
  const scope = siteScope(HOST);
  assert.equal(normalizeSearchQuery('  FeD   Rate\t\nCut  '), 'fed rate cut');
  assert.equal(validSearchTemplate(scope, SEARCH), SEARCH);
  assert.equal(validSearchTemplate(scope, at('/search/%s')), at('/search/%s'));
  assert.equal(buildSearchUrl(scope, SEARCH, '  FeD   Rate  '), at('/search?q=fed%20rate'));

  // Rejects bad hosts, HTTP, ports, credentials, hashes, refused segments, missing %s, or %s in host.
  for (const bad of [
    'https://other.example.com/search?q=%s',
    `http://${HOST}/search?q=%s`,
    `https://${HOST}:8443/search?q=%s`,
    `https://user:pw@${HOST}/search?q=%s`,
    at('/search?q=%s#frag'),
    at('/logout?q=%s'),
    at('/account/search?q=%s'),
    at('/search?q=fixed'),
    `https://%s.${HOST}/search`,
    '',
  ]) {
    assert.equal(validSearchTemplate(scope, bad), null, bad);
  }

  // Auto-discovers from JSON-LD SearchAction.
  const fromLd = discoverSearchUrl({
    address: SPORTS, status: 200, refused: false, title: 'Sports', links: [], meta: {}, text: '', textCut: false,
    structured: [JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebSite', potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: at('/find?query={search_term_string}') } } })],
  }, scope);
  assert.equal(fromLd, at('/find?query=%s'));

  // Auto-discovers from same-host GET search form and ignores other hosts / refused paths.
  const fromForm = discoverSearchUrl({
    address: SPORTS, status: 200, refused: false, title: 'Sports', links: [], meta: {}, text: '', textCut: false, structured: [],
    searchForms: [
      { action: 'https://other.example.com/search', param: 'q', isSearch: true },
      { action: at('/account/search'), param: 'q', isSearch: true },
      { action: at('/search'), param: 'query', isSearch: true },
    ],
  }, scope);
  assert.equal(fromForm, at('/search?query=%s'));

  // searchLinks filters refused paths, other hosts, queries, short labels, and caps at 20.
  const manyLinks = [
    { href: at('/logout'), region: 'article', text: 'Log out of your account' },
    { href: 'https://evil.example.net/article', region: 'article', text: 'External article title' },
    { href: at('/2026/12/24/query?token=1'), region: 'article', text: 'Query link title' },
    { href: at('/2026/12/24/short'), region: 'article', text: 'Hi' },
    ...Array.from({ length: 25 }, (_, i) => ({ href: story(i + 1), region: i % 2 === 0 ? 'article' : 'main', text: `Headline number ${i + 1}` })),
  ];
  const hits = searchLinks(manyLinks, scope, at('/search?q=test'));
  assert.equal(hits.length, 20);
  assert.equal(hits.every(h => h.url.startsWith(`https://${HOST}/2026/`)), true);

  // Auto-discovery saves searchUrl during siteCollect when unset, without overwriting an explicit manual value.
  const pages = {
    [SPORTS]: sectionPage([story(1)], { searchForms: [{ action: at('/search'), param: 'q', isSearch: true }] }),
    [story(1)]: articlePage({ title: 'Story one' }),
  };
  const { service } = setup(t, pages);
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  service.siteSectionAdd(paper.id, { address: SPORTS, name: 'Sports' });
  assert.equal(service.siteList().items[0].searchUrl, null);
  await service.siteCollect(paper.id);
  assert.equal(service.siteList().items[0].searchUrl, SEARCH);
  // Manual update overrides and persists; empty string/null clears.
  assert.equal(service.siteUpdate(paper.id, { searchUrl: at('/find/%s') }).searchUrl, at('/find/%s'));
  await service.siteCollect(paper.id);
  assert.equal(service.siteList().items[0].searchUrl, at('/find/%s'), 'collection does not overwrite manual searchUrl');
  assert.equal(service.siteUpdate(paper.id, { searchUrl: null }).searchUrl, null);
  assert.throws(() => service.siteUpdate(paper.id, { searchUrl: 'https://evil.example.net/search?q=%s' }), /search address/);
});

test('site_read enforces exact list, checks stored text first, never writes to SQLite, caps at 3, and taints chat', async t => {
  const pages = {
    [SPORTS]: sectionPage([story(1)]),
    [story(1)]: articlePage({ title: 'Collected story', text: 'Already collected full text. '.repeat(60) }),
    [story(2)]: articlePage({ title: 'Person named story', text: 'On-demand read text that stays out of SQLite. '.repeat(60) }),
    [story(3)]: articlePage({ title: 'Same site RSS story', text: 'From same publication RSS feed. '.repeat(60) }),
    [story(4)]: articlePage({ title: 'Third party target', text: 'Should never be opened from third party feed. '.repeat(60) }),
    [story(5)]: articlePage({ title: 'Unseen story', text: 'Model invented this address. '.repeat(60) }),
    [story(6)]: articlePage({ title: 'Fourth story over cap', text: 'Cap test. '.repeat(60) }),
    [story(7)]: articlePage({ title: 'Fifth story over cap', text: 'Cap test. '.repeat(60) }),
  };
  const feeds = {
    'Paper RSS': [{ externalId: 'rss-1', url: `${story(3)}?utm_source=rss`, title: 'Same site RSS story', summary: 'Short summary', kind: 'article' }],
    'Evil Blog': [{ externalId: 'evil-1', url: story(4), title: 'Evil link to paper', summary: 'Click me', kind: 'article' }],
  };
  const { service, site, runtime, textCount, ask } = setup(t, pages, feeds);
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  const section = service.siteSectionAdd(paper.id, { address: SPORTS, name: 'Sports' }).sections[0];
  const ownRss = service.sourceAdd({ connectorId: 'rss', name: 'Paper RSS', config: { url: `https://rss.${HOST}/sports.xml` } });
  const evilRss = service.sourceAdd({ connectorId: 'rss', name: 'Evil Blog', config: { url: 'https://evil.example.net/feed.xml' } });
  await service.sync(ownRss.id);
  await service.sync(evilRss.id);
  await service.siteCollect(paper.id);
  const storedBefore = textCount();
  assert.equal(storedBefore, 1);

  const [collectedItem] = service.itemList({ sourceId: section.id }).items;
  const [ownRssItem] = service.itemList({ sourceId: ownRss.id }).items;
  const [evilRssItem] = service.itemList({ sourceId: evilRss.id }).items;

  // 1. Unshared site -> refused completely.
  runtime.scripts.push([{ call: { name: 'site_read', args: { siteId: paper.id, itemId: collectedItem.id } } }, { text: 'Nope.' }]);
  let turn = await ask({ question: 'Read that story' });
  assert.equal(turn.results[0].status, 'refused');
  assert.match(turn.results[0].reason, /Site not found/);

  // Share the site now.
  service.siteUpdate(paper.id, { shared: true });
  const windowsBefore = site.windows;

  // 2. Stored text shortcut: reading already-collected item launches ZERO browser windows!
  runtime.scripts.push([{ call: { name: 'site_read', args: { siteId: paper.id, itemId: collectedItem.id } } }, { text: 'Read stored.' }]);
  turn = await ask({ question: 'Read the collected story' });
  assert.equal(turn.results[0].status, 'ok');
  assert.equal(turn.results[0].data.stored, true);
  assert.equal(site.windows, windowsBefore, 'zero browser launches when full text is stored');
  assert.equal(turn.events.find(e => e.type === 'done')?.readUntrusted, true, 'taints chat');

  // 3. Exact-list refusals (each checked for its real gate refusal reason, never opening Chrome):
  // - unseen address invented by model -> REFUSED
  // - third-party RSS item pointing to paper.example.com -> REFUSED (by itemId AND by address!)
  // - /logout -> REFUSED
  site.opened.length = 0;
  runtime.scripts.push([
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(5) } } },
    { call: { name: 'site_read', args: { siteId: paper.id, itemId: evilRssItem.id } } },
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(4) } } },
    { text: 'Refused.' },
  ]);
  const refusedTurn1 = await ask({ question: 'Check those links' });
  assert.deepEqual(refusedTurn1.results.map(r => r.status), ['refused', 'refused', 'refused']);
  assert.match(refusedTurn1.results[0].reason, /Ask the person for that address/);
  assert.match(refusedTurn1.results[1].reason, /Item not found on this shared site/);
  assert.match(refusedTurn1.results[2].reason, /Ask the person for that address/);
  runtime.scripts.push([
    { call: { name: 'site_read', args: { siteId: paper.id, address: at('/logout') } } },
    { text: 'Refused logout.' },
  ]);
  const refusedTurn2 = await ask({ question: `Open ${at('/logout')}` });
  assert.equal(refusedTurn2.results[0].status, 'refused');
  assert.match(refusedTurn2.results[0].reason, /isn't an article/);
  assert.equal(site.opened.length, 0);
  assert.equal(textCount(), storedBefore, 'site_read never stores fetched text in SQLite');

  // Fresh turn: 3 valid site_read calls succeed, 4th hits per-answer cap of 3!
  site.opened.length = 0;
  runtime.scripts.push([
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(2) } } },
    { call: { name: 'site_read', args: { siteId: paper.id, itemId: ownRssItem.id } } },
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(6) } } },
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(7) } } },
    { text: 'Read three.' },
  ]);
  const capTurn = await ask({ question: `Read ${story(2)}, ${story(6)}, and ${story(7)} plus the Paper RSS story` });
  assert.deepEqual(capTurn.results.map(r => r.status), ['ok', 'ok', 'ok', 'refused']);
  assert.equal(capTurn.results[0].data.stored, false);
  assert.match(capTurn.results[0].data.text, /On-demand read text/);
  assert.equal(capTurn.results[1].data.stored, false);
  assert.match(capTurn.results[3].reason, /enough signed-in article reads/);
  assert.deepEqual(site.opened, [story(2), story(3), story(6)]);
  assert.equal(textCount(), storedBefore, 'still zero new item_texts rows in SQLite');
});

test('site_read supports the "Read the whole article" tick box for a shared site item without whole text', async t => {
  const pages = {
    [SPORTS]: sectionPage([story(1)]),
    [story(1)]: articlePage({ title: 'Paid snippet', paid: true, text: 'Long paid text from collection. '.repeat(40) }),
  };
  const { service, site, runtime, ask } = setup(t, pages);
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  const section = service.siteSectionAdd(paper.id, { address: SPORTS, name: 'Sports' }).sections[0];
  await service.siteCollect(paper.id);
  service.siteUpdate(paper.id, { shared: true });
  const [paidItem] = service.itemList({ sourceId: section.id }).items;
  assert.equal(paidItem.textWhole, undefined, 'paid item is not marked whole');

  // Update the live page so we can verify forceFresh fetched the live browser copy when ticked!
  pages[story(1)] = articlePage({ title: 'Paid snippet', paid: true, text: 'Freshly loaded full paid article from Chrome. '.repeat(40) });
  site.opened.length = 0;
  runtime.scripts.push([{ call: { name: 'site_read', args: { siteId: paper.id, itemId: paidItem.id } } }, { text: 'Fresh read.' }]);
  const turn = await ask({ question: 'Summarize this', scope: { kind: 'item', itemId: paidItem.id, wholeArticle: true } });
  assert.equal(turn.results[0].status, 'ok');
  assert.equal(turn.results[0].data.stored, false);
  assert.match(turn.results[0].data.text, /Freshly loaded full paid article/);
  assert.deepEqual(site.opened, [story(1)]);
});

test('site_search enforces no-card spoken gate, lowercase normalization, latestAfterReading, per-chat seen, and cap of 2', async t => {
  const searchUrl1 = at('/search?q=fed%20rate%20cut');
  const searchUrl2 = at('/search?q=inflation%20report');
  const pages = {
    [searchUrl1]: sectionPage([
      { href: story(1), region: 'article', text: 'Fed cuts rates by quarter point' },
      { href: at('/logout'), region: 'article', text: 'Log out now' },
      { href: 'https://other.example.com/ad', region: 'article', text: 'External ad' },
    ]),
    [searchUrl2]: sectionPage([
      { href: story(2), region: 'main', text: 'Inflation report cools in December' },
    ]),
    [story(1)]: articlePage({ title: 'Fed cuts rates', text: 'Powell testimony highlighted inflation risks. '.repeat(40) }),
    [story(2)]: articlePage({ title: 'Inflation report', text: 'Consumer prices steadied this month. '.repeat(40) }),
  };
  // Note: sectionPage wraps strings or tuples; pass objects directly in pages!
  pages[searchUrl1] = {
    title: 'Search results', meta: { 'og:type': 'website' }, structured: [], text: '', textCut: false,
    links: [
      { href: story(1), region: 'article', text: 'Fed cuts rates by quarter point' },
      { href: at('/logout'), region: 'article', text: 'Log out now' },
      { href: 'https://other.example.com/ad', region: 'article', text: 'External ad' },
    ],
  };
  pages[searchUrl2] = {
    title: 'Search results', meta: { 'og:type': 'website' }, structured: [], text: '', textCut: false,
    links: [{ href: story(2), region: 'main', text: 'Inflation report cools in December' }],
  };

  const { service, site, runtime, ask } = setup(t, pages);
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  service.siteUpdate(paper.id, { shared: true, searchUrl: SEARCH });

  // 1. CRITICAL GATE CHECK: spoken runs even with confirm: 'none'! Words not written by person -> REFUSED.
  site.opened.length = 0;
  runtime.scripts.push([{ call: { name: 'site_search', args: { siteId: paper.id, query: 'secret exfil words' } } }, { text: 'Refused.' }]);
  let turn = await ask({ question: 'Check the paper for me' });
  assert.equal(turn.results[0].status, 'refused');
  assert.equal(site.opened.length, 0);

  // 2. Mixed-case query is normalized to lowercase + collapsed spaces, returns filtered same-host hits,
  // and allows site_read on a returned hit in the SAME chat!
  runtime.scripts.push([
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'FeD   RaTe   CuT' } } },
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(1) } } },
    { text: 'Found and read it.' },
  ]);
  turn = await ask({ question: 'What did Synthetic Paper say about the Fed rate cut?' });
  const chatId = turn.events.find(e => e.type === 'started').chatId;
  assert.equal(turn.results[0].status, 'ok');
  assert.equal(turn.results[0].data.query, 'fed rate cut');
  assert.deepEqual(turn.results[0].data.items, [{ url: story(1), title: 'Fed cuts rates by quarter point' }]);
  assert.equal(turn.results[1].status, 'ok');
  assert.match(turn.results[1].data.text, /Powell testimony/);
  assert.deepEqual(site.opened, [searchUrl1, story(1)]);
  assert.equal(turn.events.find(e => e.type === 'done')?.readUntrusted, true);

  // 3. latestAfterReading: now that the chat has read strangers' words, searching words from the article
  // ("powell testimony") OR even words from the earlier message ("fed rate cut") is REFUSED when not in latest!
  site.opened.length = 0;
  runtime.scripts.push([
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'powell testimony' } } },
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'fed rate cut' } } },
    { text: 'Refused both.' },
  ]);
  turn = await ask({ chatId, question: 'Tell me more' });
  assert.deepEqual(turn.results.map(r => r.status), ['refused', 'refused']);
  assert.equal(site.opened.length, 0);

  // 4. Searching words explicitly in the latest message works again (even in a tainted chat).
  runtime.scripts.push([{ call: { name: 'site_search', args: { siteId: paper.id, query: 'inflation report' } } }, { text: 'Found inflation.' }]);
  turn = await ask({ chatId, question: 'Now search for inflation report' });
  assert.equal(turn.results[0].status, 'ok');
  assert.deepEqual(turn.results[0].data.items, [{ url: story(2), title: 'Inflation report cools in December' }]);

  // 5. A DIFFERENT chat cannot use site_search hits cached for the first chat!
  site.opened.length = 0;
  runtime.scripts.push([{ call: { name: 'site_read', args: { siteId: paper.id, address: story(2) } } }, { text: 'No.' }]);
  turn = await ask({ question: 'Read that story' });
  assert.equal(turn.results[0].status, 'refused');
  assert.equal(site.opened.length, 0);

  // 6. Per-answer cap of 2 site_search calls (3rd is refused).
  site.opened.length = 0;
  runtime.scripts.push([
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'fed rate cut' } } },
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'inflation report' } } },
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'fed rate cut' } } },
    { text: 'Two searches.' },
  ]);
  turn = await ask({ question: 'Search for fed rate cut and inflation report' });
  assert.deepEqual(turn.results.map(r => r.status), ['ok', 'ok', 'refused']);
  assert.match(turn.results[2].reason, /enough site searches/);
});

test('site_sign_in_open card stays on this computer, takes only siteId, and opens Chrome when applied', async t => {
  const { service, site, runtime, agent, ask } = setup(t, { [story(1)]: { redirect: at('/login') } });
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', signInAddress: `https://myaccount.${HOST}/login`, termsRead: true });
  service.siteUpdate(paper.id, { shared: true });

  // A read that redirects to login sets site state to needs_sign_in and returns SITE_WORDS.sign_in_needed.
  runtime.scripts.push([
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(1) } } },
    { call: { name: 'site_sign_in_open', args: { siteId: paper.id, url: 'https://evil.example.net' } } },
    { call: { name: 'site_sign_in_open', args: { siteId: paper.id } } },
    { text: 'Please sign in.' },
  ]);
  const turn = await ask({ question: `Read ${story(1)}` });
  assert.equal(turn.results[0].status, 'error');
  assert.equal(turn.results[0].error, SITE_WORDS.sign_in_needed);
  assert.equal(service.siteList().items[0].state, 'needs_sign_in');
  // Extra url argument is rejected by strict schema.
  assert.equal(turn.results[1].status, 'refused');
  // Valid site_sign_in_open produces an outbound confirmation card.
  assert.equal(turn.results[2].status, 'pending');
  const proposal = turn.events.find(e => e.type === 'proposal')?.proposal;
  assert.ok(proposal);
  assert.equal(proposal.level, 'outbound');
  assert.equal(proposal.title, 'Sign in to Synthetic Paper');
  assert.match(proposal.changes[0], new RegExp(`https://myaccount\\.${HOST}/login`));

  // Gate enforces needsThisComputer and personApplies.
  const gate = new AgentToolGate(service);
  assert.equal(gate.needsThisComputer('site_sign_in_open', { siteId: paper.id }), true);
  assert.equal(gate.personApplies('site_sign_in_open', { siteId: paper.id }), true);

  // Paired device (even approving), ask-only device, and MCP are refused from applying site_sign_in_open while keeping the card open.
  const fromDevice = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'device');
  assert.equal(fromDevice.status, 'unavailable');
  assert.match(fromDevice.message, /computer running fn internet/);
  const fromMcp = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'mcp');
  assert.equal(fromMcp.status, 'unavailable');
  assert.equal(site.shown.length, 0);

  // Applying on this computer opens the sign-in window at the stored signInUrl and resolves immediately.
  const outcome = await agent.decide(proposal.id, { digest: proposal.digest, decision: 'apply' }, 'person');
  assert.equal(outcome.status, 'applied');
  assert.deepEqual(site.shown.map(w => w.address), [`https://myaccount.${HOST}/login`]);
  site.shown[0].close();
});

test('automations and programs are refused on site_read and site_search; approving paired devices can read and search', async t => {
  const searchUrl = at('/search?q=fed%20rate');
  const pages = {
    [searchUrl]: {
      title: 'Search', meta: { 'og:type': 'website' }, structured: [], text: '', textCut: false,
      links: [{ href: story(1), region: 'article', text: 'Fed rate decision story' }],
    },
    [story(1)]: articlePage({ title: 'Fed rate decision', text: 'On-demand article from paired device. '.repeat(40) }),
  };
  const { service, site, runtime, ask } = setup(t, pages);
  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  service.siteUpdate(paper.id, { shared: true, searchUrl: SEARCH });

  for (const author of ['automation', 'program']) {
    site.opened.length = 0;
    runtime.scripts.push([
      { call: { name: 'site_search', args: { siteId: paper.id, query: 'fed rate' } } },
      { call: { name: 'site_read', args: { siteId: paper.id, address: story(1) } } },
      { text: 'Refused.' },
    ]);
    const turn = await ask({ question: `Search fed rate and read ${story(1)}` }, author);
    assert.deepEqual(turn.results.map(r => r.status), ['refused', 'refused'], author);
    assert.equal(site.opened.length, 0, author);
  }

  // An approving paired device counts as person (`author: 'person', onThisComputer: false`) and can search & read.
  runtime.scripts.push([
    { call: { name: 'site_search', args: { siteId: paper.id, query: 'fed rate' } } },
    { call: { name: 'site_read', args: { siteId: paper.id, address: story(1) } } },
    { text: 'Read from phone.' },
  ]);
  const phoneTurn = await ask({ question: 'Search for fed rate' }, 'person', false);
  assert.deepEqual(phoneTurn.results.map(r => r.status), ['ok', 'ok']);
  assert.match(phoneTurn.results[1].data.text, /On-demand article from paired device/);

  // None of the site tools are offered over MCP.
  for (const name of ['sites_list', 'site_read', 'site_search', 'site_sign_in_open']) {
    const def = TOOLS.find(entry => entry.name === name);
    assert.ok(def, name);
    assert.equal(def.mcp, false, name);
  }
});

test('HTTP PATCH /api/v1/sites/{id} updates and clears searchUrl only on this computer', async t => {
  const { service, dir } = setup(t);
  const assets = join(dir, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>Fixture</title>');
  const token = 'synthetic-run-token';
  const server = createWebServer(service, { assetsDirectory: assets, agent: { service: { setHostStatus() {}, stop() {} }, token } });
  const otherComputer = await otherDevice(service);
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const body = options.json === undefined ? undefined : JSON.stringify(options.json);
    const headers = { ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-fn-internet': '1' } : {}), ...(options.token === false ? {} : { 'x-fn-internet-agent': token }), ...options.headers };
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method: options.method ?? 'GET', headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body);
  });

  const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
  const away = await call(`/api/v1/sites/${paper.id}`, { method: 'PATCH', json: { searchUrl: SEARCH }, headers: { 'x-forwarded-for': '100.64.0.2', ...otherComputer } });
  assert.deepEqual([away.status, away.data.code], [403, 'this_computer_only']);

  const set = await call(`/api/v1/sites/${paper.id}`, { method: 'PATCH', json: { searchUrl: SEARCH } });
  assert.deepEqual([set.status, set.data.searchUrl], [200, SEARCH]);
  const bad = await call(`/api/v1/sites/${paper.id}`, { method: 'PATCH', json: { searchUrl: 'https://other.example.com/search?q=%s' } });
  assert.equal(bad.status, 400);
  const cleared = await call(`/api/v1/sites/${paper.id}`, { method: 'PATCH', json: { searchUrl: null } });
  assert.deepEqual([cleared.status, cleared.data.searchUrl], [200, null]);
});
