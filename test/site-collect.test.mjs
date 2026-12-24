// A site a person reads with their own sign-in, collected when they ask. The browser is a stand-in and the site is
// synthetic: nothing here opens Chrome, reaches a network, signs in to anything, or asks a model.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { z } from 'zod/v4';
import { createMcpServer } from '../dist/adapters/mcp.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { createSiteConnector } from '../dist/connectors/site.js';
import { Agent } from '../dist/core/agent.js';
import { restoreBackup } from '../dist/core/backups.js';
import { AT_ONCE, InternetService, SITE_PROFILE, SITE_TERMS_NOTICE, SiteBusy } from '../dist/core/service.js';
import { cookieMatchesHosts, PAGE_PAUSE_MS, SITE_WORDS, SiteBrowser, SiteError } from '../dist/core/site-browser.js';
import { siteScope } from '../dist/core/site-recipes.js';
import { FIRST_COLLECTION } from '../dist/core/store.js';
import { MOST_BATCH } from '../dist/core/types.js';
import { NEVER_SHARED_AS_A_KIND, PROGRAM_HIDDEN_CONNECTORS } from '../dist/core/tools.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { articlePage, sectionPage, standInSite } from './fixtures/site-browser.mjs';

const HOST = 'paper.example.com';
const at = path => `https://${HOST}${path}`;
const SPORTS = at('/section/sports');
// A word that is only ever on a synthetic page, so finding it anywhere else means a page's words got out.
const MARK = 'zeppelinmarker';

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function library(t, pages = {}) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-site-collect-'))));
  tempDirs.push(dir);
  const site = standInSite(pages);
  let clock = Date.now();
  const feed = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [{ externalId: 'feed-1', url: 'https://example.com/1', title: 'A feed item', kind: 'article' }] }) };
  const service = new InternetService(dir, [feed, createSiteConnector({ now: () => Date.UTC(2026, 10, 28) })], { now: () => clock });
  service.siteEngine = site.engine;
  service.siteTiming = { wait: site.wait, deadlineMs: 40 };
  // No name is looked up: the synthetic paper isn't one anyone has. Each one asked for is kept, to check what was asked.
  site.state.lookups = [];
  service.siteResolver = async host => { site.state.lookups.push(host); if (site.state.notPublic) throw new Error('synthetic: not public'); return { address: '203.0.113.7', family: 4 }; };
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); try { service.close(); } catch { /* A test closed it. */ } });
  const rows = sql => { const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'), { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  /** A site with one section, as a person would have added them. */
  const added = (section = SPORTS) => {
    const paper = service.siteAdd({ address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true });
    return service.siteSectionAdd(paper.id, { address: section, name: 'Sports' });
  };
  return { service, dir, site: site.state, rows, added, advance: ms => { clock += ms; } };
}
const titles = service => service.itemList({ connectorId: 'site', limit: 100 }).items.map(item => item.title).sort();
const story = n => at(`/2026/11/28/sports/story-${n}`);

test('adding a site takes a person saying they read its terms, and nothing is opened', t => {
  const { service, site } = library(t);
  assert.throws(() => service.siteAdd({ address: `https://${HOST}` }), error => error.message.startsWith(SITE_TERMS_NOTICE));
  assert.throws(() => service.siteAdd({ address: `https://${HOST}`, termsRead: false }), /responsible for following this site's terms/);
  assert.equal(service.siteList().items.length, 0, 'and nothing was added');
  const paper = service.siteAdd({ address: HOST, termsRead: true });
  assert.deepEqual([paper.host, paper.name, paper.signInUrl, paper.recipe, paper.state, paper.shared, paper.sections.length], [HOST, HOST, `https://${HOST}/`, 'general', 'unchecked', false, 0]);
  assert.equal(service.siteAdd({ address: `https://${HOST}/anything`, termsRead: true }).id, paper.id, 'the same site is the same site');
  const elsewhere = service.siteAdd({ address: 'https://www.example.org', name: 'Another Paper', signInAddress: 'https://myaccount.example.org/enter', termsRead: true });
  assert.equal(elsewhere.signInUrl, 'https://myaccount.example.org/enter');
  // What isn't a public site of articles is refused, whatever was said about terms.
  for (const address of ['http://paper.example.com', 'https://mail.google.com', 'https://www.chase.com', 'https://127.0.0.1', 'https://192.168.1.10', 'https://localhost', 'https://intranet', 'https://paper.example.com:8443', 'https://user:pw@paper.example.com', 'ftp://paper.example.com', '']) {
    assert.throws(() => service.siteAdd({ address, termsRead: true }), undefined, address);
  }
  assert.throws(() => service.siteAdd({ address: 'https://news.example.net', signInAddress: 'https://accounts.google.com', termsRead: true }), /email, account, or banking/);
  assert.throws(() => service.siteAdd({ address: 'https://news.example.net', termsRead: true, shared: true }), undefined, 'nothing shares a site as it is added');

  // A section is a page on that site, and never an account page.
  const withSection = service.siteSectionAdd(paper.id, { address: SPORTS });
  assert.deepEqual(withSection.sections.map(section => [section.name, section.address, section.items]), [[`${HOST}: section/sports`, SPORTS, 0]]);
  assert.equal(service.siteSectionAdd(paper.id, { address: SPORTS, name: 'Again' }).sections.length, 1);
  for (const address of ['https://other.example.com/section/sports', at('/account'), at('/section/sports?page=2'), at('/logout'), `http://${HOST}/section/world`]) {
    assert.throws(() => service.siteSectionAdd(paper.id, { address }), /A section is a page on/, address);
  }
  assert.throws(() => service.siteSectionAdd('no-such-site', { address: SPORTS }), /Site not found/);
  // No other way in: not as an ordinary source, by any route that adds one.
  assert.throws(() => service.sourceAdd({ connectorId: 'site', name: 'Sneaky', config: { url: at('/section/world') } }), /added on this computer, under Sites/);
  assert.deepEqual([site.windows, site.shown.length, site.asked.length], [0, 0, 0]);
});

test('Collect now stores each new article with its whole text, together, and goes nowhere else', async t => {
  const pages = {
    [SPORTS]: sectionPage([
      [at('/'), 'page'], [at('/section/world'), 'page'], [at('/logout'), 'page'], [at('/account/cancel'), 'page'], ['https://ads.example.net/offer', 'page'],
      [story(1), 'article'], [story(2), 'article'], [at('/2026/11/28/sports/story-2?share=1'), 'article'], [story(3), 'main'], ['javascript:void(0)', 'main'],
    ]),
    [story(1)]: articlePage({ title: 'Story one', text: `${MARK} opens the first story.\n\n${'A paragraph of the first story, long enough to count. '.repeat(30)}\n\nIt ends here.` }),
    [story(2)]: articlePage({ title: 'Story two', paid: true }),
    [story(3)]: articlePage({ title: 'Story three' }),
    [at('/section/world')]: sectionPage([story(1)]),
  };
  const { service, dir, site, rows, added } = library(t, pages);
  const paper = added();
  const result = await service.siteCollect(paper.id);
  assert.equal(result.outcome, 'complete');
  assert.deepEqual(result.items.map(item => [item.status, item.fetched, item.inserted]), [['ok', 3, 3]]);
  assert.deepEqual(titles(service), ['Story one', 'Story three', 'Story two']);

  // Each item has its text beside it, and no list carries the text.
  const [one] = service.itemList({ connectorId: 'site', query: '"Story one"' }).items;
  assert.deepEqual([one.hasText, one.textWhole, one.url, one.author, one.summary], [true, true, story(1), 'Ada Example', 'About story one.']);
  assert.equal('text' in one, false);
  const text = service.itemText(one.id);
  assert.deepEqual([text.origin, text.whole, text.truncated], ['site', true, false]);
  assert.match(text.text, new RegExp(`^${MARK} opens the first story\\.\nA paragraph`));
  assert.equal(text.text.endsWith('\nIt ends here.'), true);
  // A page marked as paid is kept, and never called the whole article, because a long opening looks the same.
  const [two] = service.itemList({ connectorId: 'site', query: 'Story two' }).items;
  assert.deepEqual([two.hasText, 'textWhole' in two, service.itemText(two.id).whole], [true, false, false]);
  assert.equal(rows("SELECT COUNT(*) AS n FROM item_texts WHERE origin = 'site' AND whole = 1")[0].n, 2);
  const search = service.libraryResearch({ query: MARK });
  assert.deepEqual([search.matched.items, search.passages[0].itemId], [1, one.id], 'and its words are searchable');

  // The browser went to the section and to what could be an article there, in order, and nowhere else.
  assert.deepEqual(site.opened, [SPORTS, story(1), story(2), story(3), at('/section/world')]);
  assert.deepEqual(site.asked, site.opened);
  // One page at a time, a pause between pages, one window, closed when the run ended, in the app's own profile.
  assert.equal(site.most, 1);
  assert.equal(AT_ONCE.site, 1);
  assert.deepEqual(site.waits, [PAGE_PAUSE_MS, PAGE_PAUSE_MS, PAGE_PAUSE_MS, PAGE_PAUSE_MS]);
  assert.deepEqual([site.windows, site.closed], [1, 1]);
  assert.deepEqual(site.profiles, [join(dir, SITE_PROFILE)]);
  assert.equal(existsSync(join(dir, SITE_PROFILE)), true);

  // Reading a paid page proves nothing about the sign-in, so nothing calls the site signed in.
  const after = service.siteList().items[0];
  assert.deepEqual([after.state, after.sections[0].items, after.sections[0].lastError, typeof after.checkedAt], ['unchecked', 3, null, 'string']);
  assert.deepEqual(site.lookups, [HOST], 'and its name was looked up before the browser opened');
  assert.deepEqual([result.run.scope, result.run.startedBy, result.run.ok, result.run.failed, result.run.inserted], ['site', 'app', 1, 0, 3]);
  const [event] = service.collectionHistory({ runId: result.run.id }).items;
  assert.deepEqual([event.section, event.scope, event.reason, event.found, event.inserted, event.passed], ['site', 'site', 'checked', 4, 3, 1]);

  // Again, and nothing is opened but the section, because the library knows every link on it.
  site.opened.length = 0;
  const again = await service.siteCollect(paper.id, 'cli');
  assert.deepEqual(site.opened, [SPORTS]);
  assert.deepEqual(again.items.map(item => [item.status, item.inserted]), [['ok', 0]]);
  assert.deepEqual([site.windows, site.closed], [2, 2]);
});

test('a first collection opens only its newest, a later one only so many, and what was passed over never comes in', async t => {
  const limit = FIRST_COLLECTION.site;
  assert.equal(limit, 25);
  const pages = { [SPORTS]: sectionPage(Array.from({ length: 40 }, (_, n) => story(n))) };
  const { service, site, added } = library(t, pages);
  for (let n = 0; n < 200; n += 1) pages[story(n)] = articlePage({ title: `Story ${n}` });
  const paper = added();
  const first = await service.siteCollect(paper.id);
  assert.equal(first.items[0].inserted, limit);
  assert.equal(site.opened.length, 1 + limit, 'the section and its first 25, in the page\'s order');
  assert.deepEqual(site.opened.slice(1), Array.from({ length: limit }, (_, n) => story(n)));
  assert.equal(service.collectionHistory({ runId: first.run.id }).items[0].passed, 15);

  site.opened.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS], 'the 15 it passed over are never opened');

  // Thirty new stories arrive above the old ones. A run opens 25, and the next one the other five.
  pages[SPORTS] = sectionPage([...Array.from({ length: 30 }, (_, n) => story(100 + n)), ...Array.from({ length: 40 }, (_, n) => story(n))]);
  site.opened.length = 0;
  const third = await service.siteCollect(paper.id);
  assert.equal(third.items[0].inserted, limit);
  assert.deepEqual(site.opened.slice(1), Array.from({ length: limit }, (_, n) => story(100 + n)));
  site.opened.length = 0;
  const fourth = await service.siteCollect(paper.id);
  assert.equal(fourth.items[0].inserted, 5);
  assert.deepEqual(site.opened.slice(1), Array.from({ length: 5 }, (_, n) => story(125 + n)));
  assert.equal(service.itemList({ connectorId: 'site' }).total, 55);
});

