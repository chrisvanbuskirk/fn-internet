import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFeedReader, readFeed, stopFeedReads } from '../dist/connectors/feed-reader.js';
import { htmlArtwork, imageUrl } from '../dist/connectors/images.js';
import { articleText, attributes, firstTitle, tagsNamed, withoutScripts, withoutTags } from '../dist/connectors/markup.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { plainText } from '../dist/connectors/rss.js';
import { planConnection } from '../dist/core/connections.js';

// A signal can't interrupt a regular expression, so each of these has to finish on its own. They're well under a feed's
// 32 MiB, because the old code took 15 seconds at 100 KB, and a slip back would take far longer than any limit here.
const SIZE = 2 * 1024 * 1024;
const FEED_LIMIT = 32 * 1024 * 1024;
const LIMIT_MS = 5_000;
const fill = (piece, size = SIZE) => piece.repeat(Math.ceil(size / piece.length));
const PIECES = ['<', '<title>', '<title ', '</title ', '<link ', '<link rel=alternate ', '<script>', '<style x', '</script ', '<img ', '<video ', '<iframe ', '<!--', '<?x', '&lt;', '&#x', '&aaaaaaaa', 'a=', '="'];

async function quickly(name, work) {
  const started = performance.now();
  await work();
  const took = performance.now() - started;
  assert.ok(took < LIMIT_MS, `${name} took ${Math.round(took)} ms`);
}

test('text made of hostile fragments is handled in one pass', async () => {
  for (const piece of PIECES) await quickly(`plainText ${piece}`, () => plainText(fill(piece), 1_000));
  for (const piece of PIECES) await quickly(`htmlArtwork ${piece}`, () => htmlArtwork(fill(piece), 'https://podcasts.testsite.org/'));
});

test('a hostile page can not hold up planning', async () => {
  for (const piece of PIECES) {
    for (const [kind, size] of [['rss', SIZE], ['podcast', FEED_LIMIT]]) {
      await quickly(`planning ${kind} ${piece}`, () => planConnection({ input: 'https://podcasts.testsite.org/page', kind }, { fetcher: async url => ({ status: 200, url, body: fill(piece, size) }) }));
    }
  }
  await quickly('one enormous link tag', () => planConnection({ input: 'https://podcasts.testsite.org/page' }, { fetcher: async url => ({ status: 200, url, body: `<link ${'a'.repeat(SIZE)}>` }) }));
  await quickly('many link tags with long names', () => planConnection({ input: 'https://podcasts.testsite.org/page', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body: fill(`<link ${'a'.repeat(4_000)}>`, FEED_LIMIT) }) }));
});

test('planning only looks for feeds where a real page has them', async () => {
  // The advertised feed is read and checked before the plan is ready, so it has to be a feed.
  const show = '<rss version="2.0"><channel><title>A show</title></channel></rss>';
  const plan = body => planConnection({ input: 'https://podcasts.testsite.org/page', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body: url.endsWith('/show.xml') ? show : body }) });
  const feed = '<link rel="alternate" type="application/rss+xml" href="/show.xml">';
  const other = '<link rel="stylesheet" href="/a.css">';
  assert.equal((await plan(`${other.repeat(199)}${feed}`)).source?.config.url, 'https://podcasts.testsite.org/show.xml');
  assert.equal((await plan(`${other.repeat(200)}${feed}`)).status, 'needs_input', 'it stops counting after 200 link tags');
  assert.equal((await plan(`${' '.repeat(1024 * 1024)}<html>${feed}`)).status, 'needs_input', 'it stops reading after 1 MiB');
  assert.equal((await plan(`<head></head>${feed}`)).status, 'needs_input', 'and at the end of the head');
  // 800 KB of entities, inside the first megabyte, which is all of a page that's read.
  assert.equal((await plan(`<title>${'&lt;&gt;'.repeat(100_000)}</title>${feed}`)).status, 'ready');
});

