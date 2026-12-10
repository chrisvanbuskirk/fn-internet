// Home's page: what it may hold, how it's filled, and that nothing but a person's request moves anything once it's placed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { z } from 'zod';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { assign, ATTRIBUTES, checkPage, cleanAssignments, continuingList, CSS_ATTRIBUTE_FUNCTIONS, CSS_ATTRIBUTES, fillPage, HomeRefused, HTML_TAGS, MAX_PAGE_BYTES, MORE_BATCH, MORE_LIMIT, SVG_TAGS } from '../dist/core/home.js';
import { HOME_STARTERS } from '../dist/core/home-starters.js';
import { HomeChoiceError, InternetService } from '../dist/core/service.js';
import { HomeConflict, THEME_STEPS_KEPT } from '../dist/core/store.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { otherDevice } from './fixtures/other-device.mjs';

const refused = (source, pattern) => assert.throws(() => checkPage(source), error => {
  assert.ok(error instanceof HomeRefused, String(error));
  assert.match(error.message, pattern);
  return true;
});
const SLOT = '<article data-slot="lead"><span data-field="source"></span><h1 data-field="title"></h1></article>';

function connector(items = []) {
  // A selection takes a few from each source and one of each address, so each source needs its own.
  const stand = { id: 'rss', name: 'Stand-in', description: 'Offline test data', configSchema: z.strictObject({ n: z.number().optional() }), items, async sync(source) { return { items: stand.items.map(item => ({ ...item, title: `${item.title} from ${source.name}`, url: `${item.url}/${source.id}`, externalId: `${item.externalId}-${source.id}` })) }; } };
  return stand;
}

function library(t, items = []) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-internet-home-')));
  const stand = connector(items);
  const service = new InternetService(dir, [stand]);
  t.after(() => { try { service.close(); } catch { /* A test may have closed it. */ } rmSync(dir, { recursive: true, force: true }); });
  return { service, dir, stand };
}

const article = (n, extra = {}) => ({ externalId: `a${n}`, url: `https://example.com/${n}`, title: `Story ${n}`, summary: `Summary ${n}`, kind: 'article', publishedAt: new Date(Date.now() - n * 60_000).toISOString(), ...extra });

async function filled(t, count = 8) {
  const made = library(t, Array.from({ length: count }, (_, index) => article(index + 1)));
  const sources = Array.from({ length: 8 }, (_, index) => made.service.sourceAdd({ connectorId: 'rss', name: `Example ${index}`, config: { n: index }, weight: 5 }));
  for (const source of sources) await made.service.sync(source.id);
  // The first refresh pinned today's selection to the first source, so choose it again now that there's more.
  made.service.dailyEdition({ rebuild: true });
  return { ...made, source: sources[0] };
}

const texts = nodes => nodes.flatMap(node => typeof node === 'string' ? [node] : texts(node.c ?? []));
const elements = nodes => nodes.flatMap(node => typeof node === 'string' ? [] : [node, ...elements(node.c ?? [])]);