test('a section page with more links than one read may report still collects', async t => {
  // More same-site links than the core takes from one read of a source. The page is read only so far, and the run is whole.
  const pages = { [SPORTS]: sectionPage(Array.from({ length: 1_200 }, (_, n) => story(n))) };
  const { service, site, added } = library(t, pages);
  for (let n = 0; n < 1_200; n += 1) pages[story(n)] = articlePage({ title: `Story ${n}` });
  const paper = added();
  const first = await service.siteCollect(paper.id);
  assert.deepEqual(first.items.map(item => [item.status, item.inserted, item.error]), [['ok', 25, undefined]]);
  const [event] = service.collectionHistory({ runId: first.run.id }).items;
  assert.deepEqual([event.reason, event.found, event.inserted, event.passed], ['checked', MOST_BATCH, 25, MOST_BATCH - 25]);
  assert.equal(service.itemList({ connectorId: 'site' }).total, 25);
  // And the next run is as good: nothing new, and nothing refused.
  site.opened.length = 0;
  const second = await service.siteCollect(paper.id);
  assert.deepEqual(second.items.map(item => [item.status, item.inserted]), [['ok', 0]]);
  assert.deepEqual(site.opened, [SPORTS]);
});

test('an article a person removed doesn\'t come back, and one in two sections is kept once', async t => {
  const WORLD = at('/section/world');
  const pages = { [SPORTS]: sectionPage([story(1), story(2)]), [WORLD]: sectionPage([story(2), story(3)]), [story(1)]: articlePage({ title: 'Story one' }), [story(2)]: articlePage({ title: 'Story two' }), [story(3)]: articlePage({ title: 'Story three' }) };
  const { service, site, added } = library(t, pages);
  const paper = added();
  service.siteSectionAdd(paper.id, { address: WORLD, name: 'World' });
  const first = await service.siteCollect(paper.id);
  assert.deepEqual(first.items.map(item => [item.sourceName, item.inserted]), [['Sports', 2], ['World', 1]]);
  assert.deepEqual(site.opened, [SPORTS, story(1), story(2), WORLD, story(3)], 'the second section doesn\'t open what the first just kept');
  assert.equal(site.most, 1, 'and the sections go one after the other');

  const [two] = service.itemList({ connectorId: 'site', query: 'Story two' }).items;
  await service.itemRemove(two.id);
  site.opened.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS, WORLD]);
  assert.deepEqual(titles(service), ['Story one', 'Story three']);
});

test('a challenge stops the site where it is, keeps what was read, and opens nothing more', async t => {
  const WORLD = at('/section/world');
  const pages = {
    [SPORTS]: sectionPage([story(1), story(2), story(3)]), [WORLD]: sectionPage([story(4)]),
    [story(1)]: articlePage({ title: 'Story one' }), [story(2)]: { status: 403, title: `${MARK} are you a robot`, text: `${MARK} press and hold` },
    [story(3)]: articlePage({ title: 'Story three' }), [story(4)]: articlePage({ title: 'Story four' }),
  };
  const { service, site, added } = library(t, pages);
  const paper = added();
  service.siteSectionAdd(paper.id, { address: WORLD, name: 'World' });
  const result = await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS, story(1), story(2)], 'nothing after the challenge, in this section or the next');
  assert.deepEqual(result.items.map(item => [item.sourceName, item.status, item.inserted, item.error]), [['Sports', 'error', 1, SITE_WORDS.challenge], ['World', 'skipped', 0, undefined]]);
  assert.deepEqual(titles(service), ['Story one']);
  const stopped = service.siteList().items[0];
  assert.equal(stopped.state, 'challenge');
  assert.equal(stopped.sections[0].lastError, SITE_WORDS.challenge);
  assert.deepEqual(service.collectionHistory({ runId: result.run.id }).items.map(event => [event.reason, event.inserted]).sort(), [['challenge', 0], ['challenge', 1]]);
  assert.deepEqual([result.run.ok, result.run.failed, result.run.inserted, result.run.waited], [0, 1, 1, { site: 1 }]);
  assert.deepEqual([site.windows, site.closed], [1, 1], 'and the browser is closed all the same');

  // The person tries again later, and the site lets it through. The challenge is over, which says nothing of the sign-in.
  pages[story(2)] = articlePage({ title: 'Story two' });
  const retry = await service.siteCollect(paper.id);
  assert.deepEqual(retry.items.map(item => [item.status, item.inserted]), [['ok', 2], ['ok', 1]]);
  const cleared = service.siteList().items[0];
  assert.deepEqual([cleared.state, cleared.sections[0].lastError], ['unchecked', null]);

  // A section page that is itself refused stops the run before anything is read.
  pages[SPORTS] = { status: 429 };
  site.opened.length = 0;
  const refused = await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS]);
  assert.deepEqual(refused.items.map(item => [item.status, item.error]), [['error', SITE_WORDS.challenge], ['skipped', undefined]]);
  assert.equal(service.siteList().items[0].state, 'challenge');
  assert.equal(service.itemList({ connectorId: 'site' }).total, 4, 'and everything it had is still there');
});

test('a site that sends the browser to its sign-in needs signing in to again', async t => {
  const pages = { [SPORTS]: sectionPage([story(1), story(2)]), [story(1)]: articlePage({ title: 'Story one' }), [story(2)]: articlePage({ title: 'Story two' }) };
  const { service, site } = library(t, pages);
  const paper = service.siteAdd({ address: `https://${HOST}`, signInAddress: 'https://myaccount.example.com/enter', termsRead: true });
  service.siteSectionAdd(paper.id, { address: SPORTS, name: 'Sports' });
  // The site sends the section itself to its sign-in. The guard turns that away before it loads, and says what it means,
  // whether the sign-in is a path here, the host the person named, or a host publishers keep theirs on.
  for (const signIn of [at('/login?next=%2Fsection%2Fsports'), 'https://myaccount.example.com/enter?from=sports', `https://auth.example.com/authorize?client=paper`, at('/auth/enter')]) {
    pages[SPORTS] = { redirect: signIn };
    site.opened.length = 0;
    const result = await service.siteCollect(paper.id);
    assert.deepEqual(site.opened, [SPORTS], `the sign-in page is never opened: ${signIn}`);
    assert.deepEqual(result.items.map(item => [item.status, item.error]), [['error', SITE_WORDS.sign_in_needed]]);
    assert.equal(service.collectionHistory({ runId: result.run.id }).items[0].reason, 'sign_in_needed');
    assert.equal(service.siteList().items[0].state, 'needs_sign_in');
  }
  // Sent anywhere else, it's only somewhere else, and says nothing about the sign-in.
  pages[SPORTS] = { redirect: 'https://tracker.example.net/bounce' };
  const away = await service.siteCollect(paper.id);
  assert.deepEqual(away.items.map(item => item.error), [SITE_WORDS.left_site]);
  // Signed in again, the run finishes, and there is nothing left to say against the sign-in.
  pages[SPORTS] = sectionPage([story(1), story(2)]);
  const whole = await service.siteCollect(paper.id);
  assert.deepEqual(whole.items.map(item => [item.status, item.inserted]), [['ok', 2]]);
  assert.equal(service.siteList().items[0].state, 'unchecked');
});