test('a tag\'s attributes are read in one pass, and mean what they meant', () => {
  assert.deepEqual({ ...attributes(`<link REL="alternate" type = 'application/rss+xml' href=/a.xml title="A > B" hidden data-x=1/>`) },
    { rel: 'alternate', type: 'application/rss+xml', href: '/a.xml', title: 'A > B', 'data-x': '1/' });
  assert.deepEqual({ ...attributes('<link>') }, {});
  assert.deepEqual({ ...attributes('<link a="never closes') }, {});
  assert.deepEqual({ ...attributes('<link = "x" b=2>') }, { b: '2' });
  assert.equal(Object.getPrototypeOf(attributes('<link __proto__="x">')), null);
  assert.equal(attributes(`<link ${'a'.repeat(65)}="long" b="kept">`).b, 'kept');
  assert.deepEqual(Object.keys(attributes(`<link ${'a'.repeat(65)}="long">`)), []);
  const started = performance.now();
  for (const piece of ['a ', 'a=', '=', '"', "'", '/', ' ', '=" ']) attributes(`<link ${piece.repeat(2_000_000)}>`);
  assert.ok(performance.now() - started < LIMIT_MS);
});

const ADDRESS = 'https://podcasts.testsite.org/feed.xml';
const SOURCE = { id: 'hostile', connectorId: 'podcast', name: 'Hostile', config: { url: ADDRESS }, enabled: true, weight: 1, cursor: null };
const HEAD = '<rss version="2.0"><channel><title>T</title>';
const TOO_LONG = 'That feed took too long to read.';
const TOO_MUCH = 'That feed needs too much memory to read.';
const CANNOT = 'The app could not read that feed.';

/** What a refresh makes of a body, and the longest the main thread went without running anything else. */
async function refresh(body, readDeadlineMs = 10_000) {
  let worstGap = 0;
  let last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); worstGap = Math.max(worstGap, now - last); last = now; }, 5);
  const started = performance.now();
  try {
    const connector = createPodcastConnector(async url => ({ status: 200, url, body }), { readDeadlineMs });
    const outcome = await connector.sync(SOURCE, { signal: AbortSignal.timeout(60_000), credential: () => undefined }).then(batch => batch, error => error.message);
    return { outcome, worstGap, took: performance.now() - started };
  } finally { clearInterval(beat); }
}

/**
 * Runs a body at full size in its own process, and reports what happened. A process can be killed if this ever slips
 * back to parsing on the main thread, where the same work would hang the tests for hours. Its peak is its own, so it
 * shows that none of this happened in the process that asked.
 */