test('the frame\'s script and the core hold the same lists', () => {
  const script = readFileSync(new URL('../src-tauri/stage/stage.js', import.meta.url), 'utf8');
  const listed = name => {
    const body = script.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`))?.[1];
    assert.ok(body, name);
    return new Set([...body.matchAll(/'([^']+)'/g)].map(match => match[1]));
  };
  assert.deepEqual(listed('HTML_TAGS'), HTML_TAGS);
  assert.deepEqual(listed('SVG_TAGS'), SVG_TAGS);
  assert.deepEqual(listed('CSS_ATTRIBUTES'), CSS_ATTRIBUTES);
  assert.deepEqual(listed('CSS_ATTRIBUTE_FUNCTIONS'), CSS_ATTRIBUTE_FUNCTIONS);
  assert.deepEqual(listed('ATTRIBUTES'), ATTRIBUTES);
});

test('a page can only use what the frame will build', () => {
  for (const [source, pattern] of [
    ['<script>1</script>', /<script>/],
    ['<SCRIPT>1</SCRIPT>', /<script>/],
    ['<link rel="dns-prefetch" href="https://example.com">', /<link>/],
    ['<iframe src="https://example.com"></iframe>', /<iframe>/],
    ['<object data="x"></object>', /<object>/],
    ['<embed src="x">', /<embed>/],
    ['<form action="x"></form>', /<form>/],
    ['<input name="q">', /<input>/],
    ['<video src="x"></video>', /<video>/],
    ['<a href="https://example.com">x</a>', /<a>/],
    ['<base href="https://example.com">', /<base>/],
    ['<meta http-equiv="refresh" content="0">', /<meta>/],
    ['<div onclick="x()"></div>', /onclick/],
    ['<div style="background:red"></div>', /style/],
    ['<img src="https://example.com/a.png">', /src/],
    ['<div data-read="true"></div>', /data-read/],
    ['<svg><image href="x"></image></svg>', /<image>/],
    ['<svg><use href="#x"></use></svg>', /<use>/],
    ['<svg><script>1</script></svg>', /<script>/],
    ['<svg><foreignObject><div></div></foreignObject></svg>', /foreignobject/],
    ['<svg><animate attributeName="href"></animate></svg>', /<animate>/],
    ['<svg><rect fill="url(https://example.com/a)"></rect></svg>', /address/],
    ['<template><div></div></template>', /template/],
    ['<h1 data-field="title"></h1>', /data-field only works/],
    ['<button data-action="save">Save</button>', /data-action only works/],
    [`<div>${'<div>'.repeat(40)}</div>`, /nest/],
  ]) refused(source, pattern);
});

test('a stylesheet can\'t name an address, however it\'s written', () => {
  for (const [css, pattern] of [
    ['a{background:url(https://example.com/a)}', /url\(\)/],
    ['a{background:u\\72l(https://example.com/a)}', /could not be read|can't use/],
    ['@import "https://example.com/a.css";', /@import/],
    ['@font-face{font-family:x;src:local(x)}', /@font-face/],
    ['a{background:image-set("x" 1x)}', /image-set/],
    ['a{--x:url(https://example.com/a)}', /url\(\)/],
    ['a{content:attr(title)}', /attr\(\)/],
  ]) refused(`<style>${css}</style>`, pattern);
  const { css } = checkPage('<style>:root{--a:#000}@media (min-width:600px){a{color:var(--a);grid-template-columns:repeat(2,minmax(0,1fr))}}@container (min-width:1px){b{top:0;&:hover{left:0}}}@keyframes s{to{opacity:0}}</style>');
  assert.match(css, /minmax/);
  assert.match(css, /@keyframes/);
});

test('every item has to say who it\'s from', () => {
  refused('<article data-slot="lead"><h1 data-field="title"></h1></article>', /has to show its source/);
  refused('<article data-item="abc"><h1 data-field="title"></h1></article>', /has to show its source/);
  refused('<section data-list="today"><template><h1 data-field="title"></h1></template></section>', /has to show its source/);
  assert.ok(checkPage(SLOT));
});

test('a page is limited in size and in how many items it can show', () => {
  refused(`<p>${'x'.repeat(MAX_PAGE_BYTES)}</p>`, /KB/);
  const list = limit => `<section data-list="today" data-limit="${limit}"><template><p data-field="source"></p></template></section>`;
  refused(list(21), /whole number/);
  refused(list(20) + list(20) + SLOT, /up to 40 items/);
  assert.ok(checkPage(list(20) + list(20)));
  refused(`${SLOT}${SLOT}`, /two slots/);
  refused(`<article data-slot="a" data-from="everything"><p data-field="source"></p></article>`, /no list called/);
  refused(`<article data-slot="a"><article data-slot="b"><p data-field="source"></p></article></article>`, /inside another/);
  refused(`<article data-slot="a"><p data-field="source">words</p></article>`, /must be empty/);
});

test('the themes pass the check, and hold no addresses', () => {
  assert.equal(HOME_STARTERS.length, 10);
  assert.equal(new Set(HOME_STARTERS.map(starter => starter.id)).size, 10);
  for (const starter of HOME_STARTERS) {
    const page = checkPage(starter.source);
    assert.ok(page.scopes.length > 0, starter.id);
    assert.ok(Buffer.byteLength(starter.source) < MAX_PAGE_BYTES);
    assert.doesNotMatch(starter.source, /https?:/);
  }
});

test('what a stranger wrote stays text, and sensitive things stay out', () => {
  const page = checkPage('<article data-slot="a" data-open><span data-field="source"></span><h1 data-field="title"></h1><p data-field="summary"></p><img data-field="image" alt=""></article><article data-slot="b"><span data-field="source"></span><h1 data-field="title"></h1><img data-field="image" alt=""></article><article data-slot="c"><span data-field="source"></span><h1 data-field="title"></h1><img data-field="image" alt=""></article>');
  const base = { connectorId: 'mastodon', sourceId: 's', sourceName: 'Source', fetchedAt: new Date().toISOString(), read: false, saved: false, kind: 'post', url: 'https://example.com/secret-address', externalId: 'x', imageUrl: 'https://example.com/picture.png' };
  const items = new Map([
    ['1', { ...base, id: '1', title: '<img src=x onerror=alert(1)>', summary: '<script>alert(1)</script>' }],
    ['2', { ...base, id: '2', title: 'Covered words', summary: 'Covered words', post: { text: 'Covered words', links: [], media: [], warning: 'A warning' } }],
    ['3', { ...base, id: '3', title: 'Open words', summary: 'Open words', post: { text: 'Open words', links: [], media: [], sensitive: true } }],
  ]);
  const { tree, shown } = fillPage(page, { 'slot:a|today::': ['1'], 'slot:b|today::': ['2'], 'slot:c|today::': ['3'] }, items);
  assert.deepEqual(shown, ['1', '2', '3']);
  const words = texts(tree).join(' ');
  assert.match(words, /<script>alert\(1\)<\/script>/, 'as text');
  assert.ok(!elements(tree).some(node => ['script'].includes(node.t)));
  assert.doesNotMatch(words, /Covered words/);
  assert.match(words, /Content warning/);
  assert.match(words, /Open words/);
  assert.match(words, /Sensitive media/);
  assert.doesNotMatch(JSON.stringify(tree), /example\.com/, 'no address reaches the page');
  assert.equal(elements(tree).filter(node => node.t === 'img').length, 1, 'only the item with nothing to hide has a picture');
});

test('filling keeps what\'s stored, skips what\'s gone, and takes each item once', () => {
  const page = checkPage(`${SLOT}<article data-slot="b"><span data-field="source"></span></article><section data-list="today" data-limit="2"><template><p data-field="source"></p></template></section>`);
  const live = new Set(['1', '2', '3', '4', '5']);
  const first = assign(page, {}, id => live.has(id), () => ['1', '2', '3', '4', '5']);
  assert.deepEqual(first.assignments, { 'slot:lead|today::': ['1'], 'slot:b|today::': ['2'], 'list:0|today::': ['3', '4'] });
  assert.equal(first.changed, true);
  const again = assign(page, first.assignments, id => live.has(id), () => ['5', '4', '3', '2', '1']);
  assert.deepEqual(again.assignments, first.assignments, 'a new order changes nothing already placed');
  assert.equal(again.changed, false);
  live.delete('1');
  const after = assign(page, first.assignments, id => live.has(id), () => ['1', '2', '3', '4', '5']);
  assert.deepEqual(after.assignments, { 'slot:lead|today::': ['5'], 'slot:b|today::': ['2'], 'list:0|today::': ['3', '4'] }, 'the next unused item takes its place, and others stay');
});

test('reads, saves, and refreshes never move a stored fill', async t => {
  const { service, source, stand } = await filled(t);
  const first = service.homeRead();
  assert.equal(first.chosen, false, 'nothing has been chosen, so the app does not open to it');
  assert.equal(first.version, 0);
  assert.equal(first.label, 'Front page');
  assert.ok(first.items.length >= 15);
  assert.deepEqual(service.homeRead().tree, first.tree);
  service.itemUpdate(first.items[0].id, { saved: true });
  service.itemUpdate(first.items[1].id, { read: true });
  stand.items = [article(1000, { publishedAt: new Date().toISOString(), title: 'Brand new' })];
  await service.sync(source.id);
  const later = service.homeRead();
  assert.deepEqual(later.items.map(item => item.id), first.items.map(item => item.id));
  assert.equal(later.items[0].saved, true, 'a mark changes, and nothing moves');
  assert.equal(later.items[1].read, true);
  assert.doesNotMatch(JSON.stringify(later.tree), /Brand new/);
});

test('a saved item says so when the page opens', async t => {
  const { service } = await filled(t, 2);
  const { items } = service.homeRead();
  service.itemUpdate(items[0].id, { saved: true });
  const buttons = elements(service.homeRead().tree).filter(node => node.a?.['data-action'] === 'save');
  assert.deepEqual(buttons[0].c, ['Saved']);
  assert.equal(buttons[0].a['aria-pressed'], 'true');
});

test('a removed item leaves its place to the next one', async t => {
  const { service } = await filled(t);
  const first = service.homeRead();
  const lead = first.items[0].id;
  await service.itemRemove(lead);
  const next = service.homeRead();
  assert.ok(!next.items.some(item => item.id === lead));
  assert.deepEqual(next.items.slice(1).map(item => item.id).filter(id => first.items.some(item => item.id === id)).length > 0, true);
});

test('a live list follows the library, and a kept one doesn\'t', async t => {
  const { service, source, stand } = await filled(t, 3);
  const live = '<section data-list="latest:rss" data-limit="2" data-live><template><article><p data-field="source"></p><h2 data-field="title"></h2></article></template></section>';
  service.homePublish({ source: live });
  const before = texts(service.homeRead().tree).join(' ');
  stand.items = [article(1000, { publishedAt: new Date().toISOString(), title: 'Brand new' })];
  await service.sync(source.id);
  assert.doesNotMatch(before, /Brand new/);
  assert.match(texts(service.homeRead().tree).join(' '), /Brand new/);
});

test('versions, undo, and a change someone else got to first', async t => {
  const { service, dir } = await filled(t);
  assert.throws(() => service.homeUndo(), HomeChoiceError);
  const front = service.homeUse({ starter: 'front' });
  assert.equal(front.chosen, true);
  assert.equal(front.canUndo, true);
  const schedule = service.homeUse({ starter: 'schedule' });
  assert.equal(schedule.label, 'Schedule');
  assert.equal(service.homeUndo().label, 'Front page');
  assert.equal(service.homeUse({ version: schedule.version }).label, 'Schedule');
  // Choosing themes isn't history: only what's showing is listed, so a reader can tell where they are.
  assert.deepEqual(service.homeVersions().items.map(item => [item.label, item.current]), [['Schedule', true]]);
  assert.throws(() => service.homeUse({ starter: 'nothing' }), HomeChoiceError);
  assert.throws(() => service.homeUse({ version: 999 }), HomeChoiceError);
  assert.throws(() => service.homePublish({ source: SLOT, basedOn: front.version }), HomeConflict);
  assert.throws(() => service.homePublish({ source: '<script>1</script>' }), HomeRefused);
  assert.equal(service.homeVersions().items.length, 1, 'nothing refused is stored');
  assert.equal(service.homeUndo().version, front.version, 'Undo goes back to where they were when they picked a version');
  assert.equal(service.homeUndo().chosen, false, 'back to where it started');
  assert.ok(dir);
});

test('the list holds the pages someone wrote, named by whose they are and the theme they began as', async t => {
  const { service } = await filled(t);
  service.homeUse({ starter: 'cards' });
  const agents = service.homePublish({ source: `${SLOT}<p>one</p>`, author: 'agent' });
  const again = service.homePublish({ source: `${SLOT}<p>two</p>`, author: 'agent' });
  service.homeUse({ starter: 'magazine' });
  const mine = service.homePublish({ source: `${SLOT}<p>three</p>`, author: 'person' });
  const named = service.homePublish({ source: `${SLOT}<p>four</p>`, author: 'person', label: 'Evening news' });
  service.homeUse({ starter: 'front' });
  assert.deepEqual(service.homeVersions().items.map(item => [item.name, item.current]), [
    ['Front page', true],
    ['Evening news', false],
    ['Your Magazine', false],
    ['The agent\'s Cards', false],
    ['The agent\'s Cards', false],
  ], 'the theme showing, then every written page, and no other theme choice');
  assert.deepEqual(service.homeVersions().items.slice(1).map(item => item.id), [named.version, mine.version, again.version, agents.version]);

  // Going back to one shows it, and it's the one marked.
  assert.equal(service.homeUse({ version: agents.version }).label, 'The agent\'s Cards');
  assert.equal(service.homeVersions().items.filter(item => item.current).length, 1);
  assert.equal(service.homeVersions().items.find(item => item.current).name, 'The agent\'s Cards');
  assert.ok(!service.homeVersions().items.some(item => item.author === 'starter'), 'with a written page showing, no theme is listed at all');
  assert.equal(service.homeVersions().items.length, 4, 'going back to a page copies it forward, and it is still listed once');
  // A page made from a written one began as the same theme.
  service.homePublish({ source: `${SLOT}<p>five</p>`, author: 'person' });
  assert.equal(service.homeVersions().items[0].name, 'Your Cards');
});

test('choosing the theme already showing adds nothing, and switching themes never pushes out a written page', async t => {
  const { service } = await filled(t);
  const first = service.homeUse({ starter: 'cards' });
  assert.equal(service.homeUse({ starter: 'cards' }).version, first.version, 'the same theme again is the same version');
  const written = service.homePublish({ source: `${SLOT}<p>kept</p>`, author: 'agent' });
  for (let round = 0; round < 40; round += 1) for (const starter of ['front', 'schedule', 'magazine']) service.homeUse({ starter });
  assert.ok(service.homeVersions().items.some(item => item.id === written.version), 'a hundred and twenty theme choices later, the page is still there');
  assert.equal(service.homeUse({ version: written.version }).author, 'agent');
  // Undo still steps back through the last few choices.
  service.homeUse({ starter: 'front' });
  service.homeUse({ starter: 'schedule' });
  assert.equal(service.homeUndo().label, 'Front page');
  assert.ok(service.store.homeVersions('home').filter(row => row.author === 'starter').length <= THEME_STEPS_KEPT + 2, 'old theme choices don\'t pile up');
});

test('only so many versions are kept, without losing what Undo needs', async t => {
  const { service } = await filled(t, 2);
  let last;
  for (let index = 0; index < 55; index += 1) last = service.homePublish({ source: `${SLOT}<p>${index}</p>` });
  const { items } = service.homeVersions();
  assert.ok(items.length <= 52);
  assert.equal(items[0].id, last.version);
  assert.equal(service.homeUndo().version, items[1].id);
});

test('a row is never trusted: a tampered page shows Today and says why', async t => {
  const { service, dir } = await filled(t, 2);
  service.homePublish({ source: SLOT });
  service.close();
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.prepare('UPDATE home_versions SET source = ?').run('<link rel="preconnect" href="https://example.com"><script>1</script>');
  db.close();
  const reopened = new InternetService(dir, [connector()]);
  try {
    const view = reopened.homeRead();
    assert.deepEqual(view.tree, []);
    assert.match(view.problem, /<link>/);
    assert.equal(reopened.homeUndo().chosen, false, 'and it can still be undone');
  } finally {
    reopened.close();
  }
});

test('a draw that never finished, or hid a source, is remembered until the page changes', async t => {
  const { service } = await filled(t, 2);
  const { version } = service.homeUse({ starter: 'front' });
  service.homeRenderReport({ version, state: 'started' });
  assert.equal(service.homeRead().unfinished, true);
  service.homeRenderReport({ version, state: 'finished' });
  assert.equal(service.homeRead().unfinished, false);
  service.homeRenderReport({ version, state: 'refused', reason: 'hidden-source' });
  const view = service.homeRead();
  assert.match(view.problem, /hid where an item came from/);
  assert.deepEqual(view.tree, []);
  service.homeRenderReport({ version: version + 100, state: 'started' });
  assert.equal(service.homeRead().unfinished, false, 'a report about another version changes nothing');
  service.homeUse({ starter: 'schedule' });
  assert.equal(service.homeRead().problem, null);
});

test('a theme can be looked at with today\'s items, and looking changes nothing', async t => {
  const { service } = await filled(t, 6);
  for (const starter of HOME_STARTERS) {
    const preview = service.homePreview({ starter: starter.id });
    assert.ok(preview.css.length > 0, starter.id);
    // This library has no pictures, and that theme only shows items with one.
    if (starter.id !== 'pictures') assert.ok(preview.items.length > 0, `${starter.id} shows something`);
    assert.doesNotMatch(JSON.stringify(preview.tree), /https?:/, starter.id);
  }
  const home = service.homeRead();
  assert.equal(home.chosen, false, 'nothing was chosen');
  assert.equal(service.homeVersions().items.length, 0);
  assert.throws(() => service.homePreview({ starter: 'nothing' }), HomeChoiceError);
  assert.throws(() => service.homePreview({ starter: 'front', extra: 1 }));
  // Home's own places are still where it put them.
  service.homeUse({ starter: 'front' });
  const before = service.homeRead().items.map(item => item.id);
  service.homePreview({ starter: 'magazine' });
  assert.deepEqual(service.homeRead().items.map(item => item.id), before);
});

test('a page that froze the window isn\'t opened again, and Undo gets away from it', async t => {
  const { service } = await filled(t, 2);
  const { version } = service.homeUse({ starter: 'front' });
  service.homeRenderReport({ version, state: 'refused', reason: 'froze' });
  const view = service.homeRead();
  assert.match(view.problem, /froze the window/);
  assert.deepEqual(view.tree, [], 'nothing goes to the frame');
  assert.equal(view.canUndo, true);
  assert.equal(service.homeUndo().problem, null);
});

test('refill picks today again, for Home and Today alike', async t => {
  const { service } = await filled(t, 8);
  const first = service.homeRead();
  for (const item of first.items) service.itemUpdate(item.id, { read: true });
  const again = service.homeRefill();
  assert.ok(!again.items.some(item => first.items.some(earlier => earlier.id === item.id)), 'read items leave a new selection');
  assert.deepEqual(new Set(again.items.map(item => item.id)), new Set(service.dailyEdition().items.map(item => item.id).filter(id => again.items.some(item => item.id === id))));
});

test('the API serves Home to anyone admitted, and only this computer or an approving device can change it', async t => {
  const { service } = await filled(t, 3);
  const server = createWebServer(service, { tailscaleOrigin: 'https://studio.example.ts.net:8444' });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, headers = {}) => fetch(`${base}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1', ...headers }, body: JSON.stringify(body) });
  const tailnet = { host: 'studio.example.ts.net:8444', 'x-forwarded-host': 'studio.example.ts.net:8444', 'x-forwarded-for': '100.64.0.2' };
  // Two devices the owner signed in: one allowed to read, one allowed to change the library too.
  const reader = await otherDevice(service, ['library.read']);
  const writer = await otherDevice(service, ['library.read', 'library.write']);

  const view = await (await fetch(`${base}/api/v1/home`)).json();
  assert.equal(view.pageId, 'home');
  assert.doesNotMatch(JSON.stringify(view), /example\.com/, 'a page\'s data has no addresses');
  // A page holds no addresses, so a window asks for the whole item when someone opens one.
  const opened = await (await fetch(`${base}/api/v1/items/${encodeURIComponent(view.items[0].id)}`)).json();
  assert.equal(opened.id, view.items[0].id);
  assert.match(opened.url, /^https:\/\/example\.com\//);
  assert.equal((await fetch(`${base}/api/v1/items/nothing`)).status, 404);
  assert.equal((await post('/home/use', { starter: 'schedule' })).status, 200);
  assert.equal((await (await fetch(`${base}/api/v1/home/versions`)).json()).items.length, 1);
  assert.equal((await post('/home/use', { starter: 'nothing' })).status, 400);
  assert.equal((await post('/home/use', {})).status, 400);
  const preview = await fetch(`${base}/api/v1/home/preview?starter=cards`);
  assert.equal(preview.status, 200);
  assert.ok((await preview.json()).tree.length > 0);
  assert.equal((await fetch(`${base}/api/v1/home/preview?starter=nothing`)).status, 404);
  assert.equal((await fetch(`${base}/api/v1/home/preview?starter=cards&x=1`)).status, 400);
  assert.equal((await fetch(`${base}/api/v1/home/preview?starter=cards`, { headers: { ...tailnet, ...reader } })).status, 200, 'a device allowed to read can read it, like the page');
  assert.equal((await fetch(`${base}/api/v1/home/preview?starter=cards`, { headers: tailnet })).status, 401, 'and one that hasn\'t signed in can\'t');
  assert.equal((await fetch(`${base}/api/v1/home`, { headers: tailnet })).status, 401);
  assert.equal((await post('/home/render-report', { version: 1, state: 'started' })).status, 200);
  assert.equal((await post('/home/render-report', { version: 1, state: 'finished', extra: true })).status, 400);
  assert.equal((await post('/home/refill', {})).status, 200);
  assert.equal((await post('/home/undo', {})).status, 200);
  assert.equal((await post('/home/undo', {})).status, 400, 'nothing left to undo');
  assert.equal((await fetch(`${base}/api/v1/home`, { method: 'POST' })).status, 405);
  // Without a token, the tailnet gets nothing. A device allowed only to read can't change Home, and one allowed to
  // change the library can. The request is refused before its body counts.
  assert.equal((await post('/home/undo', {}, { 'x-forwarded-for': '100.64.0.2' })).status, 401);
  assert.equal((await post('/home/use', { starter: 'front' }, { 'tailscale-user-login': 'someone@example.com' })).status, 401);
  assert.equal((await post('/home/undo', {}, { ...tailnet, ...reader })).status, 403);
  assert.equal((await post('/home/use', { starter: 'front' }, { ...tailnet, ...reader })).status, 403);
  assert.equal((await post('/home/use', { starter: 'front' }, { ...tailnet, ...writer })).status, 200);
});

test('an address that can\'t be read is a bad request, and not a failure', async t => {
  const { service } = await filled(t, 1);
  const server = createWebServer(service, {});
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => closeWebServer(server));
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/items/%E0%A4%A`)).status, 400);
});

test('58 KB that would make 26 million elements is refused quickly, and doesn\'t take the server down', () => {
  const open = n => Array.from({ length: n }, (_, index) => `<i x${index}>`).join('');
  const attacks = {
    'the page that crashed it': `<p>${open(3000)}</p>${'<p>x'.repeat(8500)}`,
    'smaller, with fewer tags than the element limit': `<p>${open(1500)}</p>${'<p>x'.repeat(3000)}`,
    'one long attribute, repeated by the parser': `<p><i title="${'x'.repeat(40_000)}"></p>${'<p>x'.repeat(4000)}`,
    'every attribute on every copy': `<i ${Array.from({ length: 3000 }, (_, index) => `data-a${index}`).join(' ')}>${'<p>x'.repeat(3000)}`,
    'nesting it all': '<div>'.repeat(11_000),
  };
  for (const [name, page] of Object.entries(attacks)) {
    assert.ok(Buffer.byteLength(page) <= MAX_PAGE_BYTES, `${name}: ${Buffer.byteLength(page)}`);
    const started = Date.now();
    assert.throws(() => checkPage(page), HomeRefused, name);
    assert.ok(Date.now() - started < 3_000, `${name} took ${Date.now() - started} ms`);
  }
});

test('a stylesheet nested past what anything can walk is refused, and doesn\'t throw something else', () => {
  refused(`<style>${'@media (min-width:1px){'.repeat(2000)}a{top:0}${'}'.repeat(2000)}</style>`, /nest/);
  refused(`<style>a{width:${'calc('.repeat(8000)}1px${')'.repeat(8000)}}</style>`, /nest/);
  refused(`<style>${'a{'.repeat(20_000)}</style>`, /nest/);
  assert.equal(checkPage(`<style>${'@media (min-width:1px){'.repeat(5)}a{top:0}${'}'.repeat(5)}</style>`).scopes.length, 0);
});

test('attributes a browser reads as CSS can\'t name an address, however it\'s spelled', () => {
  for (const value of ["image-set('http://example.com/a' 1x)", "-webkit-image-set('http://example.com/a' 1x)", 'u\\72l(http://example.com/a)', '\\75rl(http://example.com/a)', 'URL(http://example.com/a)', "url('http://example.com/a')", 'path("M0 0L9 9")', 'cross-fade(a,b)', 'var(--x)/**/image-set(a)', 'x(y)']) {
    for (const name of ['mask', 'clip-path', 'fill']) refused(`<svg><rect ${name}="${value.replaceAll('"', '&quot;')}"></rect></svg>`, /attribute can only hold plain values/);
  }
  for (const page of ['<svg><rect fill="url(#a)" stroke="currentColor" mask="url(#m)" clip-path="url(\'#c\')"></rect></svg>', '<svg><g transform="rotate(10 5 5) translate(1,2)" fill="rgb(1 2 3 / 50%)" stroke="color-mix(in srgb, red, blue)"></g></svg>', '<svg><text font-family="Archivo, serif" font-size="calc(1px + 2px)">Hi</text></svg>']) {
    assert.equal(checkPage(page).nodes.length, 1, page);
  }
});