test('a link is only remembered as not an article when its own page loaded and said so', async t => {
  const WALL = at('/consent/before-you-read');
  const pages = {
    [SPORTS]: sectionPage([[at('/section/world'), 'page'], story(1), story(2), story(3), story(4)]),
    [at('/section/world')]: sectionPage([]),
    // An expired session: each article answers with the site's own wall, at another address, which isn't an article.
    [story(1)]: { redirect: WALL }, [story(2)]: { redirect: WALL }, [story(3)]: { redirect: WALL }, [story(4)]: { redirect: WALL },
    [WALL]: { title: `${MARK} before you read`, meta: { 'og:type': 'website' }, text: `${MARK} choose how you want to continue` },
  };
  const { service, site, rows, added } = library(t, pages);
  const paper = added();
  const walled = await service.siteCollect(paper.id);
  // Three in a row stop the run, in the app's own words, and the fourth is never asked for.
  assert.deepEqual(site.asked, [SPORTS, story(1), story(2), story(3)]);
  assert.deepEqual(walled.items.map(item => [item.status, item.inserted, item.error]), [['error', 0, SITE_WORDS.sent_elsewhere]]);
  assert.match(SITE_WORDS.sent_elsewhere, /wants a sign-in or is showing a wall/);
  assert.equal(service.collectionHistory({ runId: walled.run.id }).items[0].reason, 'sent_elsewhere');
  assert.equal(service.siteList().items[0].state, 'needs_sign_in');
  assert.deepEqual(rows('SELECT external_id FROM passed_items'), [], 'and not one of them is remembered as not an article');
  assert.equal(JSON.stringify(rows('SELECT * FROM refresh_failures')).toLowerCase().includes(MARK), false);

  // Signed in again, the same links are opened again, and they're the articles they always were.
  for (const n of [1, 2, 3, 4]) pages[story(n)] = articlePage({ title: `Story ${n}` });
  site.asked.length = 0;
  const back = await service.siteCollect(paper.id);
  assert.deepEqual(site.asked, [SPORTS, story(1), story(2), story(3), story(4), at('/section/world')]);
  assert.deepEqual(back.items.map(item => [item.status, item.inserted]), [['ok', 4]]);
  // The one page that loaded as itself and plainly wasn't an article is the one that's remembered.
  assert.deepEqual(rows('SELECT external_id FROM passed_items').map(row => row.external_id), [at('/section/world')]);
  assert.equal(service.siteList().items[0].state, 'unchecked');

  // One or two that land elsewhere, or bounce to another host, are only tried again another time.
  pages[SPORTS] = sectionPage([story(5), story(6), story(7), story(8)]);
  pages[story(5)] = { redirect: WALL };
  pages[story(6)] = { redirect: 'https://partner.example.net/landing' };
  pages[story(7)] = articlePage({ title: 'Story 7' });
  pages[story(8)] = { redirect: at('/gateway') };
  pages[at('/gateway')] = { status: 404 };
  site.asked.length = 0;
  const some = await service.siteCollect(paper.id);
  assert.deepEqual(some.items.map(item => [item.status, item.inserted]), [['ok', 1]]);
  assert.equal(service.collectionHistory({ runId: some.run.id }).items[0].reason, 'partial_read');
  assert.equal(rows('SELECT COUNT(*) AS n FROM passed_items')[0].n, 1, 'still only the one');
  site.asked.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.asked, [SPORTS, story(5), story(6), story(8)], 'and they are asked for again');
});

test('an article that lives at another address is kept once, under that address', async t => {
  const HOME = at('/2026/11/28/sports/the-real-address');
  const pages = {
    [SPORTS]: sectionPage([at('/s/short-link'), at('/sports/latest'), HOME]),
    [at('/s/short-link')]: { redirect: HOME }, [at('/sports/latest')]: { redirect: `${HOME}?from=latest` },
    [HOME]: articlePage({ title: 'The real article' }), [`${HOME}?from=latest`]: articlePage({ title: 'The real article' }),
  };
  const { service, site, rows, added } = library(t, pages);
  const paper = added();
  const result = await service.siteCollect(paper.id);
  assert.deepEqual(result.items.map(item => [item.status, item.inserted]), [['ok', 1]]);
  const [item] = service.itemList({ connectorId: 'site' }).items;
  assert.deepEqual([item.externalId, item.url, item.title], [HOME, HOME, 'The real article']);
  // Both links that led to it are remembered, so neither is opened again, and the article's own link finds it there.
  assert.deepEqual(rows('SELECT external_id FROM passed_items ORDER BY external_id').map(row => row.external_id), [at('/s/short-link'), at('/sports/latest')]);
  site.asked.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.asked, [SPORTS]);
  assert.equal(service.itemList({ connectorId: 'site' }).total, 1);
});

test('a short paid page is kept without being called whole, and three in a row stop the run', async t => {
  // A rough rule, which the owner chose to keep on November 28, 2026: nothing here can tell a teaser from a short paid article.
  const opening = `${MARK} is all a signed-out reader gets of this one.`;
  const pages = {
    [SPORTS]: sectionPage([story(1), story(2), story(3), story(4)]),
    [story(1)]: articlePage({ title: 'A correction', paid: true, text: 'A correction: the match was on Tuesday.' }),
    [story(2)]: articlePage({ title: 'Story two', paid: true }),
    [story(3)]: articlePage({ title: 'Story three' }),
    [story(4)]: articlePage({ title: 'A brief', paid: true, text: 'A brief, and a real one.' }),
  };
  const { service, site, rows, added } = library(t, pages);
  const paper = added();
  const mixed = await service.siteCollect(paper.id);
  // Signed in, a short paid item is an article like any other. It doesn't end the run, and it isn't opened again.
  assert.deepEqual(mixed.items.map(item => [item.status, item.inserted, item.error]), [['ok', 4, undefined]]);
  assert.deepEqual(titles(service), ['A brief', 'A correction', 'Story three', 'Story two']);
  assert.equal(service.siteList().items[0].state, 'unchecked', 'and a paid page read says nothing about the sign-in');
  // Nothing marked as paid is called the whole article, short or long. Only the free one is.
  assert.deepEqual(rows("SELECT i.title FROM item_texts t JOIN items i ON i.id = t.item_id WHERE t.whole = 1").map(row => row.title), ['Story three']);
  site.asked.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.asked, [SPORTS]);

  // Signed out: every paid page comes back as its opening. Three in a row stop the run, and none of them is kept or
  // remembered, so the articles are still there to read once the sign-in is back.
  pages[SPORTS] = sectionPage([story(5), story(6), story(7), story(8)]);
  for (const n of [5, 6, 7, 8]) pages[story(n)] = articlePage({ title: `Story ${n}`, paid: true, text: opening });
  site.asked.length = 0;
  const teasers = await service.siteCollect(paper.id);
  assert.deepEqual(site.asked, [SPORTS, story(5), story(6), story(7)]);
  assert.deepEqual(teasers.items.map(item => [item.status, item.inserted, item.error]), [['error', 0, SITE_WORDS.teaser]]);
  assert.equal(service.collectionHistory({ runId: teasers.run.id }).items[0].reason, 'teaser');
  assert.equal(service.siteList().items[0].state, 'needs_sign_in');
  assert.equal(service.itemList({ connectorId: 'site' }).total, 4);
  assert.equal(service.itemList({ connectorId: 'site', query: '"Story 5"' }).total, 0, 'an opening is never kept as the article');
  for (const n of [5, 6, 7, 8]) pages[story(n)] = articlePage({ title: `Story ${n}`, paid: true });
  const back = await service.siteCollect(paper.id);
  assert.deepEqual(back.items.map(item => [item.status, item.inserted]), [['ok', 4]]);

  // A paid page with a long opening can't be told from the article, so it's kept as what the site gave, never as whole.
  pages[SPORTS] = sectionPage([story(9)]);
  pages[story(9)] = articlePage({ title: 'A long opening', paid: true, text: `${'The opening runs long. '.repeat(80)}` });
  await service.siteCollect(paper.id);
  const [long] = service.itemList({ connectorId: 'site', query: 'A long opening' }).items;
  assert.deepEqual([long.hasText, 'textWhole' in long, service.itemText(long.id).whole], [true, false, false]);
  assert.notEqual(service.siteList().items[0].state, 'signed_in');
});

