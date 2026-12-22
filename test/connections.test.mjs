import test from 'node:test';
import assert from 'node:assert/strict';
import { feedSizeError, WEBSITE_FEED_BYTES } from '../dist/connectors/http.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { createRssConnector, rssConnector } from '../dist/connectors/rss.js';
import { checkFoundFeed, planConnection } from '../dist/core/connections.js';
import { incomingItem } from '../dist/core/items.js';

test('connection planning discovers publisher feeds without adding sources or guessing URLs', async () => {
  const calls = [];
  const plan = await planConnection({ input: 'https://example.com/' }, { fetcher: async url => {
    calls.push(url);
    if (url === 'https://example.com/feed?one=1&two=2') return { status: 200, url, body: '<rss version="2.0"><channel><title>A &amp; B stories</title></channel></rss>' };
    return { status: 200, url, body: '<html><title>A &amp; B</title><link rel="alternate" type="application/rss+xml" title="Stories" href="/feed?one=1&amp;two=2"><link type="application/rss+xml" title="Comments" href="/comments/feed"></html>' };
  } });
  // The advertised feed is read before it's called ready, and nothing is guessed when the page names one that works.
  assert.deepEqual(calls, ['https://example.com/', 'https://example.com/feed?one=1&two=2']);
  assert.equal(plan.status, 'ready');
  assert.deepEqual(plan.source, { connectorId: 'rss', name: 'A & B stories', config: { url: 'https://example.com/feed?one=1&two=2' } }, "named from the feed's title, not the page's");
  assert.deepEqual(plan.requirements, []);
});