test('a page chooses names, and none of them reach what objects inherit', () => {
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    refused(`<section data-list="latest:${name}"><template><article><span data-field="source"></span></article></template></section>`, /no list called/);
    refused(`<article data-slot="a" data-from="today:${name}"><span data-field="source"></span></article>`, /no list called/);
  }
});

test('no stylesheet can select the frame\'s own parts', () => {
  for (const selector of ['head', 'style', 'head style:last-of-type', 'title', 'SCRIPT', 'head,head style:last-of-type']) refused(`<style>${selector}{display:block}</style>`, /can't select/);
});

test('a source has to be somewhere it\'ll show', () => {
  const needs = /has to show its source/;
  refused('<article data-slot="a"><div data-if="image"><span data-field="source"></span></div></article>', needs);
  refused('<article data-slot="a"><span data-field="source" hidden></span></article>', needs);
  refused('<article data-slot="a"><div hidden><span data-field="source"></span></div></article>', needs);
  refused('<article data-slot="a"><details><span data-field="source"></span></details></article>', needs);
  assert.ok(checkPage('<article data-slot="a"><details open><span data-field="source"></span></details></article>'));
  refused('<section data-list="today"><template><p data-field="source"></p><h2 data-field="title"></h2></template></section>', needs);
  assert.ok(checkPage('<section data-list="today"><template><p data-field="source"></p><p data-field="source"></p></template></section>'));
  const noText = /holds text/;
  refused('<article data-slot="a"><hr data-field="source"></article>', noText);
  refused('<article data-slot="a"><svg><rect data-field="source"></rect></svg><span data-field="source"></span></article>', noText);
  refused('<article data-slot="a"><svg><text data-field="source"></text></svg></article>', noText);
  assert.ok(checkPage('<article data-slot="a"><span data-field="source"></span><svg><text data-field="title"></text></svg></article>'));
});

test('a post quoting a warned one stays covered', () => {
  const page = checkPage('<article data-slot="a"><span data-field="source"></span><h1 data-field="title"></h1><img data-field="image" alt=""></article>');
  const base = { connectorId: 'mastodon', sourceId: 's', sourceName: 'Source', fetchedAt: new Date().toISOString(), read: false, saved: false, kind: 'post', url: 'https://example.com/p', externalId: 'x', imageUrl: 'https://example.com/a.png', id: '1', title: 'Quote words', summary: 'Quote words' };
  const fill = quote => fillPage(page, { 'slot:a|today::': ['1'] }, new Map([['1', { ...base, post: { text: 'Quote words', links: [], media: [], quote: { author: { name: 'Someone' }, text: 'Covered', links: [], media: [], ...quote } } }]])).tree;
  const warned = fill({ warning: 'A warning' });
  assert.doesNotMatch(texts(warned).join(' '), /Quote words/);
  assert.match(texts(warned).join(' '), /Content warning/);
  const sensitive = fill({ sensitive: true });
  assert.match(texts(sensitive).join(' '), /Sensitive media/);
  assert.ok(!elements(sensitive).some(node => node.t === 'img'));
  assert.match(texts(fill({})).join(' '), /Quote words/);
});

test('changing what a place holds during the day changes what it shows', async t => {
  const { service } = await filled(t, 6);
  service.homePublish({ source: SLOT });
  const before = service.homeRead().items[0].id;
  const other = service.itemList({ limit: 40 }).items.find(item => item.id !== before);
  service.itemUpdate(other.id, { saved: true });
  service.homePublish({ source: SLOT.replace('data-slot="lead"', 'data-slot="lead" data-from="saved"') });
  assert.deepEqual(service.homeRead().items.map(item => item.id), [other.id]);
  service.homePublish({ source: SLOT });
  assert.deepEqual(service.homeRead().items.map(item => item.id), [before], 'and the same place from the same list keeps its item');
});

test('a tampered fill is ignored, and never stops the page', async t => {
  assert.deepEqual(cleanAssignments(5), {});
  assert.deepEqual(cleanAssignments(['a']), {});
  assert.deepEqual(cleanAssignments({ 'list:0': 5, 'slot:a': ['x', 1, null], __proto__: ['y'] }), { 'slot:a': ['x'] });
  const { service, dir } = await filled(t, 3);
  service.homePublish({ source: `${SLOT}<section data-list="today"><template><article><span data-field="source"></span></article></template></section>` });
  const { date, items } = service.homeRead();
  assert.ok(items.length);
  service.close();
  for (const row of ['{"list:0|today::":5,"slot:lead|today::":[1,{"a":2}]}', 'not json', '5', 'null', '[1,2]']) {
    const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
    db.prepare('UPDATE home_fills SET assignments = ? WHERE date = ?').run(row, date);
    db.close();
    const reopened = new InternetService(dir, [connector()]);
    const view = reopened.homeRead();
    assert.equal(view.problem, null, row);
    assert.ok(view.items.length, row);
    reopened.close();
  }
  t.after(() => {});
});

test('the CLI goes through the same check', async t => {
  const { dir, service } = await filled(t, 2);
  service.close();
  const page = join(dir, 'page.html');
  writeFileSync(page, `${SLOT}<style>h1{color:red}</style>`);
  const made = await runCli(['home', 'publish', '--file', page, '--label', 'Mine', '--data-dir', dir]);
  assert.equal(made.label, 'Mine');
  assert.equal(made.author, 'person');
  writeFileSync(page, '<script>1</script>');
  await assert.rejects(runCli(['home', 'publish', '--file', page, '--data-dir', dir]), /<script>/);
  assert.equal((await runCli(['home', 'versions', '--data-dir', dir])).items.length, 1);
  assert.equal((await runCli(['home', 'use', '--starter', 'sections', '--data-dir', dir])).label, 'Sections');
  assert.equal((await runCli(['home', 'undo', '--data-dir', dir])).label, 'Mine');
  assert.equal((await runCli(['home', 'show', '--data-dir', dir])).label, 'Mine');
  assert.ok((await runCli(['home', 'refill', '--data-dir', dir])).date);
});

// A library with enough sources that a page which keeps going has somewhere to go.
async function many(t, sources = 24, each = 8) {
  const made = library(t, Array.from({ length: each }, (_, index) => article(index + 1)));
  const list = Array.from({ length: sources }, (_, index) => made.service.sourceAdd({ connectorId: 'rss', name: `Example ${index}`, config: { n: index }, weight: 5 }));
  for (const source of list) await made.service.sync(source.id);
  made.service.dailyEdition({ rebuild: true });
  return { ...made, sources: list };
}
const KEEPS_GOING = (list = 'today', limit = 10) => `<section data-list="${list}" data-limit="${limit}" data-more><template><article data-open><span data-field="source"></span><h2 data-field="title"></h2></article></template></section><footer>End</footer>`;
const ids = batch => batch.items.map(item => item.id);

test('one list can keep going as it\'s scrolled, and nothing else can claim to', () => {
  const page = checkPage(KEEPS_GOING());
  assert.equal(continuingList(page)?.more, true);
  assert.equal(continuingList(checkPage(KEEPS_GOING().replace(' data-more', ''))), undefined);
  // Anywhere but a list it's a data attribute like any other, so a page that already used it isn't refused.
  assert.equal(continuingList(checkPage(`<div data-more>${SLOT}</div>`)), undefined);
  refused(`${KEEPS_GOING()}${KEEPS_GOING('latest')}`, /Only one list can have data-more/);
  refused(KEEPS_GOING().replace('data-more', 'data-more data-live'), /data-more and data-live/);
  refused(KEEPS_GOING().replace('data-more', 'data-continues'), /data-continues attribute/);
  refused(`<div data-continues>${SLOT}</div>`, /data-continues attribute/);
});

test('what a list added as it was scrolled keeps its place, and the page\'s own places don\'t take from it', () => {
  const page = checkPage(KEEPS_GOING('today', 2));
  const key = 'list:0|today::';
  const live = new Set(['1', '2', '3', '4', '5', '6']);
  const stored = { [key]: ['1', '2'], [`more:${key}`]: ['3', 'gone', '4'] };
  live.delete('1');
  const { assignments, changed } = assign(page, stored, id => live.has(id), () => ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(assignments[key], ['2', '5'], 'the gap takes the next item that isn\'t already further down');
  assert.deepEqual(assignments[`more:${key}`], ['3', 'gone', '4'], 'what\'s gone keeps its position, because the window asks by position');
  assert.equal(changed, true);
  assert.deepEqual(cleanAssignments({ [`more:${key}`]: Array.from({ length: 300 }, (_, n) => String(n)) })[`more:${key}`].length, MORE_LIMIT);
});

test('a page that keeps going adds the rest of today, then the same ranking, and keeps it for the day', async t => {
  const { service, sources, stand } = await many(t);
  const published = service.homePublish({ source: KEEPS_GOING() });
  assert.equal(published.more, true);
  assert.ok(elements(published.tree).some(node => node.a?.['data-continues'] === 'true'));
  const { version, date } = published;
  const today = service.dailyEdition().items.map(item => item.id);
  const first = service.homeMore({ version, date, after: 0 });
  assert.equal(first.stale, false);
  assert.equal(first.items.length, MORE_BATCH);
  assert.equal(first.next, MORE_BATCH);
  assert.equal(first.last, false);
  assert.deepEqual(ids(first).slice(0, 10), today.slice(10, 20), 'what\'s left of today comes first');
  assert.ok(!ids(first).some(id => published.items.some(item => item.id === id)), 'nothing on the page again');
  assert.ok(elements(first.tree).every(node => node.t !== 'footer'), 'only the list\'s template, never the rest of the page');
  assert.ok(texts(first.tree).length > 0);

  // Reading, reloading, and a refresh change none of it.
  service.itemUpdate(ids(first)[3], { read: true });
  stand.items = [article(1000, { publishedAt: new Date().toISOString(), title: 'Brand new' }), ...stand.items];
  await service.sync(sources[0].id);
  assert.deepEqual(service.homeRead().items.map(item => item.id), published.items.map(item => item.id));
  const again = service.homeMore({ version, date, after: 0 });
  assert.deepEqual(ids(again), ids(first));
  assert.equal(again.items[3].read, true, 'a read item stays where it was, marked');

  // On to the end, with nothing twice.
  const seen = [...published.items.map(item => item.id), ...ids(first)];
  let batch = first;
  for (let turns = 0; !batch.last && turns < 10; turns += 1) {
    batch = service.homeMore({ version, date, after: batch.next });
    assert.equal(batch.stale, false);
    seen.push(...ids(batch));
  }
  assert.equal(batch.last, true);
  assert.equal(new Set(seen).size, seen.length, 'nothing shows twice');
  assert.ok(batch.next <= MORE_LIMIT);
  const after = batch.next;
  assert.deepEqual(service.homeMore({ version, date, after }), { stale: false, tree: [], items: [], next: after, last: true });
});

test('a list from latest stops at the day\'s limit', async t => {
  const { service } = await many(t, 24, 8);
  const { version, date } = service.homePublish({ source: KEEPS_GOING('latest') });
  let batch = { next: 0, last: false };
  const seen = [];
  while (!batch.last) {
    batch = service.homeMore({ version, date, after: batch.next });
    seen.push(...ids(batch));
  }
  assert.equal(seen.length, MORE_LIMIT);
  assert.equal(batch.next, MORE_LIMIT);
  assert.throws(() => service.homeMore({ version, date, after: MORE_LIMIT + 1 }), z.ZodError);
});

test('more for a version or day that isn\'t in force says so, and a refill starts it again', async t => {
  const { service } = await many(t);
  const { version, date } = service.homePublish({ source: KEEPS_GOING() });
  const first = service.homeMore({ version, date, after: 0 });
  assert.deepEqual(service.homeMore({ version: version + 1, date, after: 0 }), { stale: true });
  assert.deepEqual(service.homeMore({ version, date: '2001-01-01', after: 0 }), { stale: true });
  assert.deepEqual(service.homeMore({ version, date, after: first.next + 1 }), { stale: true }, 'a window that\'s ahead of what\'s kept is behind a refill');
  service.homeRefill();
  assert.deepEqual(service.homeMore({ version, date, after: first.next }), { stale: true });
  assert.equal(service.homeMore({ version, date, after: 0 }).stale, false);
  // Sections is the one theme that doesn't keep going, because its lists follow the library as it changes.
  service.homeUse({ starter: 'sections' });
  assert.deepEqual(service.homeMore({ version, date, after: 0 }), { stale: true }, 'another version is in force');
  const sections = service.homeRead();
  assert.equal(sections.more, false);
  assert.deepEqual(service.homeMore({ version: sections.version, date, after: 0 }), { stale: false, tree: [], items: [], next: 0, last: true });
});

test('a gone item keeps its place in what was added, and a preview never keeps going', async t => {
  const { service } = await many(t);
  const { version, date } = service.homePublish({ source: KEEPS_GOING() });
  const first = service.homeMore({ version, date, after: 0 });
  await service.itemRemove(ids(first)[0]);
  const again = service.homeMore({ version, date, after: 0 });
  assert.deepEqual(ids(again), ids(first).slice(1));
  assert.equal(again.next, first.next, 'the next batch starts where it did');
  const preview = service.homePreview({ starter: 'long-list' });
  assert.ok(!elements(preview.tree).some(node => 'data-continues' in (node.a ?? {})));
  assert.equal('more' in preview, false);
  assert.ok(HOME_STARTERS.some(starter => starter.id === 'long-list' && continuingList(checkPage(starter.source))));
  // Every theme keeps going as it's scrolled, except the one whose lists are live.
  assert.deepEqual(HOME_STARTERS.filter(starter => !continuingList(checkPage(starter.source))).map(starter => starter.id), ['sections']);
});

test('the API reads more like it reads the page', async t => {
  const { service } = await many(t, 12, 4);
  const { version, date } = service.homePublish({ source: KEEPS_GOING() });
  const server = createWebServer(service, { tailscaleOrigin: 'https://studio.example.ts.net:8444' });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/home/more`;
  const tailnet = { host: 'studio.example.ts.net:8444', 'x-forwarded-host': 'studio.example.ts.net:8444', 'x-forwarded-for': '100.64.0.2' };
  const signedIn = await otherDevice(service, ['library.read']);
  const asked = await fetch(`${base}?version=${version}&date=${date}&after=0`);
  assert.equal(asked.status, 200);
  const batch = await asked.json();
  assert.equal(batch.stale, false);
  assert.doesNotMatch(JSON.stringify(batch), /example\.com/, 'no addresses, as on the page');
  assert.equal((await fetch(`${base}?version=${version}&date=${date}&after=0`, { headers: { ...tailnet, ...signedIn } })).status, 200);
  assert.equal((await fetch(`${base}?version=${version}&date=${date}&after=0`, { headers: tailnet })).status, 401);
  for (const wrong of [`?version=${version}&date=${date}`, `?version=x&date=${date}&after=0`, `?version=${version}&date=${date}&after=101`, `?version=${version}&date=${date}&after=0&more=1`, `?version=${version}&date=nope&after=0`]) {
    assert.equal((await fetch(`${base}${wrong}`)).status, 400, wrong);
  }
  assert.equal((await fetch(`${base}?version=${version}&date=${date}&after=0`, { method: 'POST', headers: { 'x-fn-internet': '1' } })).status, 405);
});

test('every theme that keeps going really gets more when it is asked', async t => {
  const made = library(t, Array.from({ length: 8 }, (_, index) => article(index + 1, { imageUrl: `https://example.com/picture-${index}.jpg` })));
  const list = Array.from({ length: 24 }, (_, index) => made.service.sourceAdd({ connectorId: 'rss', name: `Example ${index}`, config: { n: index }, weight: 5 }));
  for (const source of list) await made.service.sync(source.id);
  made.service.dailyEdition({ rebuild: true });
  const { service } = made;
  const got = {};
  for (const starter of HOME_STARTERS) {
    service.homeUse({ starter: starter.id });
    const view = service.homeRead();
    const batch = service.homeMore({ version: view.version, date: view.date, after: 0 });
    got[starter.id] = { more: view.more, stale: batch.stale, items: batch.items?.length ?? null, last: batch.last ?? null };
  }
  for (const [id, result] of Object.entries(got)) {
    if (id === 'sections') { assert.equal(result.more, false); continue; }
    assert.equal(result.more, true, id);
    assert.equal(result.stale, false, id);
    assert.ok(result.items > 0, `${id} got nothing more`);
  }
});

test('a theme chosen before it changed shows as it ships now, and a page someone wrote stays as written', async t => {
  const { service } = await many(t);
  const schedule = HOME_STARTERS.find(starter => starter.id === 'schedule');
  // What an earlier version of the app stored when Schedule was chosen: the theme as it was then, which stopped at 20.
  const old = schedule.source.replace(' data-more', '').replace('.board{', '.board{outline:0;');
  assert.notEqual(old, schedule.source);
  const stale = service.store.homeAdd('home', { source: old, author: 'starter', label: 'Schedule', basedOn: service.store.homePage('home').currentVersion, afterReading: false, keep: 20 });
  const view = service.homeRead();
  assert.equal(view.version, stale.id);
  assert.equal(view.more, true, 'it keeps going, as the theme does now');
  assert.ok(!view.css.includes('outline:0'), 'and looks as the theme does now');
  assert.ok(service.homeMore({ version: view.version, date: view.date, after: 0 }).items.length > 0);
  assert.equal(service.homeSource().source, schedule.source, 'the agent changes the theme that shows, not the old copy');

  // Going back to that version from the list of versions brings the theme, not its old text.
  service.homeUse({ starter: 'front' });
  const back = service.homeUse({ version: stale.id });
  assert.equal(back.label, 'Schedule');
  assert.equal(back.more, true);
  assert.equal(service.store.homeVersion('home', back.version).source, schedule.source);

  // A page a person wrote is theirs, even if it's named after a theme.
  const own = service.homePublish({ source: old, basedOn: back.version, author: 'person' });
  assert.equal(service.homeRead().version, own.version);
  assert.equal(service.homeRead().more, false);
  assert.ok(service.homeRead().css.includes('outline:0'));
});

test('a list that keeps going is there even when the lists before it took all of today', async t => {
  const { service } = await many(t);
  service.homeUse({ starter: 'cards' });
  const view = service.homeRead();
  assert.equal(view.more, true);
  const lists = elements(view.tree).filter(node => node.a?.['data-from']);
  assert.equal(lists.length, 2);
  assert.equal(lists[1].a['data-continues'], 'true');
  assert.deepEqual(lists[1].c, [], 'empty until scrolling adds to it');
  // A list that doesn't keep going still leaves nothing behind when it's empty.
  const page = `<section data-list="today" data-limit="20"><template><article data-open><span data-field="source"></span><h2 data-field="title"></h2></article></template></section><section class="none" data-list="today" data-limit="5"><h2>More</h2><template><article data-open><span data-field="source"></span><h2 data-field="title"></h2></article></template></section>`;
  service.homePublish({ source: page, basedOn: view.version, author: 'person' });
  assert.equal(elements(service.homeRead().tree).filter(node => node.a?.['data-from']).length, 1);
});