function atFullSize(expression, { readDeadlineMs = 30_000 } = {}) {
  const code = `
    import { createPodcastConnector } from ${JSON.stringify(new URL('../dist/connectors/podcast.js', import.meta.url).href)};
    const fit = piece => piece.repeat(Math.floor(${FEED_LIMIT - 2_000} / piece.length));
    const body = ${expression};
    const source = ${JSON.stringify(SOURCE)};
    const connector = createPodcastConnector(async url => ({ status: 200, url, body }), { readDeadlineMs: ${readDeadlineMs} });
    const outcome = await connector.sync(source, { signal: AbortSignal.timeout(60_000), credential: () => undefined }).then(batch => batch.items.length, error => error.message);
    process.stdout.write(JSON.stringify({ outcome, peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) }));`;
  const done = spawnSync(process.execPath, ['--input-type=module', '--eval', code], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(done.status, 0, `exit ${done.status}, signal ${done.signal}: ${done.stderr.slice(-400)}`);
  return JSON.parse(done.stdout);
}

test('fragments can not hold up a refresh, as text or as markup', async () => {
  const feed = description => `${HEAD}<item><title>One</title><link>https://podcasts.testsite.org/1</link><description>${description}</description></item></channel></rss>`;
  for (const piece of PIECES) {
    const quoted = await refresh(feed(`<![CDATA[${fill(piece)}]]>`));
    assert.deepEqual(quoted.outcome.items?.map(item => item.title), ['One'], `${piece} as text: ${JSON.stringify(quoted.outcome)}`);
    assert.ok(quoted.worstGap < 2_000, `${piece} as text held the main thread for ${Math.round(quoted.worstGap)} ms`);
    const raw = await refresh(feed(fill(piece)));
    assert.ok(raw.worstGap < 2_000, `${piece} as markup held the main thread for ${Math.round(raw.worstGap)} ms`);
    assert.ok(raw.took < 10_000 + LIMIT_MS, `${piece} as markup took ${Math.round(raw.took)} ms`);
    // Either way it is a plain answer: what it read, or a short reason that's safe to store.
    if (typeof raw.outcome === 'string') assert.ok(raw.outcome.length <= 300 && !raw.outcome.includes(piece.repeat(5)), `${piece} as markup: ${raw.outcome}`);
    else assert.ok(raw.outcome.items.length <= 1, `${piece} as markup: ${raw.outcome.items.length} items`);
  }
});

test('a declaration that takes the parser quadratic time can not stop the server', async () => {
  // On the main thread, this first one held everything for about 10 seconds, and nothing could interrupt it. It takes that long here too, so a limit has to stop it.
  for (const body of [`${HEAD}<!${'a'.repeat(64 * 1024)}`, `${HEAD}${`<!${'a'.repeat(64_000)}>`.repeat(4)}</channel></rss>`]) {
    const { outcome, worstGap, took } = await refresh(body, 500);
    assert.equal(outcome, TOO_LONG);
    assert.ok(worstGap < 2_000, `the main thread stopped for ${Math.round(worstGap)} ms`);
    assert.ok(took < 8_000, `took ${Math.round(took)} ms to stop`);
  }
  // The same at the full limit. It would be 2.5 hours at 2 MiB.
  assert.equal(atFullSize("`<rss version=\"2.0\"><channel><title>T</title><!${fit('a')}`", { readDeadlineMs: 2_000 }).outcome, TOO_LONG);
  assert.equal(atFullSize("`<rss version=\"2.0\"><channel><title>T</title>${`<!${'a'.repeat(64_000)}>`.repeat(120)}</channel></rss>`", { readDeadlineMs: 2_000 }).outcome, TOO_LONG);
});

test('a feed built to use up memory is refused, and costs the process that asked almost nothing', () => {
  // Each of these gets past a check that ends a tag at the first `>`. None depends on one: the limit is on where it's parsed.
  for (const start of ['<rss version="2.0" x="><!--"><channel>', '<rss version="2.0" x="><![CDATA["><channel>', '<?x ><!-- ?><rss version="2.0"><channel>', '<rss version="2.0"><channel>']) {
    for (const piece of ['<a>', '<a b="">']) {
      const { outcome, peakMiB } = atFullSize(`${JSON.stringify(start)} + fit(${JSON.stringify(piece)})`);
      assert.equal(outcome, TOO_MUCH, `${start}${piece}`);
      assert.ok(peakMiB < 500, `${start}${piece} reached ${peakMiB} MiB in the process that asked`);
    }
  }
  // A tag that looks self-closed to a careless check nests just the same. This one comes close to the limit, so it can end either way.
  const { outcome, peakMiB } = atFullSize(`'<rss version="2.0"><channel>' + '<a b="/>">'.repeat(495_000) + '</a>'.repeat(495_000) + '</channel></rss>'`);
  assert.ok(outcome === 0 || outcome === TOO_MUCH, `self-closed nesting gave ${outcome}`);
  assert.ok(peakMiB < 500, `self-closed nesting reached ${peakMiB} MiB in the process that asked`);
});

test('legal feeds with awkward markup still read', async () => {
  const wrap = inner => `<?xml version="1.0"?><rss version="2.0" xmlns:psc="http://podlove.org/simple-chapters" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Awkward</title>${inner}</channel></rss>`;
  const item = (index, extra = '') => `<item><title>Episode ${index}</title><link>https://podcasts.testsite.org/${index}</link><guid>${index}</guid>${extra}</item>`;
  const episodes = (count, extra) => Array.from({ length: count }, (_, index) => item(index, extra)).join('');
  const titles = async body => { const { outcome } = await refresh(body); assert.equal(typeof outcome, 'object', outcome); return outcome.items.length; };
  assert.equal(await titles(wrap(episodes(101, '<media:thumbnail url="https://cdn.testsite.org/a.png" alt="Cats > Dogs"/>'))), 101);
  assert.equal(await titles(wrap(episodes(99, '<media:thumbnail url="https://cdn.testsite.org/a.png" alt="Cats > Dogs"/>'))), 99);
  assert.equal(await titles(wrap(episodes(101, '<enclosure url="https://cdn.testsite.org/a.mp3?a>b" type="audio/mpeg" length="1"/>'))), 101);
  assert.equal(await titles(wrap(item(1, `<psc:chapters>${'<psc:chapter start="00:01" title="Intro -> Interview"/>'.repeat(101)}</psc:chapters>`))), 1);
  assert.equal(await titles(wrap(item(1, `<description><![cdata[${'<p>'.repeat(101)}]]></description>`))), 1);
  assert.equal(await titles(wrap(item(1, '<description><![CDATA[Not a declaration: <!x> <!-- nor this ]]></description><!-- a comment -->'))), 1);
});

// Takes seconds to parse, so it is still busy at each of these deadlines. Any larger, and a slip back to the main thread would hang here.
const BUSY_JOB = { body: `${HEAD}<!${'a'.repeat(64 * 1024)}`, url: ADDRESS, audioLinks: true };
const QUICK_JOB = { body: `${HEAD}</channel></rss>`, url: ADDRESS, audioLinks: true };

test('a read can be stopped from outside', async () => {
  const started = performance.now();
  const stopping = new AbortController();
  setTimeout(() => stopping.abort(new Error('stopped')), 100);
  await assert.rejects(readFeed(BUSY_JOB, { signal: stopping.signal }), /stopped/);
  assert.ok(performance.now() - started < 2_000, 'a signal stops a parser that is busy');
  await assert.rejects(readFeed(BUSY_JOB, { signal: AbortSignal.abort(new Error('already')) }), /already/);

  // Shutting down ends what's running and what's waiting, of either kind, and the next read is fine.
  const closing = performance.now();
  const reads = [readFeed(BUSY_JOB), readFeed(BUSY_JOB), readFeed(BUSY_JOB, { kind: 'check' }), readFeed(BUSY_JOB, { kind: 'check' })];
  setTimeout(stopFeedReads, 100);
  const ended = await Promise.allSettled(reads);
  assert.deepEqual(ended.map(read => read.reason?.message), Array(4).fill('The app is closing.'));
  assert.ok(performance.now() - closing < 2_000, 'closing waits for no read');
  assert.equal((await readFeed(QUICK_JOB)).name, 'T');
});

test('reads take turns by kind, someone adding feeds can not hold up a refresh, and the line has an end', async () => {
  const started = performance.now();
  let checksDone = false;
  const checks = Promise.allSettled(Array.from({ length: 6 }, () => readFeed(BUSY_JOB, { deadlineMs: 300, kind: 'check' })));
  void checks.then(() => { checksDone = true; });
  assert.equal((await readFeed(QUICK_JOB)).name, 'T');
  assert.equal(checksDone, false, 'a refresh went past the checks');
  const results = await checks;
  assert.deepEqual(results.map(result => result.reason?.message), [...Array(5).fill(TOO_LONG), 'The app is reading too many feeds right now. Try again in a moment.'], 'one running, four waiting, and the next refused');
  assert.ok(performance.now() - started >= 1_400, 'five one at a time take five turns');

  // Leaving the line doesn't take anyone's turn.
  const busy = readFeed(BUSY_JOB, { deadlineMs: 300, kind: 'check' });
  const leaving = new AbortController();
  const waiting = readFeed(QUICK_JOB, { signal: leaving.signal, kind: 'check' });
  const behind = readFeed(QUICK_JOB, { kind: 'check' });
  leaving.abort(new Error('left'));
  await assert.rejects(waiting, /left/);
  await assert.rejects(busy, { message: TOO_LONG });
  assert.equal((await behind).name, 'T');
});

test('a read that dies takes nothing else with it, and says what it can', { skip: process.platform === 'win32' && 'uses a shell script as a stand-in program' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-reader-'));
  const realPath = process.execPath;
  t.after(() => { process.execPath = realPath; rmSync(dir, { recursive: true, force: true }); });
  const program = (name, script) => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${script}\n`);
    chmodSync(path, 0o700);
    return path;
  };
  for (const [path, message] of [
    [program('aborts', 'kill -ABRT $$'), TOO_MUCH],
    [program('fails', 'exit 3'), CANNOT],
    [program('killed', 'kill -KILL $$'), CANNOT],
    [program('quiet', 'exit 0'), CANNOT],
    [join(dir, 'missing'), CANNOT],
  ]) {
    process.execPath = path;
    await assert.rejects(readFeed(QUICK_JOB), { message }, path);
  }
  process.execPath = realPath;
  assert.equal((await readFeed(QUICK_JOB)).name, 'T', 'each one gave up its turn');
});

test('a read starts clean, whatever the process that asked was given', async t => {
  const before = process.env.NODE_OPTIONS;
  t.after(() => { if (before === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = before; });
  process.env.NODE_OPTIONS = '--require=./there-is-no-such-file.cjs';
  assert.equal((await readFeed(QUICK_JOB)).name, 'T');
});

test('nothing is left running once a read has answered', { skip: process.platform === 'win32' && 'uses pgrep' }, async () => {
  const running = () => spawnSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).stdout.trim();
  assert.equal((await readFeed(QUICK_JOB)).name, 'T');
  assert.equal(running(), '', 'after a read');
  await assert.rejects(readFeed({ ...QUICK_JOB, body: '<rss><channel></channel></rss>' }));
  assert.equal(running(), '', 'after a refusal');
  await assert.rejects(readFeed(BUSY_JOB, { deadlineMs: 200 }), { message: TOO_LONG });
  assert.equal(running(), '', 'after a deadline');
});

test('a read that answers and stays is ended before anyone hears the answer', { skip: process.platform === 'win32' && 'uses a script as a stand-in program' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-reader-'));
  const realPath = process.execPath;
  t.after(() => { process.execPath = realPath; rmSync(dir, { recursive: true, force: true }); });
  const program = join(dir, 'stays');
  writeFileSync(program, `#!${realPath}\nprocess.send({ read: { name: 'Stayed', items: [] } });\nsetTimeout(() => process.exit(0), 5000);\n`);
  chmodSync(program, 0o700);
  process.execPath = program;
  assert.equal((await readFeed(QUICK_JOB)).name, 'Stayed');
  process.execPath = realPath;
  assert.equal(spawnSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).stdout.trim(), '', 'it was still running');
});