test('an article\'s page is never fetched from outside the browser, whoever asks', async t => {
  const pages = { [SPORTS]: sectionPage([story(1)]), [story(1)]: articlePage({ title: 'A paid story', paid: true, text: `${'What the site gave of it. '.repeat(60)}` }) };
  const { service, dir, added } = library(t, pages);
  const paper = added();
  await service.siteCollect(paper.id);
  const fetched = [];
  service.pageFetcher = async url => { fetched.push(url); return { url, contentType: 'text/html', body: '<title>Fetched</title><p>Fetched from outside.</p>' }; };
  const [item] = service.itemList({ connectorId: 'site' }).items;
  // The text isn't called whole, which for a feed's item is when the pane offers to fetch the page. Not for a site's.
  const { articleToFetch } = await import('../ui/src/lib/links.ts');
  assert.deepEqual([item.textWhole, articleToFetch(item), articleToFetch({ ...item, connectorId: 'rss' })], [undefined, false, true]);
  // The tool behind that offer answers from what collection stored once the site is shared.
  const { TOOLS } = await import('../dist/core/tools.js');
  const article = TOOLS.find(entry => entry.name === 'item_article');
  // Unshared site is invisible to the agent.
  assert.match(article.agent.check({ service, readable: ['rss'] }, { id: item.id }), /Item not found/);
  service.siteUpdate(paper.id, { shared: true });
  const shared = { service, readable: ['rss'] };
  const stored = await article.run(shared, { id: item.id });
  assert.deepEqual([stored.stored, stored.whole, stored.origin, stored.text.startsWith('What the site gave of it.')], [true, false, 'site', true]);
  // With nothing stored it refuses, in the app's own words, and still fetches nothing.
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.exec('DELETE FROM item_texts');
  db.close();
  await assert.rejects(article.run(shared, { id: item.id }), /only read in the app's own browser/);
  assert.deepEqual(fetched, []);
  service.siteUpdate(paper.id, { shared: false });
  assert.match(article.agent.check({ service, readable: ['rss'] }, { id: item.id }), /Item not found/);
});

test('a failure keeps what was there, and a page that never answers is given up on', async t => {
  const pages = { [SPORTS]: sectionPage([story(1), story(2)]), [story(1)]: articlePage({ title: 'Story one' }), [story(2)]: articlePage({ title: 'Story two' }) };
  const { service, site, added } = library(t, pages);
  const paper = added();
  await service.siteCollect(paper.id);
  assert.equal(service.itemList({ connectorId: 'site' }).total, 2);

  pages[SPORTS] = { throws: `net::ERR_FAILED ${MARK}` };
  const failed = await service.siteCollect(paper.id);
  assert.deepEqual(failed.items.map(item => [item.status, item.error]), [['error', SITE_WORDS.failed]]);
  assert.equal(failed.outcome, 'failed');
  assert.equal(service.itemList({ connectorId: 'site' }).total, 2);
  assert.equal(service.siteList().items[0].sections[0].lastError, SITE_WORDS.failed);
  pages[SPORTS] = { status: 500, text: MARK };
  assert.deepEqual((await service.siteCollect(paper.id)).items.map(item => item.error), [SITE_WORDS.failed]);

  // An article that hangs is dropped at its deadline, the browser is closed, and what was read before it is kept.
  pages[SPORTS] = sectionPage([story(1), story(2), story(3), story(4), story(5)]);
  pages[story(3)] = articlePage({ title: 'Story three' });
  pages[story(4)] = { hang: true };
  pages[story(5)] = articlePage({ title: 'Story five' });
  site.opened.length = 0;
  const hung = await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS, story(3), story(4)]);
  assert.deepEqual(hung.items.map(item => [item.status, item.inserted]), [['ok', 1]]);
  assert.equal(service.collectionHistory({ runId: hung.run.id }).items[0].reason, 'partial_read');
  assert.equal(service.itemList({ connectorId: 'site' }).total, 3);
  assert.equal(site.closed, site.windows);

  // An article with no text anyone can find is the recipe failing, and the site says so. The page is remembered, so
  // it isn't opened again on every run, using up the pages a run is allowed.
  pages[SPORTS] = sectionPage([story(6)]);
  pages[story(6)] = { meta: { 'og:type': 'article' }, title: `${MARK} headline`, text: '' };
  const noText = await service.siteCollect(paper.id);
  assert.deepEqual(noText.items.map(item => [item.status, item.error]), [['error', SITE_WORDS.no_text]]);
  assert.equal(service.collectionHistory({ runId: noText.run.id }).items[0].reason, 'failed');
  assert.equal(service.siteList().items[0].sections[0].lastError, SITE_WORDS.no_text);
  site.opened.length = 0;
  const again = await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS]);
  assert.deepEqual(again.items.map(item => [item.status, item.error]), [['ok', undefined]]);
  // Beside articles that do have text, one without is only passed over.
  pages[SPORTS] = sectionPage([story(7), story(8)]);
  pages[story(7)] = { meta: { 'og:type': 'article' }, text: ' ' };
  pages[story(8)] = articlePage({ title: 'Story eight' });
  assert.deepEqual((await service.siteCollect(paper.id)).items.map(item => [item.status, item.inserted]), [['ok', 1]]);
});

test('an article too old to keep is read once, and not on every run after', async t => {
  const pages = {
    [SPORTS]: sectionPage([story(1), story(2)]),
    [story(1)]: articlePage({ title: 'From years ago', published: '2019-03-01T08:00:00Z' }),
    [story(2)]: articlePage({ title: 'From this week', published: new Date(Date.now() - 2 * 86_400_000).toISOString() }),
  };
  const { service, site, added } = library(t, pages);
  const paper = added();
  service.retentionSet({ scope: 'source', sourceId: paper.sections[0].id, keep: 30 }, 0);
  const first = await service.siteCollect(paper.id);
  assert.deepEqual(first.items.map(item => [item.status, item.inserted]), [['ok', 1]]);
  assert.deepEqual(titles(service), ['From this week']);
  const [event] = service.collectionHistory({ runId: first.run.id }).items;
  assert.deepEqual([event.outsideRetention, event.passed], [1, 0], 'counted once, as outside what the section keeps');
  site.opened.length = 0;
  await service.siteCollect(paper.id);
  assert.deepEqual(site.opened, [SPORTS], 'the old one is not opened again');
});

test('the refresh log and the collection log hold codes, counts, and the app\'s own words, and nothing a page said', async t => {
  const pages = {
    [SPORTS]: sectionPage([[story(1), 'article'], [story(2), 'article'], [story(3), 'article']], { title: `${MARK} sports front` }),
    [story(1)]: articlePage({ title: `${MARK} headline`, author: `${MARK} author`, text: `${MARK} body. `.repeat(200) }),
    [story(2)]: { status: 403, title: `${MARK} challenge`, text: `${MARK} challenge words` },
  };
  const { service, rows, added } = library(t, pages);
  const paper = added();
  await service.siteCollect(paper.id);
  pages[SPORTS] = { throws: `${MARK} thrown by the page` };
  await service.siteCollect(paper.id);
  pages[SPORTS] = { redirect: at(`/login/${MARK}`) };
  await service.siteCollect(paper.id);
  pages[SPORTS] = sectionPage([story(4), story(5), story(6)]);
  for (const n of [4, 5, 6]) pages[story(n)] = articlePage({ title: `${MARK} paid ${n}`, paid: true, text: `${MARK} teaser` });
  await service.siteCollect(paper.id);
  pages[SPORTS] = sectionPage([story(7), story(8), story(9)]);
  for (const n of [7, 8, 9]) pages[story(n)] = { redirect: at(`/wall/${MARK}`) };
  pages[at(`/wall/${MARK}`)] = { title: `${MARK} wall`, text: `${MARK} wall words` };
  await service.siteCollect(paper.id);
  assert.equal(service.itemList({ connectorId: 'site', query: MARK }).total, 1, 'the article itself is where its words belong');
  const kept = JSON.stringify([
    rows('SELECT * FROM refresh_runs'), rows('SELECT * FROM refresh_failures'), rows('SELECT * FROM collection_events'), rows('SELECT * FROM sites'),
    rows('SELECT name, last_error, cursor, config FROM sources'), service.refreshRuns({ limit: 100 }), service.collectionHistory({ limit: 100 }), service.siteList(),
  ]);
  assert.equal(kept.toLowerCase().includes(MARK), false);
  assert.equal(rows('SELECT COUNT(*) AS n FROM refresh_runs')[0].n, 5);
  assert.deepEqual(rows('SELECT DISTINCT error FROM refresh_failures ORDER BY error').map(row => row.error), [SITE_WORDS.failed, SITE_WORDS.teaser, SITE_WORDS.challenge, SITE_WORDS.sign_in_needed, SITE_WORDS.sent_elsewhere].sort());
});

