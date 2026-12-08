import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { articleText, stopsEarly } from '../dist/connectors/markup.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { restoreBackup } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { MAX_ITEM_TEXT } from '../dist/core/types.js';
import { otherDevice } from './fixtures/other-device.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

// An item's whole text, kept beside it. Everything here is made up, and nothing reaches a network.

const DAY = 86_400_000;
const SUMMARY = 'The harbor master kept a ledger.';
// "zeppelin" is only ever in the whole text, so finding it anywhere else means the text got out.
const WHOLE = `${SUMMARY}\nIts last page mentions a zeppelin.`;
const SECRET = /zeppelin/;

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-item-text-'))));
  const start = Date.parse('2026-11-20T12:00:00.000Z');
  const clock = { now: start };
  const feeds = {};
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: feeds[source.name] ?? [] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const add = name => service.sourceAdd({ connectorId: 'rss', name, config: { key: name } });
  const item = (id, days = 1, extra = {}) => ({ externalId: id, url: `https://example.com/${id}`, title: id, kind: 'article', summary: SUMMARY, publishedAt: new Date(start - days * DAY).toISOString(), ...extra });
  const called = title => service.itemList({ limit: 100 }).items.find(entry => entry.title === title);
  /** Read through a connection of its own, so this sees what is on disk and not what the service remembers. */
  const stored = sql => { const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'), { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  return { dir, service, clock, feeds, add, item, called, stored };
}

test('whole text is kept beside its item, and read one item at a time', async t => {
  const { service, feeds, add, item, called } = library(t);
  const start = service.changes().cursor;
  add('Site');
  feeds.Site = [item('whole', 1, { text: WHOLE }), item('short', 2)];
  await service.sync();

  const whole = called('whole');
  assert.equal(whole.hasText, true);
  assert.equal('hasText' in called('short'), false, 'an item with only a summary says nothing');
  assert.equal('text' in whole, false, 'the text is never part of an item');
  const text = service.itemText(whole.id);
  assert.deepEqual({ ...text, keptAt: null }, { itemId: whole.id, text: WHOLE, truncated: false, whole: false, origin: 'feed', keptAt: null });
  assert.equal('textWhole' in whole, false, 'text nobody vouched for isn\'t called the whole article');
  assert.ok(!Number.isNaN(Date.parse(text.keptAt)));
  assert.equal(service.itemText(called('short').id), null);
  assert.throws(() => service.itemText('nope'), /Item not found/);

  // Lists, Today, Home, the library's status, and what a phone keeps up with all carry the summary and never the text.
  service.dailyEdition();
  const changes = service.changes({ since: start, limit: 500 });
  const everywhere = { list: service.itemList({ limit: 100 }), searched: service.itemList({ query: 'ledger', limit: 100 }), one: service.itemRead(whole.id),
    edition: service.edition({ limit: 20 }), today: service.todayRead(), daily: service.dailyEdition(), home: service.homeRead(), status: service.status(), changes };
  for (const [name, value] of Object.entries(everywhere)) assert.doesNotMatch(JSON.stringify(value), SECRET, name);
  assert.match(JSON.stringify(everywhere.list), /harbor master/, 'the summary is still there');
  assert.equal(service.itemList({ query: 'zeppelin', limit: 100 }).total, 1, 'the person\'s item search uses the full-text index');
  assert.doesNotMatch(JSON.stringify(service.itemList({ query: 'zeppelin', limit: 100 })), SECRET, 'finding it by whole text still never returns the text');
  assert.equal(service.itemList({ query: 'zeppelin', limit: 100 }, undefined, { summariesOnly: true }).total, 0, 'a program\'s list search never matches words that are only in whole text');
  assert.equal(changes.items.find(entry => entry.id === whole.id).hasText, true, 'a phone learns it has text to ask for');
});