test('a read outlives neither the process that asked nor a parser that is busy', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/connectors/feed-child.js', import.meta.url))], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  child.send(BUSY_JOB);
  await new Promise(resolve => setTimeout(resolve, 300));
  const started = performance.now();
  child.disconnect();
  assert.equal(await exited, 0);
  assert.ok(performance.now() - started < 2_000, 'it noticed while its parser was still busy');
});

test('only the worker parses XML, and the running build can start it', () => {
  const sources = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
  const root = fileURLToPath(new URL('../', import.meta.url));
  const parsing = [...sources(join(root, 'src')), ...sources(join(root, 'ui', 'src'))]
    .filter(path => /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`](?:rss-parser|xml2js|sax)\b/.test(readFileSync(path, 'utf8')))
    .map(path => path.slice(root.length).replaceAll('\\', '/'));
  assert.deepEqual(parsing, ['src/connectors/feed-worker.ts']);
  const built = spawnSync(process.execPath, [fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url)), '--check-feed-reader'], { encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual(JSON.parse(built.stdout), { ok: true }, built.stderr);
});

test('the reader checks itself the way the packaged server does', async () => {
  assert.deepEqual(await checkFeedReader(), { ok: true });
});

test('a legal feed that needs more than 384 MiB still reads', async () => {
  // The largest real feed found, at 27.2 MiB, needs between 384 and 448 MiB. This one is refused at 384 and reads at 640.
  const body = `<rss version="2.0"><channel><title>A long show</title>${'<a b="c">x</a>'.repeat(1_400_000)}<item><title>One</title><link>https://podcasts.testsite.org/1</link></item></channel></rss>`;
  const read = await readFeed({ body, url: 'https://podcasts.testsite.org/feed.xml', audioLinks: true }, { deadlineMs: 45_000 });
  assert.equal(read.items.length, 1);
});

test('plainText costs the same however long its input is', () => {
  const code = `
    import { plainText } from ${JSON.stringify(new URL('../dist/connectors/markup.js', import.meta.url).href)};
    const text = plainText('&lt;&gt;'.repeat(4 * 1024 * 1024) + 'x', 1000);
    process.stdout.write(JSON.stringify({ length: text.length }));`;
  // This used to need about 40 times its input, which is 1,280 MiB here.
  const done = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '--eval', code], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(done.status, 0, `exit ${done.status}: ${done.stderr.slice(-300)}`);
  assert.deepEqual(JSON.parse(done.stdout), { length: 0 });
  assert.equal(plainText(`Words. ${'more '.repeat(100_000)}`, 20), 'Words. more more mor');
  assert.equal(plainText(`Line ${'x'.repeat(500_000)} end`, 1_000_000).length, 500_009, 'a long limit reads as far as it asks to');
});