test('the guard refuses an address before the browser is asked, and holds a run to one site and one page', async t => {
  const site = standInSite({ [SPORTS]: sectionPage([]), [at('/slow')]: () => new Promise(resolve => setTimeout(() => resolve(sectionPage([])), 20)), [at('/posts')]: { post: at('/comment') } });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-site-guard-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const browser = new SiteBrowser(site.engine, { profile: join(dir, 'profile'), wait: site.wait, deadlineMs: 200 });
  const run = await browser.run('paper', siteScope(HOST));
  for (const address of [at('/logout'), at('/account/cancel'), at('/section/sports?page=2'), 'https://other.example.com/', `http://${HOST}/`, 'javascript:alert(1)', 'file:///etc/passwd', at('/%6cogout')]) {
    await assert.rejects(run.read(address), error => error instanceof SiteError && error.code === 'refused_address', address);
  }
  assert.deepEqual(site.state.asked, [], 'none of those reached the browser');
  // Nothing but a plain read of the site's own pages loads, wherever it came from.
  assert.equal(run.allows(SPORTS, 'GET'), true);
  assert.equal(run.allows(SPORTS, 'POST'), false);
  assert.equal(run.allows(at('/logout'), 'GET'), false);
  assert.equal(run.allows('https://other.example.com/', 'GET'), false);
  await run.read(at('/posts'));
  assert.equal(site.state.opened.some(entry => entry.startsWith('POST')), false, 'a form a page submits itself goes nowhere');
  // A page that loads and then tries to send the tab to a sign-in is the site asking for one.
  site.state.pages[at('/bounce')] = { post: at('/login') };
  await assert.rejects(run.read(at('/bounce')), error => error.code === 'sign_in_needed');
  // One page at a time.
  const slow = run.read(at('/slow'));
  await assert.rejects(run.read(SPORTS), error => error.code === 'browser_busy');
  await slow;
  // One thing uses the browser at a time, and it's closed after the run.
  await assert.rejects(browser.run('other', siteScope('other.example.com')), error => error.code === 'browser_busy');
  await assert.rejects(browser.signIn('paper', `https://${HOST}/`), error => error.code === 'browser_busy');
  assert.deepEqual(browser.busy(), { kind: 'collecting', site: 'paper' });
  await run.close();
  await run.close();
  assert.equal(browser.busy(), null);
  assert.equal(site.state.closed, 1);
  await assert.rejects(run.read(SPORTS), error => error.code === 'closed');
  // A browser that can't start, or isn't there, says so in the app's words.
  site.state.openFails = true;
  await assert.rejects(browser.run('paper', siteScope(HOST)), error => error.code === 'not_started' && error.message === SITE_WORDS.not_started);
  site.state.installed = false;
  await assert.rejects(browser.run('paper', siteScope(HOST)), error => error.code === 'no_browser');
  assert.equal(browser.busy(), null);
});

test('sites collect on the schedule, one site at a time, and skip paused or challenged sites cleanly', async t => {
  const OTHER = 'other.example.org';
  const OTHER_NEWS = `https://${OTHER}/news`;
  const OTHER_STORY = `https://${OTHER}/news/item-1`;
  const pages = {
    [SPORTS]: sectionPage([story(1)]),
    [story(1)]: articlePage({ title: 'Story one' }),
    [OTHER_NEWS]: sectionPage([OTHER_STORY]),
    [OTHER_STORY]: articlePage({ title: 'Other story' }),
  };
  const { service, site, added, advance } = library(t, pages);
  const paper = added();
  const section = paper.sections[0];
  const other = service.siteAdd({ address: `https://${OTHER}`, name: 'Other Paper', termsRead: true });
  const otherSection = service.siteSectionAdd(other.id, { address: OTHER_NEWS, name: 'News' }).sections[0];
  const feed = service.sourceAdd({ connectorId: 'rss', name: 'A feed', config: { n: 1 } });

  // Sites appear in schedules and status, and individual sections can override their hours.
  assert.equal(service.status().collecting.includes('site'), true);
  assert.equal(service.scheduleOverview().some(job => job.kind === 'section' && job.section === 'site'), true);
  const customSchedule = service.sourceScheduleSet(section.id, [7, 19]);
  assert.deepEqual(customSchedule.hours, [7, 19]);
  assert.equal(service.scheduleOverview().some(job => job.kind === 'source' && job.sourceId === section.id), true);

  // Advance clock past the next scheduled slot so scheduled refresh sees all three sources as due.
  advance(24 * 60 * 60 * 1000);
  const refreshed = await service.refresh();
  assert.deepEqual(refreshed.items.map(r => r.sourceId).sort(), [feed.id, section.id, otherSection.id].sort());
  assert.equal(site.most, 1, 'sites run one at a time');
  assert.deepEqual(titles(service), ['Other story', 'Story one']);

  // A site stopped at a challenge or needing sign-in is skipped on scheduled refresh without breaking other sites or feeds.
  pages[SPORTS] = { status: 403 };
  await service.siteCollect(paper.id);
  assert.equal(service.siteList().items.find(s => s.id === paper.id).state, 'challenge');
  pages[OTHER_NEWS] = sectionPage([OTHER_STORY, `https://${OTHER}/news/item-2`]);
  pages[`https://${OTHER}/news/item-2`] = articlePage({ title: 'Other story 2' });
  site.opened.length = 0;
  const afterChallenge = await service.collectNow({ section: 'site' }, 'app');
  assert.deepEqual(afterChallenge.items.map(r => r.sourceId), [otherSection.id]);
  assert.equal(site.opened.includes(SPORTS), false);
  assert.equal(titles(service).includes('Other story 2'), true);

  // Without Chrome installed, refresh skips site sources gracefully and still collects feeds.
  site.installed = false;
  const noChrome = await service.collectNow({}, 'app');
  assert.deepEqual(noChrome.items.map(r => r.sourceId), [feed.id]);
  site.installed = true;

  // A second click while one runs is turned away, so there's only ever one run.
  pages[SPORTS] = sectionPage([story(1)]);
  const running = service.siteCollect(paper.id);
  await assert.rejects(service.siteCollect(paper.id), error => error instanceof SiteBusy);
  await assert.rejects(service.siteSignIn(paper.id), error => error instanceof SiteBusy);
  await running;
});

test('without Google Chrome nothing is collected, and it says so', async t => {
  const { service, site, added } = library(t, { [SPORTS]: sectionPage([]) });
  const paper = added();
  site.installed = false;
  assert.equal(service.siteList().browser.installed, false);
  const result = await service.siteCollect(paper.id);
  assert.deepEqual(result.items.map(item => [item.status, item.error]), [['error', SITE_WORDS.no_browser]]);
  assert.match(SITE_WORDS.no_browser, /never downloads a browser/);
  assert.equal(service.collectionHistory({ runId: result.run.id }).items[0].reason, 'no_browser');
  assert.equal(service.siteList().items[0].state, 'unchecked', 'which says nothing about the site');
  await assert.rejects(service.siteSignIn(paper.id), error => error instanceof SiteError && error.code === 'no_browser');
  assert.equal(site.windows, 0);
});