test('connection planning separates public profiles, required credentials, and account authorization', async () => {
  const x = await planConnection({ input: 'https://x.com/example' });
  assert.deepEqual(x.source.config, { username: 'example', limit: 10 });
  assert.equal(x.requirements[0].id, 'x.bearerToken');
  assert.equal(x.requirements[0].configured, false);
  const blue = await planConnection({ input: '@example.bsky.social' });
  assert.equal(blue.source.connectorId, 'bluesky');
  assert.deepEqual(blue.requirements, []);
  const unknown = await planConnection({ input: '@example' });
  assert.equal(unknown.status, 'needs_input');
  const youtube = await planConnection({ input: 'https://www.youtube.com/@example' });
  assert.equal(youtube.status, 'needs_input');
  assert.equal(youtube.requirements[0].required, true);
  const channel = await planConnection({ input: 'UC_x5XG1OV2P6uZZ5FSM9Ttw' });
  assert.equal(channel.source.connectorId, 'youtube');
  assert.equal(channel.requirements[0].required, false);
  const playlist = await planConnection({ input: 'https://music.youtube.com/playlist?list=PLabcdefghijk' });
  assert.deepEqual(playlist.source.config, { playlistId: 'PLabcdefghijk' });
  assert.equal(playlist.requirements[0].required, true);
  assert.equal((await planConnection({ input: 'a..b.com', kind: 'bluesky' })).status, 'needs_input');
  const longActor = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.example.com`;
  const longPlan = await planConnection({ input: longActor, kind: 'bluesky' });
  assert.equal(longPlan.status, 'ready');
  assert.equal(longPlan.source.name.length, 200);
});

test('a feed with a stylesheet line before its root is still a feed', async () => {
  const fetcher = async url => ({ status: 200, url, body: '<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="/style.xsl"?>\n<!-- A host\'s note -->\n<rss version="2.0"><channel><title>A styled show</title></channel></rss>' });
  const plan = await planConnection({ input: 'https://podcasts.testsite.org/styled.xml', kind: 'podcast' }, { fetcher });
  assert.equal(plan.status, 'ready');
  assert.equal(plan.source.name, 'A styled show');
  const page = await planConnection({ input: 'https://podcasts.testsite.org/page', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body: '<?xml version="1.0"?><html><title>A page</title></html>' }) });
  assert.equal(page.status, 'needs_input', 'an XML page that is not a feed stays refused');
});

test('a podcast stays a feed, whatever host its address names', async () => {
  const feed = '<rss version="2.0"><channel><title>A show</title></channel></rss>';
  const forbidden = () => { throw new Error('This must not be asked for.'); };
  for (const input of ['https://x.com/hostile', 'https://twitter.com/hostile', 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa', 'https://www.youtube.com/@hostile', 'https://bsky.app/profile/hostile.bsky.social', 'https://music.youtube.com/playlist?list=PLaaaaaaaaaa']) {
    const asFeed = await planConnection({ input, kind: 'podcast' }, { accountToken: forbidden, credential: forbidden, apiFetcher: forbidden, fetcher: async url => ({ status: 200, url, body: feed }) });
    assert.equal(asFeed.source.connectorId, 'podcast', input);
    assert.deepEqual(asFeed.requirements, [], input);
    const asPage = await planConnection({ input, kind: 'podcast' }, { accountToken: forbidden, credential: forbidden, apiFetcher: forbidden, fetcher: async url => ({ status: 200, url, body: '<html><title>A page</title></html>' }) });
    assert.equal(asPage.status, 'needs_input', input);
    assert.equal(asPage.source, undefined, input);
  }
  for (const input of ['@hostile', 'hostile.bsky.social', 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', 'UCaaaaaaaaaaaaaaaaaaaaaa']) {
    const plan = await planConnection({ input, kind: 'podcast' }, { accountToken: forbidden, credential: forbidden, apiFetcher: forbidden, fetcher: async url => ({ status: 200, url, body: '<html></html>' }) });
    assert.notEqual(plan.source?.connectorId, 'x', input);
    assert.notEqual(plan.source?.connectorId, 'bluesky', input);
    assert.notEqual(plan.source?.connectorId, 'youtube', input);
  }
  const other = await planConnection({ input: 'https://x.com/someone' }, { credential: () => 'key' });
  assert.equal(other.source.connectorId, 'x', 'without a kind, the address still chooses');
});

const reader = response => createPodcastConnector(async () => response);
const check = (body, address = 'https://podcasts.testsite.org/feed.xml') => {
  const calls = [];
  return checkFoundFeed(address, reader, async url => { calls.push(url); return { status: 200, url, body }; }).then(result => ({ ...result, calls }));
};

test('a found feed has to be a feed the connector can read, and nothing else is followed', async () => {
  const good = await check('<?xml version="1.0"?><?xml-stylesheet href="/a.xsl"?><rss version="2.0"><channel><title>A &amp; show</title><item><title>One</title><link>https://podcasts.testsite.org/1</link></item></channel></rss>');
  assert.equal(good.status, 'ready');
  assert.equal(good.name, 'A & show');
  const page = await check('<html><head><title>A page</title><link rel="alternate" type="application/rss+xml" href="https://evil.testsite.org/feed.xml"></head></html>');
  assert.deepEqual([page.status, page.message], ['refused', 'That address is not a feed.']);
  assert.deepEqual(page.calls, ['https://podcasts.testsite.org/feed.xml'], 'an advertised address is not fetched');
  const entity = await check('<rss version="2.0"><!ENTITY x "1"><channel><title>T</title><item><title>One</title><description>Hi</description></item></channel></rss>');
  assert.deepEqual([entity.status, entity.message], ['refused', 'The app cannot read that feed.'], 'planning alone would accept this, and the first refresh would fail');
  const cdata = await check('<rss version="2.0"><channel><title>T</title><item><title>One</title><link>https://podcasts.testsite.org/1</link><description><![CDATA[<!DOCTYPE html>]]></description></item></channel></rss>');
  assert.equal(cdata.status, 'ready', '<!DOCTYPE html> inside CDATA article content is allowed');
  const unversioned = await check('<rss><channel><title>T</title></channel></rss>');
  assert.equal(unversioned.status, 'refused');
  const hidden = await check('<rss version="2.0"><channel><title>T</title></channel></rss>', 'http://printer.local/feed.xml');
  assert.equal(hidden.status, 'refused');
  assert.deepEqual(hidden.calls, []);
  const large = await checkFoundFeed('https://podcasts.testsite.org/long.xml', reader, async () => { throw feedSizeError(32 * 1024 * 1024); });
  assert.match(large.message, /too large.*up to 32 MB/);
  const silent = await checkFoundFeed('https://podcasts.testsite.org/down.xml', reader, async () => { throw new Error('Feed returned HTTP 500.'); });
  assert.match(silent.message, /did not answer/);
  assert.doesNotMatch(silent.message, /HTTP|agent/);
});

test('planning says a feed is ready only when a refresh could read it', async () => {
  const plan = (body, options = {}, input = 'https://podcasts.testsite.org/feed.xml') => planConnection({ input, kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body }), ...options });
  for (const [why, body] of [
    ['no version', '<rss><channel><title>T</title></channel></rss>'],
    ['never closes', '<rss version="2.0"><channel><title>T</title><item>'],
    ['a document type in prolog', '<!DOCTYPE rss [<!ENTITY x "1">]><rss version="2.0"><channel><title>T</title><item><title>One</title><description>Hi</description></item></channel></rss>'],
    ['a custom entity', '<rss version="2.0"><!ENTITY a "b"><channel><title>T</title></channel></rss>'],
    ['not an RSS or Atom document', '<rdf:RDF><title>T</title>'],
  ]) {
    const result = await plan(body);
    assert.equal(result.status, 'needs_input', why);
    assert.equal(result.source, undefined, why);
  }
  assert.match((await plan('<rss version="2.0"><!ENTITY x "1"><channel><title>T</title><item><description>Hi</description></item></channel></rss>')).message, /unsupported document entities|cannot read that feed/);
  // Parsing this takes seconds, so an answer this quick means a limit stopped it.
  const started = performance.now();
  const hanging = await plan(`<rss version="2.0"><channel><title>T</title><!${'a'.repeat(64 * 1024)}`, { readDeadlineMs: 300 });
  assert.equal(hanging.status, 'needs_input');
  assert.ok(performance.now() - started < 2_000, `the deadline took ${Math.round(performance.now() - started)} ms`);
  const budgeted = performance.now();
  assert.equal((await plan(`<rss version="2.0"><channel><title>T</title><!${'a'.repeat(64 * 1024)}`, { budgetMs: 300 })).status, 'needs_input');
  assert.ok(performance.now() - budgeted < 2_000, `the budget took ${Math.round(performance.now() - budgeted)} ms`);
  assert.equal((await plan('<rss version="2.0"><channel><title>T</title></channel></rss>')).status, 'ready');

  // The fallback address a website is tried at has to read too.
  const fallback = body => planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: async url => url.endsWith('/feed/') ? { status: 200, url, body } : { status: 200, url, body: '<html><title>A blog</title></html>' } });
  assert.equal((await fallback('<rss><channel><title>T</title></channel></rss>')).status, 'needs_input');
  const found = await fallback('<rss version="2.0"><channel><title><![CDATA[The blog]]></title></channel></rss>');
  assert.deepEqual([found.status, found.source.name], ['ready', 'The blog']);
});

test('a plan that says ready is a feed the core will store', async () => {
  const thumbnail = url => `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Show</title><item><title>One</title><link>https://podcasts.testsite.org/1</link><guid>1</guid><media:thumbnail url="${url}"/></item></channel></rss>`;
  for (const url of [`https://cdn.testsite.org/${' '.repeat(3_000)}x.png`, 'https://cdn.testsite.org/a.png?a=1&amp;amp;amp;b=2', 'https://cdn.testsite.org/a.png?a=1&amp;b=2']) {
    const body = thumbnail(url);
    const fetcher = async feedUrl => ({ status: 200, url: feedUrl, body });
    const plan = await planConnection({ input: 'https://podcasts.testsite.org/feed.xml', kind: 'podcast' }, { fetcher });
    assert.equal(plan.status, 'ready');
    assert.equal((await check(body)).status, 'ready');
    const batch = await reader({ status: 200, url: 'https://podcasts.testsite.org/feed.xml', body }).sync({ id: 's', connectorId: 'podcast', name: 'S', config: { url: 'https://podcasts.testsite.org/feed.xml' }, cursor: null }, { signal: AbortSignal.timeout(30_000), credential: () => undefined });
    for (const item of batch.items) assert.equal(incomingItem.safeParse(item).success, true, url);
  }
});