test('a refresh writes text only when it changed, and a feed that drops it takes nothing away', async t => {
  const { service, clock, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [item('whole', 1, { text: WHOLE })];
  await service.sync();
  const { id } = called('whole');
  const first = service.itemText(id);
  const cursor = service.changes().cursor;

  clock.now += DAY;
  await service.sync();
  assert.deepEqual(service.itemText(id), first, 'the same text is left exactly as it was');
  assert.deepEqual(service.changes({ since: cursor }).items, [], 'and nothing changed for a phone to read again');

  feeds.Site = [item('whole', 1, { text: `${WHOLE}\nA correction was added.` })];
  await service.sync();
  const changed = service.itemText(id);
  assert.match(changed.text, /A correction was added\.$/);
  assert.ok(changed.keptAt > first.keptAt, 'when it was kept moves with it');
  assert.deepEqual(service.changes({ since: cursor }).items.map(entry => entry.id), [id], 'new text moves its item in the change sequence');

  // The feed stops carrying the article, as feeds do once it is old. What the library kept stays.
  feeds.Site = [item('whole', 1)];
  await service.sync();
  assert.deepEqual(service.itemText(id), changed);
  assert.equal(called('whole').hasText, true);
});

test('text longer than the library keeps is cut there, and says so', async t => {
  const { service, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [
    item('long', 1, { text: 'word '.repeat(MAX_ITEM_TEXT / 5 + 100) }),
    item('cut-by-feed', 2, { text: WHOLE, textTruncated: true }),
    item('blank', 3, { text: ' \n ' }),
    item('not-text', 4, { text: 42 }),
  ];
  await service.sync();
  const long = service.itemText(called('long').id);
  assert.equal(long.text.length <= MAX_ITEM_TEXT, true);
  assert.equal(long.truncated, true);
  assert.equal(service.itemText(called('cut-by-feed').id).truncated, true, 'the feed\'s own word that there was more is kept');
  assert.equal(service.itemText(called('blank').id), null, 'nothing but spaces is nothing');
  assert.equal(service.itemText(called('not-text').id), null, 'and only text is text');
});

test('text is the whole article only on its connector\'s word, and a later read can take that back', async t => {
  const { service, clock, feeds, add, item, called, stored } = library(t);
  add('Site');
  feeds.Site = [
    item('sure', 1, { text: WHOLE, textWhole: true }),
    item('unsure', 2, { text: WHOLE }),
    item('cut', 3, { text: WHOLE, textWhole: true, textTruncated: true }),
    item('too-long', 4, { text: 'word '.repeat(MAX_ITEM_TEXT / 5 + 100), textWhole: true }),
    item('not-a-yes', 5, { text: WHOLE, textWhole: 'yes' }),
  ];
  await service.sync();
  const whole = title => service.itemText(called(title).id).whole;
  assert.deepEqual(['sure', 'unsure', 'cut', 'too-long', 'not-a-yes'].map(whole), [true, false, false, false, false], 'text that was cut is never whole, whatever a connector says');
  assert.equal(called('sure').textWhole, true);
  for (const title of ['unsure', 'cut', 'too-long', 'not-a-yes']) {
    assert.equal(called(title).hasText, true, title);
    assert.equal('textWhole' in called(title), false, title);
    assert.equal(called(title).textTruncated, ['cut', 'too-long'].includes(title) ? true : undefined, `${title}: an item says its text was cut, as the text does`);
  }
  assert.equal('textTruncated' in called('sure'), false);
  assert.equal(service.itemRead(called('sure').id).textWhole, true);

  // The feed stops saying so, with the same words. Only the mark changes, and a phone hears of that one item.
  const { id } = called('sure');
  const before = service.itemText(id);
  const cursor = service.changes().cursor;
  clock.now += DAY;
  feeds.Site[0] = item('sure', 1, { text: WHOLE });
  await service.sync();
  assert.deepEqual({ ...service.itemText(id), keptAt: null }, { ...before, whole: false, keptAt: null });
  assert.deepEqual(service.changes({ since: cursor }).items.map(entry => [entry.id, entry.hasText, entry.textWhole]), [[id, true, undefined]]);
  // And says so again.
  feeds.Site[0] = item('sure', 1, { text: WHOLE, textWhole: true });
  await service.sync();
  assert.equal(service.itemText(id).whole, true);
  assert.equal(service.changes({ since: cursor }).items.find(entry => entry.id === id).textWhole, true);
  assert.equal(stored('SELECT COUNT(*) AS n FROM item_texts WHERE whole = 1 AND truncated = 1')[0].n, 0);
});

test('text goes with its item: one removed, a source removed, and a limit. A saved item keeps its text', async t => {
  const { service, feeds, add, item, called, stored } = library(t);
  const site = add('Site');
  const other = add('Other');
  feeds.Site = [item('new', 1, { text: WHOLE }), item('old', 40, { text: WHOLE }), item('old-saved', 41, { text: WHOLE }), item('gone', 2, { text: WHOLE })];
  feeds.Other = [item('other', 3, { text: WHOLE }), item('other-saved', 4, { text: WHOLE })];
  await service.sync();
  service.itemUpdate(called('old-saved').id, { saved: true });
  service.itemUpdate(called('other-saved').id, { saved: true });
  const texts = () => stored('SELECT i.title FROM item_texts t JOIN items i ON i.id = t.item_id ORDER BY i.title').map(row => row.title);
  assert.deepEqual(texts(), ['gone', 'new', 'old', 'old-saved', 'other', 'other-saved']);

  await service.itemRemove(called('gone').id);
  assert.deepEqual(texts(), ['new', 'old', 'old-saved', 'other', 'other-saved'], 'one item removed takes its text');

  const limit = { scope: 'source', sourceId: site.id, keep: 30 };
  assert.equal(service.retentionPreview(limit).removes, 1);
  await service.retentionSet(limit, 1);
  assert.deepEqual(texts(), ['new', 'old-saved', 'other', 'other-saved'], 'a limit takes the text of what it removes, and a saved item keeps its own');

  const { removes } = service.sourceRemovalPreview(other.id);
  await service.sourceRemove(other.id, removes);
  assert.deepEqual(texts(), ['new', 'old-saved', 'other-saved'], 'a removed source keeps what was saved, text and all');
  assert.equal(service.itemText(called('other-saved').id).text, WHOLE);

  // No text is left behind without its item, and none of this came back on a refresh.
  assert.equal(stored('SELECT COUNT(*) AS n FROM item_texts WHERE item_id NOT IN (SELECT id FROM items)')[0].n, 0);
  assert.deepEqual(stored('PRAGMA foreign_key_check'), []);
  assert.equal(stored('PRAGMA integrity_check')[0].integrity_check, 'ok');
  await service.sync();
  assert.deepEqual(texts(), ['new', 'old-saved', 'other-saved']);
});

test('nothing is removed until someone chooses a limit, however old the text', async t => {
  const { service, clock, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [item('ancient', 4000, { text: WHOLE })];
  await service.sync();
  clock.now += 5000 * DAY;
  assert.deepEqual((await service.refresh()).retention, { removed: 0, compacted: false });
  assert.equal(service.itemText(called('ancient').id).text, WHOLE);
});

test('the search index holds whole text in place of the summary, and research quotes the passage', async t => {
  const { dir, service, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [item('whole', 1, { text: `${SUMMARY}\n${'Filler about tides. '.repeat(120)}\nIts last page mentions a zeppelin over the breakwater.` }), item('short', 2, { summary: 'Only a summary about gulls.' })];
  await service.sync();
  const { id } = called('whole');

  const found = service.libraryResearch({ query: 'zeppelin breakwater' });
  assert.deepEqual(found.passages.map(passage => passage.itemId), [id]);
  assert.match(found.passages[0].text, /mentions a zeppelin over the breakwater/, 'the passage is the part that holds the words');
  assert.ok(found.passages[0].text.length <= 620, 'and no more than a passage');
  assert.equal(service.libraryResearch({ query: 'gulls' }).passages[0].itemId, called('short').id, 'an item with only a summary is still found by it');

  // A program is never shown the text, and never finds an item by words that are only in it.
  const program = service.libraryResearch({ query: 'zeppelin breakwater' }, { summariesOnly: true });
  assert.deepEqual([program.passages, program.matched.items], [[], 0]);
  const bySummary = service.libraryResearch({ query: 'ledger' }, { summariesOnly: true });
  assert.deepEqual(bySummary.passages.map(passage => passage.itemId), [id]);
  assert.doesNotMatch(JSON.stringify(bySummary), SECRET);

  // A new title is indexed with the text, not with the summary the item also has.
  feeds.Site = [item('whole', 1, { title: 'Renamed', text: service.itemText(id).text })];
  await service.sync();
  assert.equal(service.libraryResearch({ query: 'zeppelin' }).passages[0].title, 'Renamed');
  assert.equal(service.libraryResearch({ query: 'renamed' }).passages[0].itemId, id);

  // If the text goes and the item stays, the index goes back to the summary. Nothing in the app does this yet, so it
  // is done here the way a later version would, through the library's own triggers.
  const cursor = service.changes().cursor;
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('DELETE FROM item_texts WHERE item_id = ?').run(id);
  db.close();
  assert.deepEqual(service.libraryResearch({ query: 'zeppelin' }).passages, []);
  assert.equal(service.libraryResearch({ query: 'ledger' }).passages[0].itemId, id);
  assert.equal(service.itemRead(id).hasText, undefined);
  assert.deepEqual(service.changes({ since: cursor }).items.map(entry => entry.id), [id], 'and a phone learns the text went');
});

test('a backup holds whole text and says so, and a restored copy still has it', async t => {
  const { dir, service, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [item('whole', 1, { text: WHOLE }), item('short', 2)];
  await service.sync();
  const { id } = called('whole');
  const backup = await service.backupCreate();
  assert.deepEqual([backup.counts.items, backup.counts.texts], [2, 1]);
  const restored = restoreBackup(backup.path, join(dir, 'restored'));
  assert.equal(restored.counts.texts, 1);
  const copy = new InternetService(restored.dataDir, []);
  try {
    assert.equal(copy.itemText(id).text, WHOLE);
    assert.equal(copy.libraryResearch({ query: 'zeppelin' }).passages[0].itemId, id, 'and its index still finds it');
  } finally { copy.close(); }
});

test('how much is stored counts the text', async t => {
  const { service, feeds, add, item } = library(t);
  const source = add('Site');
  feeds.Site = [item('short', 2)];
  await service.sync();
  const before = service.store.itemTotals({ sourceId: source.id }).bytes;
  feeds.Site = [item('short', 2, { text: WHOLE })];
  await service.sync();
  assert.equal(service.store.itemTotals({ sourceId: source.id }).bytes, before + Buffer.byteLength(WHOLE));
});

test('over HTTP, a device allowed to read the library gets one item\'s text, and nobody else does', async t => {
  const { service, feeds, add, item, called } = library(t);
  add('Site');
  feeds.Site = [item('whole', 1, { text: WHOLE }), item('short', 2)];
  await service.sync();
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  const ask = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const body = Buffer.concat(chunks).toString(); resolve({ status: response.statusCode, body, json: body ? JSON.parse(body) : null }); });
    });
    request.on('error', reject);
    request.end();
  });
  const elsewhere = { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2' };
  const path = `/api/v1/items/${called('whole').id}/text`;

  const here = await ask(path);
  assert.equal(here.status, 200);
  assert.deepEqual(here.json, service.itemText(called('whole').id));
  assert.equal((await ask(path, elsewhere)).status, 401, 'being on the tailnet opens nothing');
  const reader = await ask(path, { ...elsewhere, ...await otherDevice(service, ['library.read']) });
  assert.deepEqual([reader.status, reader.json.text], [200, WHOLE]);
  assert.equal((await ask(path, { ...elsewhere, ...await otherDevice(service, ['agent']) })).status, 403, 'the agent\'s scope alone doesn\'t read the library');

  const none = await ask(`/api/v1/items/${called('short').id}/text`);
  assert.deepEqual([none.status, none.json.code], [404, 'not_found']);
  assert.match(none.json.error, /holds no text for this item/);
  assert.equal((await ask('/api/v1/items/nope/text')).status, 404);
  assert.equal((await ask(`${path}?part=2`)).status, 400, 'it takes no query');
  assert.equal((await ask(path, { 'content-type': 'application/json', 'x-fn-internet': '1' }, 'POST')).status, 405);
  // The lists a client pages through never carry it.
  for (const list of ['/api/v1/items?limit=50', `/api/v1/items/${called('whole').id}`, '/api/v1/edition']) assert.doesNotMatch((await ask(list)).body, SECRET, list);
});