test('a stored site is checked again before the browser opens, by its spelling and by where its name leads', async t => {
  const { service, dir, site, added } = library(t, { [SPORTS]: sectionPage([]) });
  // A name that is a number, or one only a private network knows, is never added, as a site or as its sign-in.
  for (const address of ['https://nas.lan', 'https://printer.home.arpa', 'https://localtest.me', 'https://127.0.0.1.nip.io', 'https://[2606:4700:4700::1111]', 'https://host.tailnet.ts.net']) {
    assert.throws(() => service.siteAdd({ address, termsRead: true }), /public HTTPS address/, address);
    assert.throws(() => service.siteAdd({ address: 'https://news.example.net', signInAddress: address, termsRead: true }), /public HTTPS address/, address);
  }
  const paper = added();
  assert.equal((await service.siteCollect(paper.id)).outcome, 'complete');
  assert.deepEqual(site.lookups, [HOST]);

  // A name that looks public and leads to a private address: nothing is opened, for a run or for the sign-in window.
  site.notPublic = true;
  const windows = site.windows;
  await assert.rejects(service.siteCollect(paper.id), /doesn't lead to a public site, so the browser wasn't opened/);
  await assert.rejects(service.siteSignIn(paper.id), /doesn't lead to a public site/);
  assert.deepEqual([site.windows, site.shown.length, service.siteList().collecting], [windows, 0, null]);
  site.notPublic = false;

  // What's stored isn't taken on trust either. A sign-in address changed in the library is checked like a new one,
  // and both names are looked up.
  const edit = sql => { const db = new DatabaseSync(join(dir, 'fn-internet.sqlite')); try { db.exec(sql); } finally { db.close(); } };
  edit("UPDATE sites SET sign_in_url = 'https://myaccount.example.com/enter'");
  site.lookups.length = 0;
  const opened = await service.siteSignIn(paper.id);
  assert.deepEqual(site.lookups.sort(), ['myaccount.example.com', HOST].sort());
  site.shown[0].close();
  await opened.closed;
  for (const address of ['https://127.0.0.1.nip.io/enter', 'https://192.168.1.1/', 'http://paper.example.com/login', 'https://mail.google.com/', 'file:///etc/passwd']) {
    edit(`UPDATE sites SET sign_in_url = '${address}'`);
    await assert.rejects(service.siteSignIn(paper.id), undefined, address);
    await assert.rejects(service.siteCollect(paper.id), undefined, address);
  }
  assert.equal(site.shown.length, 1, 'no window opened for any of them');
});

test('signing in is a window the app opens and then leaves alone', async t => {
  const { service, dir, site } = library(t, { [SPORTS]: sectionPage([]) });
  const paper = service.siteAdd({ address: `https://${HOST}`, signInAddress: 'https://myaccount.example.com/enter', termsRead: true });
  service.siteSectionAdd(paper.id, { address: SPORTS });
  const opened = await service.siteSignIn(paper.id);
  assert.deepEqual(site.shown.map(window => window.address), ['https://myaccount.example.com/enter']);
  assert.deepEqual(site.profiles, [join(dir, SITE_PROFILE)]);
  assert.equal(service.siteList().signingIn, paper.id);
  // While the window is the person's, nothing else uses the browser.
  await assert.rejects(service.siteCollect(paper.id), error => error instanceof SiteBusy);
  await assert.rejects(service.siteSignIn(paper.id), error => error instanceof SiteBusy);
  assert.deepEqual([site.windows, site.asked.length], [0, 0], 'and the app read nothing through it');
  site.shown[0].close();
  await opened.closed;
  const after = service.siteList();
  assert.deepEqual([after.signingIn, after.items[0].state], [null, 'unchecked'], 'only a collection can say whether it worked');
  assert.equal((await service.siteCollect(paper.id)).outcome, 'complete');
});

test('what a site collected reaches no model and no program', async t => {
  const pages = { [SPORTS]: sectionPage([story(1)]), [story(1)]: articlePage({ title: 'Subscriber story', paid: true, text: `${MARK} is in the paid text. `.repeat(100) }) };
  const { service, added } = library(t, pages);
  const paper = added();
  const section = paper.sections[0];
  await service.siteCollect(paper.id);
  const feed = service.sourceAdd({ connectorId: 'rss', name: 'A feed', config: { n: 1 } });
  await service.sync(feed.id);
  const [paid] = service.itemList({ connectorId: 'site' }).items;
  assert.equal(service.itemText(paid.id).text.includes(MARK), true, 'the person has it');
  assert.ok(PROGRAM_HIDDEN_CONNECTORS.includes('site') && NEVER_SHARED_AS_A_KIND.includes('site'));

  // The person's own agent, asked by the person. A site is never shared as a kind, and nothing turns its own switch on.
  const calls = [
    { name: 'items_list', args: {} }, { name: 'item_read', args: { id: paid.id } }, { name: 'item_article', args: { id: paid.id } },
    { name: 'library_research', args: { query: MARK } }, { name: 'sources_list', args: {} }, { name: 'sync', args: { sourceId: section.id } },
    { name: 'collection_log', args: {} }, { name: 'connectors_list', args: {} }, { name: 'edition', args: {} },
  ];
  const ask = async agent => {
    const runtime = agent.runtime;
    runtime.scripts.push(calls.map(call => ({ call })));
    const run = await agent.agent.begin({ question: 'What did the paper say today?' }, 'person');
    for await (const _event of run(new AbortController().signal)) { /* Only the results matter here. */ }
    return runtime.results.splice(0);
  };
  const made = () => { const runtime = new ScriptedRuntime([]); return { runtime, agent: new Agent(service, { runtimes: [runtime] }) }; };
  const own = made();
  assert.equal(own.agent.sharing().items.some(item => item.id === 'site'), false, 'the sharing setting doesn\'t offer it');
  assert.throws(() => own.agent.updateSharing({ readable: ['rss', 'site'] }), /not installed/);
  // Even a setting that somehow held it shares nothing.
  service.agentStore().settingSet('agent.readable', ['rss', 'site']);
  const results = await ask(own);
  assert.deepEqual(results[0].data.items.map(item => item.title), ['A feed item']);
  assert.deepEqual([results[1].status, results[2].status, results[5].status], ['refused', 'refused', 'refused']);
  assert.deepEqual([results[3].data.matched.items, results[3].data.passages], [0, []]);
  assert.deepEqual(results[4].data.items.map(source => source.id), [feed.id]);
  assert.deepEqual(results[6].data.items.filter(event => event.section === 'site'), []);
  assert.deepEqual(results[8].data.items.map(item => item.title), ['A feed item']);
  // An agent built to share everything it's told to still can't be told to share a site.
  const forced = { runtime: new ScriptedRuntime([]) };
  forced.agent = new Agent(service, { runtimes: [forced.runtime], readable: ['rss', 'site'] });
  const forcedResults = await ask(forced);
  assert.deepEqual([forcedResults[1].status, forcedResults[2].status], ['refused', 'refused']);
  assert.doesNotMatch(JSON.stringify([results, forcedResults]), new RegExp(`${MARK} is in|Subscriber story|"Sports"|${HOST}`));

  // A program over MCP sees no site, no section, no item, and no text, and can't ask for a collection.
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  const mcpService = new Proxy(service, { get: (target, key) => key === 'close' ? () => {} : typeof target[key] === 'function' ? target[key].bind(target) : target[key] });
  await createMcpServer(mcpService, own.agent).connect(theirs);
  await client.connect(ours);
  t.after(() => client.close());
  const sent = [];
  const tool = async (name, args = {}) => { const result = await client.callTool({ name: `fn_internet_${name}`, arguments: args }); sent.push(result.content[0].text); return { ...JSON.parse(result.content[0].text), isError: result.isError === true }; };
  assert.deepEqual((await tool('sources_list')).items.map(source => source.id), [feed.id]);
  assert.deepEqual((await tool('items_list')).items.map(item => item.title), ['A feed item']);
  assert.equal((await tool('items_list', { connectorId: 'site' })).total, 0);
  assert.deepEqual((await tool('library_research', { query: MARK })).passages, []);
  // No MCP tool reads one item's text or lists connectors/schedules/retention, and those that take an ID treat this one as if it weren't there.
  const offered = (await client.listTools()).tools.map(entry => entry.name);
  assert.equal(offered.some(name => /item_read|item_article|item_text|connectors_list|schedule_|retention_/.test(name)), false);
  for (const [name, args] of [['items_update', { id: paid.id, read: true }], ['sources_update', { id: section.id, enabled: false }], ['sync', { sourceId: section.id }]]) {
    const refused = await tool(name, args);
    assert.equal(refused.isError, true, name);
    assert.match(refused.error, /^(?:Item|Source) not found\./, name);
  }
  assert.equal(service.sourceRetentionRead(section.id).keep, null, 'and nothing about it changed');
  assert.equal((await tool('sources_add', { connectorId: 'site', name: 'Sneaky', config: { url: at('/section/world') } })).isError, true);
  assert.deepEqual((await tool('sync')).items.map(result => result.sourceId), [feed.id]);
  // A search says back the words it was asked for, so the article's own words are what would show it.
  assert.doesNotMatch(JSON.stringify(sent), new RegExp(`${MARK} is in|Subscriber story|"Sports"|paper\\.example\\.com`));
  // Only the four bounded site tools exist (no tool adds, shares, changes sections of, or removes a site).
  const { TOOLS } = await import('../dist/core/tools.js');
  assert.deepEqual(TOOLS.filter(entry => /site/i.test(entry.name)).map(entry => entry.name).sort(), ['site_read', 'site_search', 'site_sign_in_open', 'sites_list']);
});

test('per-site agent sharing exposes only shared sites to the on-board agent, never to MCP or programs', async t => {
  const SECRET_HOST = 'private.example.org';
  const SECRET_SECTION = `https://${SECRET_HOST}/briefings`;
  const SECRET_STORY = `https://${SECRET_HOST}/briefings/secret-1`;
  const SECRET_MARK = 'unsharedsecretmarker';
  const pages = {
    [SPORTS]: sectionPage([story(1)]),
    [story(1)]: articlePage({ title: 'Shared subscriber story', paid: true, text: `${MARK} shared text. `.repeat(60) }),
    [SECRET_SECTION]: sectionPage([SECRET_STORY]),
    [SECRET_STORY]: articlePage({ title: 'Private subscriber story', paid: true, text: `${SECRET_MARK} private text. `.repeat(60) }),
  };
  const { service, site, added } = library(t, pages);
  const sharedPaper = added();
  const sharedSection = sharedPaper.sections[0];
  const privatePaper = service.siteAdd({ address: `https://${SECRET_HOST}`, name: 'Private Paper', termsRead: true });
  const privateSection = service.siteSectionAdd(privatePaper.id, { address: SECRET_SECTION, name: 'Briefings' }).sections[0];
  const feed = service.sourceAdd({ connectorId: 'rss', name: 'A feed', config: { n: 1 } });
  await service.sync(feed.id);
  await service.siteCollect(sharedPaper.id);
  await service.siteCollect(privatePaper.id);

  // Turn on sharing ONLY for sharedPaper.
  const updated = service.siteUpdate(sharedPaper.id, { shared: true });
  assert.equal(updated.shared, true);
  assert.deepEqual(service.sharedSiteSourceIds(), [sharedSection.id]);

  const [sharedItem] = service.itemList({ sourceId: sharedSection.id }).items;
  const [privateItem] = service.itemList({ sourceId: privateSection.id }).items;

  const runtime = new ScriptedRuntime([]);
  const agent = new Agent(service, { runtimes: [runtime] });
  assert.deepEqual((await agent.status()).sharedSiteSources, [sharedSection.id]);

  // 1. sites_list returns only shared sites, with no lastError or signInUrl, and is ownText (clean chat).
  runtime.scripts.push([[{ call: { name: 'sites_list', args: {} } }][0], { text: 'Listed.' }]);
  let run = await agent.begin({ question: 'Which sites are shared?' }, 'person');
  let listedEvents = [];
  for await (const event of run(new AbortController().signal)) listedEvents.push(event);
  const [listResult] = runtime.results.splice(0);
  assert.equal(listResult.status, 'ok');
  assert.equal(listResult.data.items.length, 1);
  assert.deepEqual(listResult.data.items[0].id, sharedPaper.id);
  assert.equal('signInUrl' in listResult.data.items[0], false);
  assert.equal('lastError' in listResult.data.items[0].sections[0], false);
  assert.equal(listedEvents.find(e => e.type === 'done')?.readUntrusted, false, 'sites_list is ownText');

  // 2. Shared site is readable across all read tools; unshared site is invisible everywhere; section edits are refused.
  const calls = [
    { name: 'items_list', args: {} },
    { name: 'item_read', args: { id: sharedItem.id } },
    { name: 'item_read', args: { id: privateItem.id } },
    { name: 'library_research', args: { query: MARK } },
    { name: 'library_research', args: { query: SECRET_MARK } },
    { name: 'sources_list', args: {} },
    { name: 'collection_log', args: {} },
    { name: 'sources_update', args: { id: sharedSection.id, enabled: false } },
    { name: 'sources_remove', args: { id: sharedSection.id } },
    { name: 'schedule_read', args: {} },
    { name: 'schedule_set', args: { scope: 'section', section: 'site', hours: [7] } },
  ];
  runtime.scripts.push(calls.map(call => ({ call })));
  run = await agent.begin({ question: 'Check my shared paper' }, 'person');
  for await (const _e of run(new AbortController().signal)) { /* drain */ }
  const res = runtime.results.splice(0);
  assert.deepEqual(res[0].data.items.map(i => i.title).sort(), ['A feed item', 'Shared subscriber story']);
  assert.equal(res[1].status, 'ok');
  assert.match(res[1].data.text, new RegExp(MARK));
  assert.equal(res[2].status, 'refused');
  assert.equal(res[3].data.matched.items, 1);
  assert.equal(res[4].data.matched.items, 0);
  assert.deepEqual(res[5].data.items.map(s => s.id).sort(), [feed.id, sharedSection.id].sort());
  assert.equal(res[6].data.items.some(e => e.sourceId === sharedSection.id), true);
  assert.equal(res[6].data.items.some(e => e.sourceId === privateSection.id), false);
  assert.equal(res[7].status, 'refused');
  assert.equal(res[8].status, 'refused');
  assert.equal(res[9].data.sections.some(s => s.id === 'site'), false);
  assert.equal(res[10].status, 'refused');
  assert.doesNotMatch(JSON.stringify(res), new RegExp(`${SECRET_MARK} private|Private subscriber story|${SECRET_HOST}`));

  // 3. Agent sync on shared site section: atOnce when person names site/section; card when unnamed; refused on unshared.
  pages[SPORTS] = sectionPage([story(1), story(2)]);
  pages[story(2)] = articlePage({ title: 'Fresh shared story' });
  site.opened.length = 0;
  runtime.scripts.push([{ call: { name: 'sync', args: { sourceId: sharedSection.id } } }, { text: 'Refreshed.' }]);
  run = await agent.begin({ question: 'Refresh Synthetic Paper now' }, 'person');
  for await (const _e of run(new AbortController().signal)) { /* drain */ }
  const [atOnceSync] = runtime.results.splice(0);
  assert.equal(atOnceSync.status, 'ok');
  assert.equal(site.opened.includes(story(2)), true);
  assert.equal(titles(service).includes('Fresh shared story'), true);

  // Unnamed message -> raises outbound confirmation card instead of running at once.
  site.opened.length = 0;
  runtime.scripts.push([{ call: { name: 'sync', args: { sourceId: sharedSection.id } } }, { text: 'Need approval.' }]);
  run = await agent.begin({ question: 'Refresh my stuff' }, 'person');
  const cardEvents = [];
  for await (const event of run(new AbortController().signal)) cardEvents.push(event);
  runtime.results.splice(0);
  assert.equal(site.opened.length, 0);
  assert.equal(cardEvents.some(e => e.type === 'proposal' && e.proposal.level === 'outbound'), true);

  // Unshared site sync -> refused.
  runtime.scripts.push([{ call: { name: 'sync', args: { sourceId: privateSection.id } } }, { text: 'Refused.' }]);
  run = await agent.begin({ question: 'Refresh Private Paper' }, 'person');
  for await (const _e of run(new AbortController().signal)) { /* drain */ }
  const [unsharedSync] = runtime.results.splice(0);
  assert.equal(unsharedSync.status, 'refused');

  // Automation (scheduled) sync on shared site -> refused.
  runtime.scripts.push([{ call: { name: 'sync', args: { sourceId: sharedSection.id } } }, { text: 'Refused.' }]);
  run = await agent.begin({ question: 'Refresh Synthetic Paper' }, 'automation');
  for await (const _e of run(new AbortController().signal)) { /* drain */ }
  const [autoSync] = runtime.results.splice(0);
  assert.equal(autoSync.status, 'refused');

  // 4. Even with sharedPaper shared, MCP and program callers NEVER see any site source, item, or text, and MCP sync skips sites.
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'fn-internet-test', version: '1.0.0' });
  const mcpService = new Proxy(service, { get: (target, key) => key === 'close' ? () => {} : typeof target[key] === 'function' ? target[key].bind(target) : target[key] });
  await createMcpServer(mcpService, agent).connect(theirs);
  await client.connect(ours);
  t.after(() => client.close());
  const tool = async (name, args = {}) => {
    const result = await client.callTool({ name: `fn_internet_${name}`, arguments: args });
    return { ...JSON.parse(result.content[0].text), isError: result.isError === true };
  };
  assert.deepEqual((await tool('sources_list')).items.map(s => s.id), [feed.id]);
  assert.deepEqual((await tool('items_list')).items.map(i => i.title), ['A feed item']);
  assert.deepEqual((await tool('library_research', { query: MARK })).passages, []);
  assert.equal((await tool('sync', { sourceId: sharedSection.id })).isError, true);
  site.opened.length = 0;
  assert.deepEqual((await tool('sync')).items.map(r => r.sourceId), [feed.id]);
  assert.equal(site.opened.length, 0);
});