test('plainText finds the words past any amount of markup', () => {
  const css = 'p { color: red; } '.repeat(18_000);
  assert.equal(plainText(`<p>Intro.</p><style>${css}</style><p>The words.</p>`, 1_000), 'Intro. The words.');
  assert.equal(plainText(`<p>Intro.</p><script>${'var a = 1; '.repeat(22_000)}</script><p>The words.</p>`, 1_000), 'Intro. The words.');
  assert.equal(plainText(`<img src="data:image/png;base64,${'a'.repeat(300_000)}"><p>The words.</p>`, 1_000), 'The words.');
  assert.equal(plainText(`Words. <img src="data:${'a'.repeat(300_000)}"> after`, 1_000), 'Words. after');
  assert.equal(plainText(`${'<br>'.repeat(100_000)}Words.`, 1_000), 'Words.');
  assert.equal(plainText(`${'<>'.repeat(16 * 1024 * 1024)}Words.`, 1_000), 'Words.', 'at the full 32 MiB');
  assert.equal(plainText('a<script>never closes', 100), 'a never closes');
  assert.equal(plainText('<styles>a</styles><Scripted>b', 100), 'a b', 'only those two are blocks');
  assert.equal(plainText('&lt;style&gt;hidden&lt;/style&gt;shown &amp;amp; &#x26;', 100), 'shown & &', 'entities can spell out markup');
});