const ADDRESS = 'https://news.testsite.org/feed.xml';
const SOURCE = { id: 'feed', connectorId: 'rss', name: 'Feed', config: { url: ADDRESS }, enabled: true, weight: 1, cursor: null };
/** What the real feed reader, in its own process, makes of a feed. */
async function read(body) {
  const connector = createRssConnector(async url => ({ status: 200, url, body }));
  return (await connector.sync(SOURCE, { signal: AbortSignal.timeout(60_000), credential: () => undefined })).items;
}
const rss = items => `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>News</title>${items}</channel></rss>`;
const entry = (id, inner) => `<item><title>${id}</title><link>https://news.testsite.org/${id}</link><guid>${id}</guid>${inner}</item>`;

test('a feed\'s content:encoded is kept whole, as plain text with its paragraphs', async () => {
  const article = `<h2>A heading</h2><p>First paragraph, with a <a href="https://tracker.testsite.org/x">link</a> and <em>emphasis</em>.</p>
    <script>steal()</script><style>p { color: red }</style><!-- a comment --><img src="https://news.testsite.org/a.png" alt="skipped">
    <p>Second &amp; last paragraph.<br>After a break.</p><ul><li>One</li><li>Two</li></ul>`;
  const items = await read(rss([
    entry('whole', `<description>A teaser.</description><content:encoded><![CDATA[${article}]]></content:encoded>`),
    entry('teaser', '<description>Only a short teaser.</description>'),
    entry('twice', `<content:encoded><![CDATA[&lt;p&gt;Escaped once more.&lt;/p&gt;&lt;p&gt;Still two paragraphs.&lt;/p&gt;]]></content:encoded>`),
    entry('long-description', `<description><![CDATA[<p>${'Long teaser. '.repeat(120)}</p><p>The end of it.</p>]]></description>`),
  ].join('')));
  const by = Object.fromEntries(items.map(item => [item.title, item]));

  assert.deepEqual(by.whole.text.split('\n'), ['A heading', 'First paragraph, with a link and emphasis.', 'Second & last paragraph.', 'After a break.', 'One', 'Two']);
  assert.equal('textTruncated' in by.whole, false);
  assert.equal(by.whole.textWhole, true, 'content:encoded that ends like an article is the whole article');
  assert.equal(by.twice.textWhole, true);
  assert.equal('textWhole' in by['long-description'], false, 'a description is kept, and never called the whole article');
  assert.doesNotMatch(by.whole.text, /[<>]|steal|color: red|a comment|tracker|skipped/, 'no markup, script, style, comment, or address survives');
  assert.ok(by.whole.summary.length <= 1_000 && by.whole.summary.startsWith('A heading First paragraph'), 'the summary is what it always was');
  assert.equal('text' in by.teaser, false, 'a feed that gives no more than the summary adds nothing');
  assert.deepEqual(by.twice.text.split('\n'), ['Escaped once more.', 'Still two paragraphs.'], 'markup a feed escaped twice still breaks where its paragraphs do');
  assert.equal(by['long-description'].summary.length, 1_000);
  assert.ok(by['long-description'].text.length > 1_500 && by['long-description'].text.endsWith('\nThe end of it.'), 'a long description is the article, when that is where the feed puts it');

  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Notes</title>
    <entry><title>atom</title><id>urn:a</id><link href="https://news.testsite.org/atom"/><updated>2026-11-01T00:00:00Z</updated>
    <summary>A short summary.</summary><content type="html">&lt;p&gt;An Atom entry's content.&lt;/p&gt;&lt;p&gt;In two paragraphs.&lt;/p&gt;</content></entry></feed>`;
  const [entryRead] = await read(atom);
  assert.deepEqual(entryRead.text.split('\n'), ['An Atom entry\'s content.', 'In two paragraphs.']);
  assert.equal(entryRead.textWhole, true, 'an Atom entry\'s content is where a whole article goes');
});