test('siteUpdate and siteRemove preview, back up, remove sections, and clear Chrome profile', async t => {
  assert.equal(cookieMatchesHosts('www.nytimes.com', ['www.nytimes.com', 'nytimes.com']), true);
  assert.equal(cookieMatchesHosts('.nytimes.com', ['nytimes.com']), true);
  assert.equal(cookieMatchesHosts('sub.nytimes.com', ['nytimes.com']), true);
  assert.equal(cookieMatchesHosts('notnytimes.com', ['nytimes.com']), false);
  assert.equal(cookieMatchesHosts('example.com', ['nytimes.com']), false);

  const OTHER_HOST = 'www.otherpaper.example.org';
  const OTHER_SECTION = `https://${OTHER_HOST}/front`;
  const pages = {
    [SPORTS]: sectionPage([story(1), story(2)]),
    [story(1)]: articlePage({ title: 'Unsaved story' }),
    [story(2)]: articlePage({ title: 'Saved story' }),
    [OTHER_SECTION]: sectionPage([]),
  };
  const { service, dir, site } = library(t, pages);
  const paper = service.siteAdd({ address: `https://www.${HOST}`, name: 'Synthetic Paper', signInAddress: `https://auth.${HOST}/login`, termsRead: true });
  // Update name, signInAddress, and shared flag.
  const renamed = service.siteUpdate(paper.id, { name: 'Renamed Paper', signInAddress: `https://myaccount.${HOST}/login`, shared: true });
  assert.deepEqual([renamed.name, renamed.signInUrl, renamed.shared], ['Renamed Paper', `https://myaccount.${HOST}/login`, true]);
  assert.throws(() => service.siteUpdate(paper.id, { signInAddress: 'https://mail.google.com/' }), /email, account, or banking/);

  const other = service.siteAdd({ address: `https://${OTHER_HOST}`, name: 'Other Paper', termsRead: true });
  service.siteSectionAdd(other.id, { address: OTHER_SECTION, name: 'Front' });
  const section = service.siteSectionAdd(paper.id, { address: `https://www.${HOST}/section/sports`, name: 'Sports' }).sections[0];
  pages[`https://www.${HOST}/section/sports`] = sectionPage([`https://www.${HOST}/s1`, `https://www.${HOST}/s2`]);
  pages[`https://www.${HOST}/s1`] = articlePage({ title: 'Unsaved story' });
  pages[`https://www.${HOST}/s2`] = articlePage({ title: 'Saved story' });
  await service.siteCollect(paper.id);
  const savedItem = service.itemList({ sourceId: section.id }).items.find(i => i.title === 'Saved story');
  service.itemUpdate(savedItem.id, { saved: true });

  const preview = service.siteRemovalPreview(paper.id);
  assert.deepEqual([preview.sections, preview.removes, preview.saved, preview.backupFirst], [1, 1, 1, true]);

  // Refuses when removes count is too small.
  await assert.rejects(service.siteRemove(paper.id, 0), /would remove 1/);

  // Simulate Chrome having initialized its profile so clearing the remaining site exercises engine.clear.
  writeFileSync(join(dir, SITE_PROFILE, 'Local State'), '{}');

  // Removing one site while another remains clears only non-colliding hosts via engine.clear and keeps profile folder.
  const removed = await service.siteRemove(paper.id, preview.removes);
  assert.deepEqual([removed.sectionsRemoved, removed.removed, removed.saved, removed.signedOut], [1, 1, 1, true]);
  assert.equal(service.siteList().items.length, 1);
  assert.equal(service.itemList({ saved: true }).total, 1, 'saved item stays');
  assert.equal(existsSync(join(dir, SITE_PROFILE)), true);
  assert.equal(site.cleared.length, 1);
  assert.equal(site.cleared[0].hosts.includes(`www.${HOST}`), true);
  assert.equal(site.cleared[0].hosts.includes(HOST), true, 'bare parent of www. host is cleared when safe');
  assert.equal(site.cleared[0].hosts.includes(`myaccount.${HOST}`), true);
  assert.equal(site.cleared[0].hosts.includes(OTHER_HOST), false);
  assert.equal(readdirSync(join(dir, 'backups')).length >= 1, true, 'backup was made first');

  // Removing the last site deletes chrome-profile directly without calling engine.clear again.
  const lastRemoved = await service.siteRemove(other.id, 0);
  assert.equal(lastRemoved.signedOut, true);
  assert.equal(service.siteList().items.length, 0);
  assert.equal(existsSync(join(dir, SITE_PROFILE)), false, 'last site deletes chrome-profile');
  assert.equal(site.cleared.length, 1, 'did not need to launch Chrome when deleting whole profile');
});