test('a feed goes by the name it gives', async () => {
  const named = body => planConnection({ input: 'https://www.testsite.org/feed.xml', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body }) });
  const cdata = '<rss version="2.0"><channel><title><![CDATA[A &amp; <b>show</b>]]></title></channel></rss>';
  assert.equal((await named(cdata)).source.name, 'A & show');
  assert.equal((await check(cdata)).name, 'A & show');
  const untitled = '<rss version="2.0"><channel><item><title>Episode one</title><link>https://www.testsite.org/1</link></item></channel></rss>';
  assert.equal((await named(untitled)).source.name, 'testsite.org', "an episode's title isn't the show's");
  assert.equal((await check(untitled)).name, 'podcasts.testsite.org');
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><title type="text">An Atom show</title></feed>';
  assert.equal((await named(atom)).source.name, 'An Atom show');
  const channel = title => `<rss version="2.0"><channel>${title}</channel></rss>`;
  assert.equal((await named(channel('<title><b>My</b> Show</title>'))).source.name, 'My Show', 'the parser alone gives Show');
  assert.equal((await named(channel('<title>My <b>Show</b></title>'))).source.name, 'My Show', 'the parser alone gives My');
  assert.equal((await named(channel('<image><title>The logo</title></image><title>A show</title>'))).source.name, 'A show');
  assert.equal((await named(channel('<description><![CDATA[<title>Not this</title>]]></description><title>A show</title>'))).source.name, 'A show');
  assert.equal((await named('<feed xmlns="http://www.w3.org/2005/Atom"><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">An <b>Atom</b> show</div></title></feed>')).source.name, 'An Atom show');
});

test('a page full of comments can not hang planning', async () => {
  const started = performance.now();
  for (const body of ['<!--a-->'.repeat(100_000) + '<html>', '<?x?>'.repeat(100_000) + '<html>', '<!--'.repeat(100_000), `${' '.repeat(1_000_000)}<html>`]) {
    const plan = await planConnection({ input: 'https://podcasts.testsite.org/page', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body }) });
    assert.equal(plan.status, 'needs_input');
  }
  assert.ok(performance.now() - started < 5_000, `took ${Math.round(performance.now() - started)} ms`);
  const plan = await planConnection({ input: 'https://podcasts.testsite.org/feed', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body: `${'<!--a-->\n'.repeat(1_000)}<feed><title>Many notes</title></feed>` }) });
  assert.equal(plan.status, 'ready');
});

test('a feed over the limit says so, and adds nothing', async () => {
  const fetcher = async () => { throw feedSizeError(32 * 1024 * 1024); };
  const podcast = await planConnection({ input: 'https://podcasts.testsite.org/long.xml', kind: 'podcast' }, { fetcher });
  assert.equal(podcast.status, 'needs_input');
  assert.match(podcast.message, /too large.*up to 32 MB/);
  const website = await planConnection({ input: 'https://blog.testsite.org/long.xml' }, { fetcher });
  assert.match(website.message, /too large.*up to 8 MB/);
});

test('a blocked homepage falls back to a validated same-site feed', async () => {
  const calls = [];
  const plan = await planConnection({ input: 'https://example.com/' }, { fetcher: async (url, options) => {
    calls.push(url);
    assert.ok(options.signal);
    if (url === 'https://example.com/') throw new Error('Publisher homepage blocked');
    return { status: 200, url, body: '<?xml version="1.0"?><rss version="2.0"><channel><title>Publisher</title></channel></rss>' };
  } });
  assert.deepEqual(calls, ['https://example.com/', 'https://example.com/feed/']);
  assert.equal(plan.source.config.url, 'https://example.com/feed/');
});