const paragraphs = (count, last = '') => `${Array.from({ length: count }, (_, index) => `<p>Paragraph ${index + 1} of the article, long enough to say something about tide tables and the people who keep them.</p>`).join('')}${last}`;

test('a feed\'s text is called the whole article only when that is clear', async () => {
  const items = await read(rss([
    // A feed that only teases: a short description, and nothing else.
    entry('excerpt-only', '<description>The harbor master kept a ledger. Read more on our site.</description>'),
    // A full-text feed: the excerpt in the description, the article in content:encoded.
    entry('full-text', `<description>Paragraph 1 of the article […]</description><content:encoded><![CDATA[${paragraphs(14)}]]></content:encoded>`),
    // A description long enough to keep. It might be the article, and it might be three teaser paragraphs.
    entry('long-description', `<description><![CDATA[${paragraphs(14)}]]></description>`),
    // content:encoded that holds an excerpt, as WordPress writes one, and as sites that link to the rest do.
    entry('ellipsis', `<content:encoded><![CDATA[${paragraphs(13, '<p>The last of it trails off [&hellip;]</p>')}]]></content:encoded>`),
    entry('three-dots', `<content:encoded><![CDATA[${paragraphs(13, '<p>The last of it trails off...</p>')}]]></content:encoded>`),
    entry('link-line', `<content:encoded><![CDATA[${paragraphs(14, '<p><a href="https://news.testsite.org/link-line">Continue reading on News »</a></p>')}]]></content:encoded>`),
    entry('link-after-dots', `<content:encoded><![CDATA[${paragraphs(13, '<p>The last of it trails off… <a href="https://news.testsite.org/x">Read more</a></p>')}]]></content:encoded>`),
    entry('excerpt-with-footer', `<content:encoded><![CDATA[${paragraphs(13, '<p>The last of it trails off [&#8230;]</p><p>The post <a href="https://news.testsite.org/x">excerpt-with-footer</a> appeared first on <a href="https://news.testsite.org">News</a>.</p>')}]]></content:encoded>`),
    // The same footer after a whole article says nothing about it.
    entry('whole-with-footer', `<content:encoded><![CDATA[${paragraphs(14, '<p>The post <a href="https://news.testsite.org/x">whole-with-footer</a> appeared first on <a href="https://news.testsite.org">News</a>.</p>')}]]></content:encoded>`),
    // A whole article can hold the words an excerpt ends on, as long as it doesn't end on them.
    entry('says-read-more', `<content:encoded><![CDATA[<p>You can read more about tide tables in the appendix…</p>${paragraphs(14)}]]></content:encoded>`),
    entry('cut', `<content:encoded><![CDATA[${'<p>Twenty characters..</p>'.repeat(6_000)}]]></content:encoded>`),
  ].join('')));
  const by = Object.fromEntries(items.map(item => [item.title, item]));
  const kinds = Object.fromEntries(Object.entries(by).map(([title, item]) => [title, item.text === undefined ? 'none' : item.textWhole ? 'whole' : item.textTruncated ? 'cut' : 'carried']));
  assert.deepEqual(kinds, {
    'excerpt-only': 'none', 'full-text': 'whole', 'long-description': 'carried',
    ellipsis: 'carried', 'three-dots': 'carried', 'link-line': 'carried', 'link-after-dots': 'carried', 'excerpt-with-footer': 'carried',
    'whole-with-footer': 'whole', 'says-read-more': 'whole', cut: 'cut',
  });
  // What isn't surely whole is still kept, all of it, so it can be read and searched.
  assert.equal(by['long-description'].text.split('\n').length, 14);
  assert.match(by.ellipsis.text, /trails off \[…\]$/);

  const atom = entries => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Notes</title>${entries}</feed>`;
  const atomEntry = (id, inner) => `<entry><title>${id}</title><id>urn:${id}</id><link href="https://news.testsite.org/${id}"/><updated>2026-11-01T00:00:00Z</updated>${inner}</entry>`;
  const escaped = html => html.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const fromAtom = Object.fromEntries((await read(atom([
    atomEntry('content', `<summary>A short summary.</summary><content type="html">${escaped(paragraphs(14))}</content>`),
    atomEntry('summary-only', '<summary>Only a short summary of the article.</summary>'),
    atomEntry('content-excerpt', `<content type="html">${escaped(paragraphs(13, '<p>The last of it trails off… <a href="https://news.testsite.org/x">Keep reading</a></p>'))}</content>`),
  ].join('')))).map(item => [item.title, item]));
  assert.equal(fromAtom.content.textWhole, true);
  assert.equal('text' in fromAtom['summary-only'], false);
  assert.equal(fromAtom['content-excerpt'].text.split('\n').length, 14);
  assert.equal('textWhole' in fromAtom['content-excerpt'], false);
});

test('an ending that reads like an excerpt\'s is told from one that doesn\'t', () => {
  const body = 'A first paragraph about tide tables.\nA second about the people who keep them.';
  const stops = ['…', '...', ' […]', ' [...]', ' (more…)', '… »', '\nRead more', '\nContinue reading →', '\nRead the full story at News', '\nMore »', '… Read More',
    ' [...] Continue reading', '…\nThe post A title appeared first on News.', '\nKeep reading\nThe post A title appeared first on News.'];
  for (const end of stops) assert.equal(stopsEarly(`${body}${end}`), true, JSON.stringify(end));
  const whole = ['', '.', '\nThe end.', '\nThe post A title appeared first on News.', '\nShe spread more jam on the bread onward.', '\nThreadmore is a town.',
    '\nIf you want to read more about tide tables, the harbor office keeps every one printed since the pier was rebuilt after the storm.',
    '\nIt trails off… and then it picks up again and ends properly.'];
  for (const end of whole) assert.equal(stopsEarly(`${body}${end}`), false, JSON.stringify(end));
  assert.equal(stopsEarly(''), true, 'nothing at all isn\'t a whole article');
  assert.equal(stopsEarly('The post A title appeared first on News.'), true, 'and neither is a footer alone');
  // Only the end is read, however much comes before it.
  const started = performance.now();
  assert.equal(stopsEarly(`${'more » … read more '.repeat(1_600_000)}\nThe end.`), false);
  assert.equal(stopsEarly('read more… '.repeat(2_900_000)), true);
  assert.ok(performance.now() - started < 2_000, `took ${Math.round(performance.now() - started)} ms`);
});

test('an article longer than the library keeps is cut, and a podcast\'s notes stay its notes', async () => {
  const [long] = await read(rss(entry('long', `<content:encoded><![CDATA[${'<p>Twenty characters..</p>'.repeat(6_000)}]]></content:encoded>`)));
  assert.equal(long.textTruncated, true);
  assert.ok(long.text.length <= MAX_ITEM_TEXT && long.text.length > MAX_ITEM_TEXT - 30, `kept ${long.text.length}`);

  const show = createRssConnector(async url => ({ status: 200, url, body: rss(entry('episode', `<enclosure url="https://news.testsite.org/a.mp3" type="audio/mpeg" length="1"/><content:encoded><![CDATA[<p>${'Show notes. '.repeat(200)}</p><p>More.</p>]]></content:encoded>`)) }), { allowAudioEnclosureLinks: true });
  const [episode] = (await show.sync(SOURCE, { signal: AbortSignal.timeout(60_000), credential: () => undefined })).items;
  assert.equal('text' in episode, false);
  assert.match(episode.podcast.notes, /^Show notes\./);
});

test('article text is what the markup says, and nothing else', () => {
  const text = (html, limit = 1_000) => articleText(html, limit);
  assert.deepEqual(text('<p>One</p><p>Two</p>'), { text: 'One\nTwo', truncated: false });
  assert.deepEqual(text('Plain words, no markup.'), { text: 'Plain words, no markup.', truncated: false });
  assert.deepEqual(text('<DIV>Upper</DIV><P CLASS="x">case</P>'), { text: 'Upper\ncase', truncated: false });
  assert.deepEqual(text('a<br/>b<br >c'), { text: 'a\nb\nc', truncated: false });
  assert.deepEqual(text('<p>Seen</p><script>hidden()</script><p>Also seen</p><style>.x{}</style>'), { text: 'Seen\nAlso seen', truncated: false });
  assert.deepEqual(text('<p>Seen</p><script>never closes <p>hidden'), { text: 'Seen', truncated: false }, 'an unclosed script hides the rest, as it does in a browser');
  assert.deepEqual(text('<p>Kept</p><form>hidden</form><svg><text>hidden</text></svg><button>hidden</button>'), { text: 'Kept', truncated: false });
  assert.deepEqual(text('<p>Uses &lt;b&gt; tags &amp; &quot;quotes&quot;</p>'), { text: 'Uses tags & "quotes"', truncated: false }, 'entities can spell out markup, which goes too');
  assert.deepEqual(text('<p>Left‮right\u0007</p>'), { text: 'Leftright', truncated: false }, 'no controls that reorder or ring');
  assert.deepEqual(text('<p>abcdef</p><p>ghijkl</p>', 9), { text: 'abcdef\ngh', truncated: true });
  assert.deepEqual(text('<p>abcdef</p><p></p>  ', 6), { text: 'abcdef', truncated: false }, 'empty paragraphs after the last word are not more');
  assert.deepEqual(text(42), { text: '', truncated: false });
  assert.deepEqual(text(undefined), { text: '', truncated: false });
  assert.equal(text('<p>One</p>\n\n<p>Two</p>').text.includes('\n\n'), false, 'no empty lines');
});