test('HTTP reaches sites only on this computer, with this server run\'s token', async t => {
  const { service, dir, site } = library(t, { [SPORTS]: sectionPage([story(1)]), [story(1)]: articlePage({ title: 'Story one' }) });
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
  const elsewhere = { 'x-forwarded-for': '100.64.0.2', ...otherComputer };
  const add = { address: `https://${HOST}`, name: 'Synthetic Paper', termsRead: true };
  for (const [path, options] of [['/api/v1/sites', {}], ['/api/v1/sites', { method: 'POST', json: add }], ['/api/v1/sites/x', { method: 'PATCH', json: { shared: true } }], ['/api/v1/sites/x/removal', {}], ['/api/v1/sites/x/remove', { method: 'POST', json: { removes: 0 } }], ['/api/v1/sites/x/sections', { method: 'POST', json: { address: SPORTS } }], ['/api/v1/sites/x/sign-in', { method: 'POST', json: {} }], ['/api/v1/sites/x/collect', { method: 'POST', json: {} }]]) {
    const noToken = await call(path, { ...options, token: false });
    assert.deepEqual([noToken.status, noToken.data.code], [403, 'this_computer_only'], `${path} without the token`);
    const away = await call(path, { ...options, headers: elsewhere });
    assert.deepEqual([away.status, away.data.code], [403, 'this_computer_only'], `${path} from a signed-in device`);
  }
  assert.equal(service.siteList().items.length, 0);

  const unread = await call('/api/v1/sites', { method: 'POST', json: { address: `https://${HOST}` } });
  assert.deepEqual([unread.status, unread.data.code, unread.data.field], [400, 'invalid_request', 'termsRead']);
  assert.match(unread.data.error, /responsible for following this site's terms/);
  const created = await call('/api/v1/sites', { method: 'POST', json: add });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal((await call(`/api/v1/sites/${id}/sections`, { method: 'POST', json: { address: SPORTS, name: 'Sports' } })).status, 201);
  assert.equal((await call(`/api/v1/sites/${id}/sections`, { method: 'POST', json: { address: at('/account') } })).status, 400);
  assert.equal((await call('/api/v1/sites/nope/collect', { method: 'POST', json: {} })).status, 404);
  assert.equal((await call(`/api/v1/sites/${id}/collect`, { method: 'POST', json: { extra: 1 } })).status, 400);

  const signIn = await call(`/api/v1/sites/${id}/sign-in`, { method: 'POST', json: {} });
  assert.deepEqual([signIn.status, signIn.data.open, signIn.data.site.id], [200, true, id]);
  const busy = await call(`/api/v1/sites/${id}/collect`, { method: 'POST', json: {} });
  assert.deepEqual([busy.status, busy.data.code], [409, 'busy']);
  site.shown[0].close();
  await new Promise(resolve => setTimeout(resolve, 10));

  const collected = await call(`/api/v1/sites/${id}/collect`, { method: 'POST', json: {} });
  assert.deepEqual([collected.status, collected.data.outcome, collected.data.items[0].inserted, collected.data.run.scope], [200, 'complete', 1, 'site']);
  const listed = await call('/api/v1/sites');
  assert.deepEqual([listed.status, listed.data.browser.installed, listed.data.items[0].sections[0].items, listed.data.collecting, listed.data.signingIn], [200, true, 1, null, null]);
  // PATCH updates site details and sharing on this computer.
  const patched = await call(`/api/v1/sites/${id}`, { method: 'PATCH', json: { name: 'Renamed Paper', shared: true } });
  assert.deepEqual([patched.status, patched.data.name, patched.data.shared], [200, 'Renamed Paper', true]);
  // Syncing a site's section works locally in Phase 2b.
  const viaSync = await call('/api/v1/sync', { method: 'POST', json: { sourceId: listed.data.items[0].sections[0].id } });
  assert.deepEqual([viaSync.status, viaSync.data.items[0].status], [200, 'ok']);
  const viaSources = await call('/api/v1/sources', { method: 'POST', json: { connectorId: 'site', name: 'Sneaky', config: { url: at('/section/world') } } });
  assert.equal(viaSources.status, 400);
  // Without Chrome, signing in says what's missing.
  site.installed = false;
  const missing = await call(`/api/v1/sites/${id}/sign-in`, { method: 'POST', json: {} });
  assert.deepEqual([missing.status, missing.data.code, missing.data.error], [409, 'not_set_up', SITE_WORDS.no_browser]);
  // Removal preview and remove work locally with token.
  site.installed = true;
  const preview = await call(`/api/v1/sites/${id}/removal`);
  assert.deepEqual([preview.status, preview.data.sections, preview.data.removes], [200, 1, 1]);
  const removed = await call(`/api/v1/sites/${id}/remove`, { method: 'POST', json: { removes: preview.data.removes } });
  assert.deepEqual([removed.status, removed.data.removed, removed.data.signedOut], [200, 1, true]);
  assert.equal((await call('/api/v1/sites')).data.items.length, 0);
});

test('a backup holds no profile, and a restored library\'s sites are signed out and unshared', async t => {
  const pages = { [SPORTS]: sectionPage([story(1)]), [story(1)]: articlePage({ title: 'Story one', paid: true }) };
  const { service, dir, rows, added } = library(t, pages);
  const paper = added();
  await service.siteCollect(paper.id);
  assert.equal(service.siteList().items[0].state, 'unchecked');
  // What Chrome would keep there: a cookie file with a session in it.
  const SESSION = 'synthetic-session-cookie-value';
  mkdirSync(join(dir, SITE_PROFILE, 'Default'), { recursive: true });
  writeFileSync(join(dir, SITE_PROFILE, 'Default', 'Cookies'), SESSION);
  // A switch someone turned on, as a later version will let them, so the restore has something to turn off.
  const live = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  live.exec('UPDATE sites SET share_text = 1');
  live.close();
  assert.equal(rows('SELECT share_text FROM sites')[0].share_text, 1);

  const backup = await service.backupCreate();
  assert.deepEqual(readdirSync(join(dir, 'backups')), [backup.name], 'a backup is one file, the library');
  assert.equal(readFileSync(backup.path).includes(SESSION), false);
  const restored = restoreBackup(backup.path, join(dir, 'restored', 'library'));
  assert.deepEqual(readdirSync(restored.dataDir).sort(), ['fn-internet.sqlite']);
  assert.equal(existsSync(join(restored.dataDir, SITE_PROFILE)), false);

  const copy = new InternetService(plainLibrary(restored.dataDir), [createSiteConnector()]);
  t.after(() => { copy.podcasts.close(); copy.close(); });
  const [site] = copy.siteList().items;
  assert.deepEqual([site.host, site.state, site.shared, site.checkedAt, site.sections.length], [HOST, 'needs_sign_in', false, null, 1]);
  assert.equal(copy.itemList({ connectorId: 'site' }).total, 1, 'what was collected is still there to read');
  assert.equal(copy.itemText(copy.itemList({ connectorId: 'site' }).items[0].id).origin, 'site');
  // The library it was made from is as it was.
  assert.equal(service.siteList().items[0].state, 'unchecked');
});