test('YouTube handle resolution returns only source metadata, never credentials', async () => {
  const secret = 'synthetic-test-key';
  const plan = await planConnection({ input: 'https://youtube.com/@example' }, { credential: () => secret, apiFetcher: async (url, options) => {
    assert.equal(options.apiKey, secret);
    assert.equal(new URL(url).searchParams.get('forHandle'), '@example');
    assert.equal(url.includes(secret), false);
    return { items: [{ id: 'UC_x5XG1OV2P6uZZ5FSM9Ttw', snippet: { title: 'Example creator' } }] };
  } });
  assert.equal(plan.status, 'ready');
  assert.equal(plan.source.name, 'Example creator');
  assert.equal(JSON.stringify(plan).includes(secret), false);
  const failed = await planConnection({ input: '@example', kind: 'youtube' }, { credential: () => secret, apiFetcher: async () => { throw new Error(secret); } });
  assert.equal(failed.status, 'needs_input');
  assert.equal(JSON.stringify(failed).includes(secret), false);
});

test('feed discovery rejects private destinations and presents multiple feed choices safely', async () => {
  let fetched = false;
  const unsafe = await planConnection({ input: 'https://127.0.0.1/feed' }, { fetcher: async () => { fetched = true; } });
  assert.equal(unsafe.status, 'needs_input');
  assert.equal(fetched, false);
  const choices = await planConnection({ input: 'https://example.com/', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url,
    body: '<title>Shows</title><link type="application/rss+xml" href="https://127.0.0.1/private"><link type="application/rss+xml" title="One" href="/one"><link type="application/atom+xml" title="Two" href="/two">' }) });
  assert.equal(choices.status, 'needs_input');
  assert.deepEqual(choices.choices.map(choice => choice.kind), ['podcast', 'podcast']);
  assert.equal(choices.choices.some(choice => choice.input.includes('127.0.0.1')), false);
  const podcast = await planConnection({ input: 'https://example.com/feed', kind: 'podcast' }, { fetcher: async url => ({ status: 200, url, body: '<rss version="2.0"><channel><title>A show</title></channel></rss>' }) });
  assert.equal(podcast.source.connectorId, 'podcast');
});


test('OAuth account authorization satisfies provider setup without claiming a saved API key', async () => {
  const x = await planConnection({ input: 'https://x.com/fixture' }, { accountToken: async provider => provider === 'x' ? 'fixture-account-token' : undefined });
  assert.equal(x.requirements[0].id, 'x.account');
  assert.equal(x.requirements[0].configured, true);
  const youtube = await planConnection({ input: '@fixture', kind: 'youtube' }, {
    accountToken: async () => 'fixture-youtube-token',
    apiFetcher: async (_url, options) => {
      assert.equal(options.oauthProvider, 'youtube');
      assert.equal(options.bearerToken, 'fixture-youtube-token');
      assert.equal(options.apiKey, undefined);
      return { items: [{ id: 'UC0123456789012345678901', snippet: { title: 'Fixture channel' } }] };
    },
  });
  assert.equal(youtube.status, 'ready');
  assert.equal(youtube.requirements[0].id, 'youtube.account');
  assert.ok(!JSON.stringify(youtube).includes('fixture-youtube-token'));
});

const feedBody = title => `<rss version="2.0"><channel><title>${title}</title></channel></rss>`;
/** A stub site: each address it knows answers with its body, and anything else is a 404, as the transport reports one. */
const site = (routes = {}) => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push(url);
    assert.ok(options.signal, 'every request has the lookup deadline');
    const route = routes[url];
    if (route === undefined) throw new Error('Feed returned HTTP 404.');
    if (route instanceof Error) throw route;
    return typeof route === 'string' ? { status: 200, url, body: route } : { status: 200, url, ...route, ...(typeof route === 'function' ? route(url, options) : {}) };
  };
  return { calls, fetcher };
};

test('a page names its feed only in a real alternate link, outside comments', async () => {
  const page = links => `<html><head><title>A blog</title>${links}</head><body></body></html>`;
  const plan = async links => {
    const stub = site({ 'https://blog.testsite.org/': page(links), 'https://blog.testsite.org/feed.atom': feedBody('The feed') });
    return { ...(await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: stub.fetcher })), calls: stub.calls };
  };
  for (const [why, links] of [
    ['a commented-out link', '<!-- <link rel="alternate" type="application/rss+xml" href="/feed.atom"> -->'],
    ['a stylesheet with an XML type', '<link rel="stylesheet" type="text/xml" href="/feed.atom">'],
    ['an alternate stylesheet', '<link rel="alternate stylesheet" type="application/rss+xml" href="/feed.atom">'],
    ['an icon', '<link rel="icon" type="application/atom+xml" href="/feed.atom">'],
    ['plain XML that does not say it is an alternate', '<link type="application/xml" href="/feed.atom">'],
    ['a link in a script', '<script>const a = \'<link rel="alternate" type="application/rss+xml" href="/feed.atom">\';</script>'],
  ]) {
    const result = await plan(links);
    assert.equal(result.status, 'needs_input', why);
    assert.ok(!result.calls.includes('https://blog.testsite.org/feed.atom'), `${why} is not read`);
  }
  for (const type of ['application/xml', 'application/rdf+xml', 'text/xml', 'application/atom+xml; charset=utf-8']) {
    const result = await plan(`<link rel="Alternate" type="${type}" href="/feed.atom">`);
    assert.equal(result.status, 'ready', type);
    assert.equal(result.source.config.url, 'https://blog.testsite.org/feed.atom', type);
    assert.equal(result.source.name, 'The feed', type);
  }
  assert.equal((await plan('<link type="application/rss+xml" href="/feed.atom">')).status, 'ready', 'a feed type needs no rel');
});