test('an image a feed names is one the core will accept, or none at all', () => {
  const base = 'https://cdn.testsite.org/';
  for (const value of [`https://cdn.testsite.org/${' '.repeat(3_000)}x.png`, 'https://cdn.testsite.org/a.png?a=1&amp;amp;b=2', 'https://cdn.testsite.org/a.png?a=1&amp;b=2', '/relative.png', `https://cdn.testsite.org/${'a'.repeat(4_000)}.png`]) {
    const url = imageUrl(value, base);
    if (url !== undefined) assert.equal(imageUrl(url), url, `not stable: ${value}`);
  }
  assert.equal(imageUrl(`https://cdn.testsite.org/${' '.repeat(3_000)}x.png`), undefined, 'over the limit once it is an address');
  assert.equal(imageUrl('https://cdn.testsite.org/a.png?a=1&amp;amp;b=2'), undefined, 'it would change when read twice');
  assert.equal(imageUrl('https://cdn.testsite.org/a.png?a=1&amp;b=2'), 'https://cdn.testsite.org/a.png?a=1&b=2');
});

test('the one-pass walks find what the expressions they replaced found', () => {
  assert.equal(withoutScripts('a<script src="x">b</script>c<STYLE>d</style >e', ' '), 'a c e');
  assert.equal(withoutScripts('a<script>never closes'), 'a<script>never closes');
  assert.equal(withoutTags('a<b>c<d e="f">g<h'), 'a c g<h');
  assert.deepEqual([...tagsNamed('<img a><IMG b><imgx c><img d', 'img')], ['<img a>', '<IMG b>']);
  assert.deepEqual([...tagsNamed(`<link ${'a'.repeat(100)}><link b>`, 'link', 50)], ['<link b>']);
  assert.equal(firstTitle('<head><title lang="en">A <b>name</b></title><title>Other</title>'), 'A <b>name</b>');
  assert.equal(firstTitle('<titled>x</titled>'), undefined);
  assert.equal(firstTitle('<title>never closes'), undefined);
  assert.equal(plainText('<p>One &amp; <b>two</b></p><script>three</script>', 100), 'One & two');
  assert.equal(htmlArtwork('<script><img src="https://x.testsite.org/no.png"></script><img width="1" src="https://x.testsite.org/dot.png"><img src="https://x.testsite.org/yes.png">', 'https://x.testsite.org/'), 'https://x.testsite.org/yes.png');
  assert.equal(htmlArtwork('<video poster="https://x.testsite.org/poster.png"></video>', 'https://x.testsite.org/'), 'https://x.testsite.org/poster.png');
  assert.equal(htmlArtwork('<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>', 'https://x.testsite.org/'), 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
});

test('a name can not be made to display in a different order from what it says', () => {
  assert.equal(plainText('Safe ‮eman tcaer‬ name ⁦x⁩', 100), 'Safe eman tcaer name x');
});

// Whole text is read from the same hostile markup a summary is, and keeps a hundred times as much of it.
const WHOLE_PIECES = [...PIECES, '<p', '<p>', '</p>', '<p>a', '<x>', '<br>', '<svg>', '<form>', '<script>a</script>', '<p>&lt;p&gt;', '&amp;', '&lt;p&gt;a', '\n', '<p>word </p>'];

test('a 32 MiB content:encoded of hostile markup is read for its whole text in one pass', async () => {
  for (const piece of WHOLE_PIECES) {
    const body = fill(piece, FEED_LIMIT);
    let read;
    await quickly(`articleText ${JSON.stringify(piece)}`, () => { read = articleText(body, 100_000); });
    assert.ok(read.text.length <= 100_000, `${JSON.stringify(piece)} kept ${read.text.length}`);
    assert.doesNotMatch(read.text, /[<>]/, `${JSON.stringify(piece)} left markup`);
  }
  // Markup nobody closes costs nothing, and words are still found past it.
  assert.deepEqual(articleText(`${'<p'.repeat(1024 * 1024)}`, 100_000), { text: '', truncated: false });
  assert.equal(articleText(`${'<br>'.repeat(50_000)}<p>Words after.</p>`, 100_000).text, 'Words after.');
  assert.equal(articleText(`<p>Words before.</p>${'<x>'.repeat(4 * 1024 * 1024)}never read`, 100_000).text, 'Words before.', 'more tags than an article has ends the walk');
  const long = articleText(fill('<p>word </p>', FEED_LIMIT), 100_000);
  assert.deepEqual([long.text.length, long.truncated, long.text.startsWith('word\nword\n')], [99_999, true, true]);
});

test('the same, through the real reader at full size, in the time a refresh allows', () => {
  for (const piece of ['<p', '<p>', '<x>', '<', '&lt;p&gt;', '<p>word </p>']) {
    const code = `
      import { createRssConnector } from ${JSON.stringify(new URL('../dist/connectors/rss.js', import.meta.url).href)};
      const piece = ${JSON.stringify(piece)};
      const body = '<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T</title><item><title>One</title><link>https://news.testsite.org/1</link><content:encoded><![CDATA['
        + piece.repeat(Math.floor(${FEED_LIMIT - 2_000} / piece.length)) + ']]></content:encoded></item></channel></rss>';
      const connector = createRssConnector(async url => ({ status: 200, url, body }), { maxBytes: ${FEED_LIMIT} });
      const started = performance.now();
      const outcome = await connector.sync(${JSON.stringify({ ...SOURCE, connectorId: 'rss' })}, { signal: AbortSignal.timeout(60_000), credential: () => undefined })
        .then(batch => batch.items.map(item => ({ title: item.title, text: item.text?.length ?? 0, cut: item.textTruncated === true, clean: !/[<>]/.test(item.text ?? '') })), error => error.message);
      process.stdout.write(JSON.stringify({ outcome, took: Math.round(performance.now() - started) }));`;
    const done = spawnSync(process.execPath, ['--input-type=module', '--eval', code], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(done.status, 0, `${piece}: exit ${done.status}, signal ${done.signal}: ${done.stderr.slice(-400)}`);
    const { outcome, took } = JSON.parse(done.stdout);
    // The reader's own deadline is ten seconds, and a read past it comes back as a refusal, not as items.
    assert.equal(Array.isArray(outcome), true, `${piece}: ${JSON.stringify(outcome)} after ${took} ms`);
    assert.deepEqual(outcome.map(item => [item.title, item.clean]), [['One', true]], piece);
    assert.ok(outcome[0].text <= 100_000, `${piece} kept ${outcome[0].text}`);
    if (piece === '<p>word </p>') assert.deepEqual([outcome[0].text, outcome[0].cut], [99_999, true]);
  }
});