test('a large page is read for its head, and only its head', async () => {
  const filler = n => `<meta name="x" content="${'x'.repeat(n)}">`;
  const routes = body => site({ 'https://news.testsite.org/': body, 'https://news.testsite.org/rss.xml': feedBody('News') });
  // Bigger than a website feed's limit, with the link in its head.
  const big = routes(`<html><head><title>News</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body>${'p'.repeat(2.5 * 1024 * 1024)}</body></html>`);
  assert.equal((await planConnection({ input: 'https://news.testsite.org/' }, { fetcher: big.fetcher })).status, 'ready');
  const deep = routes(`<html><head><title>News</title>${filler(400 * 1024)}<link rel="alternate" type="application/rss+xml" href="/rss.xml"></head></html>`);
  assert.equal((await planConnection({ input: 'https://news.testsite.org/' }, { fetcher: deep.fetcher })).status, 'ready', 'a link 400 KB in');
  const body = routes('<html><head><title>News</title></head><body><link rel="alternate" type="application/rss+xml" href="/rss.xml"></body></html>');
  const inBody = await planConnection({ input: 'https://news.testsite.org/' }, { fetcher: body.fetcher });
  assert.equal(inBody.source?.config.url, 'https://news.testsite.org/rss.xml', 'found at a common address, not from the body');
  assert.equal(body.calls.indexOf('https://news.testsite.org/rss.xml'), 4, 'after feed/, rss/ and feed.xml');
  const past = routes(`<html><head><title>News</title>${filler(1024 * 1024)}<link rel="alternate" type="application/rss+xml" href="/rss.xml"></head></html>`);
  await planConnection({ input: 'https://news.testsite.org/' }, { fetcher: past.fetcher });
  assert.equal(past.calls[1], 'https://news.testsite.org/feed/', 'a link past the first megabyte is not seen');
});

test('an http address, typed or advertised, is only ever fetched over https', async () => {
  const typed = site({ 'https://plain.testsite.org/feed.xml': feedBody('Plain') });
  const plan = await planConnection({ input: 'http://plain.testsite.org/feed.xml' }, { fetcher: typed.fetcher });
  assert.deepEqual(typed.calls, ['https://plain.testsite.org/feed.xml']);
  assert.deepEqual([plan.status, plan.source.config.url], ['ready', 'https://plain.testsite.org/feed.xml']);
  const advertised = site({
    'https://plain.testsite.org/': '<head><link rel="alternate" type="application/rss+xml" href="http://feeds.testsite.org/plain"></head>',
    'https://feeds.testsite.org/plain': feedBody('Plain'),
  });
  const found = await planConnection({ input: 'plain.testsite.org' }, { fetcher: advertised.fetcher });
  assert.deepEqual(advertised.calls, ['https://plain.testsite.org/', 'https://feeds.testsite.org/plain']);
  assert.equal(found.source.config.url, 'https://feeds.testsite.org/plain');
  const choices = await planConnection({ input: 'https://plain.testsite.org/' }, { fetcher: site({ 'https://plain.testsite.org/': '<link rel="alternate" type="application/rss+xml" title="A" href="http://plain.testsite.org/a"><link rel="alternate" type="application/rss+xml" title="B" href="http://plain.testsite.org/b">' }).fetcher });
  assert.deepEqual(choices.choices.map(choice => choice.input), ['https://plain.testsite.org/a', 'https://plain.testsite.org/b']);
  const calls = [];
  for (const input of ['ftp://plain.testsite.org/feed', 'http://user:pass@plain.testsite.org/feed']) {
    assert.equal((await planConnection({ input }, { fetcher: async url => { calls.push(url); } })).status, 'needs_input', input);
  }
  assert.deepEqual(calls, []);
});

test('an advertised feed is read and checked before it is called ready', async () => {
  const page = '<head><title>A blog</title><link rel="alternate" type="application/rss+xml" href="https://blog.testsite.org/dead.xml"></head>';
  const dead = site({ 'https://blog.testsite.org/': page });
  const plan = await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: dead.fetcher });
  assert.equal(plan.status, 'needs_input');
  assert.equal(plan.source, undefined);
  assert.match(plan.message, /advertises did not answer/);
  assert.equal(dead.calls[1], 'https://blog.testsite.org/dead.xml');
  const page2 = page.replace('dead.xml', 'page.xml');
  const notFeed = await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: site({ 'https://blog.testsite.org/': page2, 'https://blog.testsite.org/page.xml': '<html><title>Not a feed</title></html>' }).fetcher });
  assert.equal(notFeed.status, 'needs_input');
  const broken = await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: site({ 'https://blog.testsite.org/': page2, 'https://blog.testsite.org/page.xml': '<rss><channel><title>No version</title></channel></rss>' }).fetcher });
  assert.match(broken.message, /cannot read that feed/);
  const large = await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: site({ 'https://blog.testsite.org/': page2, 'https://blog.testsite.org/page.xml': feedSizeError(8 * 1024 * 1024) }).fetcher });
  assert.match(large.message, /too large.*up to 8 MB/);
  // A dead feed leaves the common addresses to try.
  const rescued = await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: site({ 'https://blog.testsite.org/': page, 'https://blog.testsite.org/atom.xml': feedBody('Rescued') }).fetcher });
  assert.deepEqual([rescued.status, rescued.source.name], ['ready', 'Rescued']);
});

test('common feed addresses are tried after a refusal and a redirect, in the section first, within the budget', async () => {
  const refused = site({ 'https://www.testsite.org/blog': new Error('Feed returned HTTP 403.'), 'https://www.testsite.org/blog/feed.rss': feedBody('The blog') });
  const plan = await planConnection({ input: 'https://www.testsite.org/blog' }, { fetcher: refused.fetcher });
  assert.deepEqual([plan.status, plan.source.name, plan.source.config.url], ['ready', 'The blog', 'https://www.testsite.org/blog/feed.rss']);
  assert.deepEqual(refused.calls, ['https://www.testsite.org/blog', ...['feed/', 'rss/', 'feed.xml', 'rss.xml', 'atom.xml', 'index.xml', 'feed.rss'].map(path => `https://www.testsite.org/blog/${path}`)]);

  // The page that answered, after a redirect, is where they're tried.
  const moved = site({ 'https://testsite.org/': { url: 'https://www.testsite.org/', body: '<html><head><title>Moved</title></head></html>' }, 'https://www.testsite.org/rss/': feedBody('Moved feed') });
  const after = await planConnection({ input: 'https://testsite.org/' }, { fetcher: moved.fetcher });
  assert.deepEqual(moved.calls, ['https://testsite.org/', 'https://www.testsite.org/feed/', 'https://www.testsite.org/rss/']);
  assert.equal(after.source.config.url, 'https://www.testsite.org/rss/');

  // A lookup that finds nothing makes at most nine requests, all on one origin.
  for (const input of ['https://empty.testsite.org/', 'https://empty.testsite.org/section/page', 'https://empty.testsite.org/about.html']) {
    const empty = site({ [input]: '<html><head><title>Empty</title></head></html>' });
    const result = await planConnection({ input }, { fetcher: empty.fetcher });
    assert.equal(result.status, 'needs_input', input);
    assert.match(result.message, /does not advertise/, input);
    assert.equal(empty.calls.length, 9, input);
    assert.deepEqual(new Set(empty.calls.map(call => new URL(call).origin)), new Set(['https://empty.testsite.org']), input);
  }
  const root = site({ 'https://empty.testsite.org/about.html': '<html></html>' });
  await planConnection({ input: 'https://empty.testsite.org/about.html' }, { fetcher: root.fetcher });
  assert.equal(root.calls[1], 'https://empty.testsite.org/feed/', 'a file at the root has no section');
  const section = site({ 'https://empty.testsite.org/section/page': '<html></html>' });
  await planConnection({ input: 'https://empty.testsite.org/section/page' }, { fetcher: section.fetcher });
  assert.equal(section.calls[1], 'https://empty.testsite.org/section/feed/');
  // With a dead advertised feed, the budget still holds.
  const dead = site({ 'https://empty.testsite.org/': '<link rel="alternate" type="application/rss+xml" href="https://other.testsite.org/feed">' });
  await planConnection({ input: 'https://empty.testsite.org/' }, { fetcher: dead.fetcher });
  assert.equal(dead.calls.length, 9);
});

test('an advertised address on a private host is never fetched', async () => {
  for (const href of ['https://127.0.0.1/feed', 'https://10.0.0.1/feed', 'https://printer.local/feed', 'https://[::1]/feed', 'https://user:pass@blog.testsite.org/feed', 'javascript:alert(1)', 'file:///etc/passwd']) {
    const stub = site({ 'https://blog.testsite.org/': `<head><link rel="alternate" type="application/rss+xml" href="${href}"></head>` });
    await planConnection({ input: 'https://blog.testsite.org/' }, { fetcher: stub.fetcher });
    assert.ok(stub.calls.every(call => new URL(call).origin === 'https://blog.testsite.org'), `${href}: ${stub.calls}`);
  }
});

test('words are searchable, and fetch nothing', async () => {
  const calls = [];
  const fetcher = async url => { calls.push(url); throw new Error('Nothing should be fetched.'); };
  for (const input of ['astronomy', 'space news', 'Mr. Money Mustache', '  gardening  ']) {
    const plan = await planConnection({ input }, { fetcher, apiFetcher: fetcher });
    assert.equal(plan.status, 'needs_input', input);
    assert.equal(plan.searchable, true, input);
    assert.match(plan.message, /words/, input);
  }
  assert.deepEqual(calls, []);
  for (const input of ['testsite.org', 'https://testsite.org/']) {
    const plan = await planConnection({ input }, { fetcher: site({ [`https://testsite.org/`]: feedBody('A site') }).fetcher });
    assert.equal(plan.searchable, undefined, input);
  }
  assert.equal((await planConnection({ input: '@example' })).searchable, undefined, 'a handle is not words');
});

test('known sites give their feed from the address, without reading the page', async () => {
  for (const [input, feed] of [
    ['https://medium.com/@name', 'https://medium.com/feed/@name'],
    ['medium.com/@name/a-post-0123456789ab', 'https://medium.com/feed/@name'],
    ['https://www.medium.com/a-publication', 'https://medium.com/feed/a-publication'],
    ['https://medium.com/a-publication/a-post-0123456789ab', 'https://medium.com/feed/a-publication'],
    ['https://medium.com/tag/astronomy', 'https://medium.com/feed/tag/astronomy'],
    ['https://name.medium.com/', 'https://name.medium.com/feed'],
    ['http://name.medium.com/a-post', 'https://name.medium.com/feed'],
    ['https://github.com/name', 'https://github.com/name.atom'],
    ['https://github.com/owner/repo/releases', 'https://github.com/owner/repo/releases.atom'],
    ['https://github.com/owner/repo/tags', 'https://github.com/owner/repo/tags.atom'],
    ['https://github.com/owner/repo/commits', 'https://github.com/owner/repo/commits.atom'],
    ['https://name.tumblr.com/', 'https://name.tumblr.com/rss'],
    ['https://name.tumblr.com/post/123/a-post', 'https://name.tumblr.com/rss'],
    ['https://name.blogspot.com/2026/01/a-post.html', 'https://name.blogspot.com/feeds/posts/default'],
  ]) {
    const stub = site({ [feed]: '<feed xmlns="http://www.w3.org/2005/Atom"><title>A known feed</title></feed>' });
    const plan = await planConnection({ input }, { fetcher: stub.fetcher });
    assert.deepEqual(stub.calls, [feed], input);
    assert.deepEqual([plan.status, plan.source.connectorId, plan.source.name, plan.source.config.url], ['ready', 'rss', 'A known feed', feed], input);
  }
  // A repository offers its three feeds, and reads none of them until one is chosen.
  const repo = site();
  const choices = await planConnection({ input: 'https://github.com/owner/repo' }, { fetcher: repo.fetcher });
  assert.deepEqual(repo.calls, []);
  assert.deepEqual(choices.choices, ['releases', 'commits', 'tags'].map(kind => ({ label: `owner/repo ${kind}`, input: `https://github.com/owner/repo/${kind}.atom`, kind: 'rss' })));
  assert.equal((await planConnection({ input: 'https://github.com/owner/repo.git' }, { fetcher: repo.fetcher })).choices.length, 3);
  // An address that's already the feed is read as it is.
  for (const input of ['https://github.com/owner/repo/releases.atom', 'https://medium.com/feed/@name', 'https://name.tumblr.com/rss', 'https://name.blogspot.com/feeds/posts/default', 'https://name.medium.com/feed']) {
    const stub = site({ [input]: feedBody('As it is') });
    assert.equal((await planConnection({ input }, { fetcher: stub.fetcher })).status, 'ready', input);
    assert.deepEqual(stub.calls, [input], input);
  }
  // A failed known feed says so, and guesses nothing else.
  const gone = site();
  const missing = await planConnection({ input: 'https://medium.com/@gone' }, { fetcher: gone.fetcher });
  assert.deepEqual(gone.calls, ['https://medium.com/feed/@gone']);
  assert.match(missing.message, /Medium address has no feed/);
});

test('only an exact known host matches, and its own pages are ordinary', async () => {
  for (const input of ['https://medium.com.testsite.org/@name', 'https://notmedium.com/@name', 'https://name.medium.com.testsite.org/', 'https://github.com.testsite.org/owner/repo', 'https://notgithub.com/owner', 'https://name.tumblr.com.testsite.org/', 'https://name.blogspot.com.testsite.org/', 'https://www.tumblr.com/', 'https://github.com/settings', 'https://github.com/', 'https://medium.com/p/0123456789ab', 'https://medium.com/', 'https://help.medium.com/hc/en-us']) {
    const stub = site({ [input.endsWith('/') || new URL(input).pathname !== '/' ? input : `${input}/`]: '<html><head><title>A page</title></head></html>' });
    await planConnection({ input }, { fetcher: stub.fetcher });
    assert.equal(stub.calls[0], new URL(input).href, `${input} is read as an ordinary page`);
  }
  const podcast = site({ 'https://name.tumblr.com/': feedBody('A show') });
  assert.equal((await planConnection({ input: 'https://name.tumblr.com/', kind: 'podcast' }, { fetcher: podcast.fetcher })).source.connectorId, 'podcast');
  assert.deepEqual(podcast.calls, ['https://name.tumblr.com/'], 'a podcast address is read as it is');
});

test('a Threads address or handle says to follow it from Mastodon, and fetches nothing', async () => {
  const calls = [];
  const fetcher = async url => { calls.push(url); throw new Error('Nothing should be fetched.'); };
  for (const [input, handle] of [
    ['https://www.threads.com/@first.last', '@first.last@threads.net'],
    ['https://threads.com/@first.last', '@first.last@threads.net'],
    ['threads.com/@First.Last', '@first.last@threads.net'],
    ['https://www.threads.net/@name', '@name@threads.net'],
    ['http://threads.net/@name', '@name@threads.net'],
    ['https://WWW.Threads.com/', '@name@threads.net'],
    ['@first.last@threads.net', '@first.last@threads.net'],
    ['first.last@Threads.net', '@first.last@threads.net'],
    ['https://www.threads.com/@first.last/post/C1a2B3c4D5e', '@first.last@threads.net'],
    ['https://www.threads.com/@.first/post/C1a2B3c4D5e', '@name@threads.net'],
  ]) {
    for (const kind of [undefined, 'rss', 'podcast', 'x']) {
      const plan = await planConnection({ input, ...(kind ? { kind } : {}) }, { fetcher, apiFetcher: fetcher, accountToken: fetcher });
      assert.equal(plan.status, 'needs_input', input);
      assert.equal(plan.message, `Threads isn't collected directly. A Threads profile that shares to the fediverse can be followed from Mastodon as ${handle}, and then arrives with your other Mastodon follows.`, input);
      assert.deepEqual(plan.requirements, [], input);
    }
  }
  assert.deepEqual(calls, []);
  // Only Threads' own hosts and handles. Anything else that mentions it is an ordinary site.
  for (const input of ['https://threads.com.testsite.org/@name', 'https://notthreads.com/@name', 'https://threads.net.testsite.org/']) {
    const stub = site({ [input]: '<html><head><title>A page</title></head></html>' });
    const plan = await planConnection({ input }, { fetcher: stub.fetcher });
    assert.equal(stub.calls[0], new URL(input).href, `${input} is read as an ordinary page`);
    assert.doesNotMatch(plan.message, /Threads/, input);
  }
});

test('YouTube addresses that need no request make none, and the rest need a key', async () => {
  const calls = [];
  const forbidden = async url => { calls.push(url); throw new Error('This must not be asked for.'); };
  const channel = 'UC0123456789012345678901';
  const pasted = await planConnection({ input: `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}` }, { fetcher: forbidden, apiFetcher: forbidden });
  assert.deepEqual([pasted.status, pasted.source.connectorId, pasted.source.config], ['ready', 'youtube', { channelId: channel }]);
  const playlist = await planConnection({ input: 'https://www.youtube.com/feeds/videos.xml?playlist_id=PLabcdefghijk' }, { fetcher: forbidden, apiFetcher: forbidden });
  assert.deepEqual(playlist.source.config, { playlistId: 'PLabcdefghijk' });
  const bad = await planConnection({ input: 'https://www.youtube.com/feeds/videos.xml?channel_id=nonsense' }, { fetcher: forbidden, apiFetcher: forbidden });
  assert.equal(bad.status, 'needs_input');
  for (const input of ['https://www.youtube.com/c/SomeName', 'https://www.youtube.com/@handle', 'https://www.youtube.com/user/someone']) {
    const plan = await planConnection({ input }, { fetcher: forbidden, apiFetcher: forbidden });
    assert.equal(plan.status, 'needs_input', input);
  }
  const custom = await planConnection({ input: 'https://www.youtube.com/c/SomeName' }, { fetcher: forbidden, apiFetcher: forbidden, credential: () => 'synthetic-key' });
  assert.match(custom.message, /\/c\/ address/, 'a /c/ address is never looked up, even with a key');
  assert.deepEqual(calls, []);

  const secret = 'synthetic-test-key';
  const user = await planConnection({ input: 'https://www.youtube.com/user/someone' }, { credential: () => secret, fetcher: forbidden, apiFetcher: async (url, options) => {
    const lookup = new URL(url);
    assert.equal(lookup.searchParams.get('forUsername'), 'someone');
    assert.equal(lookup.searchParams.get('forHandle'), null);
    assert.equal(options.apiKey, secret);
    return { items: [{ id: channel, snippet: { title: 'Someone' } }] };
  } });
  assert.deepEqual([user.status, user.source.name, user.source.config], ['ready', 'Someone', { channelId: channel }]);
  assert.deepEqual(calls, []);
});

test('a website feed may be up to 8 MiB, where full-text blogs fit', async () => {
  assert.equal(WEBSITE_FEED_BYTES, 8 * 1024 * 1024);
  // About 3 MiB, like the full-text feeds that were over the old 2 MiB limit.
  const item = i => `<item><guid>${i}</guid><title>Post ${i}</title><link>https://blog.testsite.org/${i}</link><description>${'Words. '.repeat(1_500)}</description></item>`;
  const long = `<rss version="2.0"><channel><title>A long blog</title>${Array.from({ length: 300 }, (_, i) => item(i)).join('')}</channel></rss>`;
  assert.ok(long.length > 3 * 1024 * 1024 && long.length < 4 * 1024 * 1024);
  const asked = [];
  const fetcher = async (url, options) => { asked.push(options.maxBytes); return { status: 200, url, body: long }; };
  const plan = await planConnection({ input: 'https://blog.testsite.org/feed.xml' }, { fetcher });
  assert.deepEqual([plan.status, plan.source.name], ['ready', 'A long blog']);
  assert.deepEqual(asked, [WEBSITE_FEED_BYTES], 'planning asks for no more than the connector reads');
  await planConnection({ input: 'https://podcasts.testsite.org/feed.xml', kind: 'podcast' }, { fetcher });
  assert.equal(asked.at(-1), 32 * 1024 * 1024, 'a podcast keeps its own limit');
  // The connector a refresh uses reads it, and refuses a body over the limit.
  const source = { id: 's', connectorId: 'rss', name: 'S', config: { url: 'https://blog.testsite.org/feed.xml' }, cursor: null };
  const refresh = createRssConnector(async url => ({ status: 200, url, body: long }), { maxBytes: WEBSITE_FEED_BYTES });
  assert.equal((await refresh.sync(source, { signal: AbortSignal.timeout(30_000), credential: () => undefined })).items.length, 300);
  const over = createRssConnector(async url => ({ status: 200, url, body: 'x'.repeat(WEBSITE_FEED_BYTES + 1) }), { maxBytes: WEBSITE_FEED_BYTES });
  await assert.rejects(over.sync(source, { signal: AbortSignal.timeout(30_000), credential: () => undefined }), /8 MB/);
  assert.equal(rssConnector.id, 'rss');
  // A feed a web search found is held to the same limit, and its message names a website's.
  const found = await checkFoundFeed('https://blog.testsite.org/feed.xml', response => createRssConnector(async () => response, { maxBytes: WEBSITE_FEED_BYTES, readKind: 'check' }), async url => ({ status: 200, url, body: long }), 'website');
  assert.deepEqual([found.status, found.name], ['ready', 'A long blog']);
  const tooBig = await checkFoundFeed('https://blog.testsite.org/feed.xml', response => createRssConnector(async () => response, { maxBytes: WEBSITE_FEED_BYTES }), async () => { throw feedSizeError(WEBSITE_FEED_BYTES); }, 'website');
  assert.match(tooBig.message, /A website feed can be up to 8 MB/);
});
