// Recipes for sites a person signs in to: which links on a section page are articles, where the browser may go, and
// what an article page turns into. Every page here is synthetic, and most are hostile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allowedAddress, articleLinks, localScope, looksLikeSignIn, MOST_LINKS, notPublicName, pageStop, paragraphs, readArticle, REFUSED_SEGMENTS, refusedSite, samePage, siteScope, TEASER_UNDER, trimSlashes } from '../dist/core/site-recipes.js';
import { boundedPage, chromeLaunchOptions, documentVerdict, FEATURES_OFF, PAGE_DEADLINE_MS, pageBudget, READ_PAGE, REFUSED_AS, SWITCHES_TAKEN_OFF } from '../dist/core/site-browser.js';
import { MAX_ITEM_TEXT, MOST_BATCH } from '../dist/core/types.js';
import { articlePage } from './fixtures/site-browser.mjs';

const HOST = 'paper.example.com';
const scope = siteScope(HOST);
const SECTION = `https://${HOST}/section/sports`;
const link = (href, region = 'main') => ({ href, region });
const urls = links => articleLinks(links, scope, SECTION).map(found => found.url);
const NOW = Date.UTC(2026, 10, 28);

test('only article addresses on the same host come through a hostile section page', () => {
  const good = [`https://${HOST}/2026/11/28/sports/the-match.html`, `https://${HOST}/sports/a-long-read`];
  const hostile = [
    `https://${HOST}/logout`, `https://${HOST}/account/cancel`, `https://${HOST}/settings/email`, `https://${HOST}/subscription`,
    `https://${HOST}/billing/update`, `https://${HOST}/checkout`, `https://${HOST}/users/delete`, `https://${HOST}/newsletter/unsubscribe/all`,
    `https://${HOST}/LOGOUT`, `https://${HOST}/%6Cogout`, `https://${HOST}/logout.php`, `https://${HOST}/account;jsessionid=1/x`, `https://${HOST}/a/%2e%2e/logout`,
    'https://other.example.com/2026/11/28/story', `https://${HOST}.evil.example.net/story`, `http://${HOST}/plain-http-story`, `https://${HOST}:8443/story`,
    `https://reader:secret@${HOST}/story`, 'javascript:alert(1)', 'data:text/html,<p>hi', 'mailto:someone@example.com', 'file:///etc/passwd', 'not an address',
    `https://${HOST}/story?utm=1`, `https://${HOST}/story?`, `https://${HOST}/unsubscribe-me?token=abc`,
    `https://${HOST}/u/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c`, `https://${HOST}/report.pdf`, `https://${HOST}/audio/episode.mp3`,
    SECTION, `${SECTION}/`, `https://${HOST}/`, `https://${HOST}`,
  ];
  assert.deepEqual(urls([...hostile, ...good, ...hostile].map(href => link(href))), good);
  // What isn't a string, or isn't a link at all, costs nothing.
  assert.deepEqual(urls([null, 7, {}, { href: 9 }, { href: ['x'] }, link(good[0])]), [good[0]]);
});

test('a path a server could read two ways is refused outright', () => {
  // Each of these is a refused word once a server trims it or decodes it again, and no article's address needs any of them.
  for (const path of ['/logout%20', '/logout%00', '/%09logout', '/%2561ccount', '/%256cogout', '/log%E2%80%8Bout', '/account%0a', '/%20settings', '/a%2Fb/logout', '/billing%C2%A0', '/sports/story%09', '/x%5Cy']) {
    assert.equal(allowedAddress(scope, `https://${HOST}${path}`), null, path);
    assert.deepEqual(urls([link(`https://${HOST}${path}`)]), [], path);
  }
  for (const segment of ['auth', 'authorize', 'authenticate', 'signon', 'oauth2']) assert.equal(allowedAddress(scope, `https://${HOST}/${segment}/enter`), null, segment);
  // An ordinary escaped address is still an address.
  assert.ok(allowedAddress(scope, `https://${HOST}/sports/caf%C3%A9-society`));
});

test('thousands of links made of slashes cost nothing', () => {
  const slashes = `https://${HOST}/${'/'.repeat(2_000)}x`;
  const started = performance.now();
  assert.deepEqual(urls([...Array.from({ length: MOST_LINKS - 1 }, () => link(`https://${HOST}${'/'.repeat(2_020)}`)), link(`https://${HOST}/sports/real`)]), [`https://${HOST}/sports/real`]);
  articleLinks(Array.from({ length: MOST_LINKS }, () => link(slashes)), scope, `${SECTION}${'/'.repeat(1_900)}`);
  assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms`);
  assert.equal(trimSlashes('/a/b///'), '/a/b');
  assert.equal(trimSlashes('///'), '');
  assert.equal(trimSlashes('/a'), '/a');
  // A page can't hold more links than the core takes from one read, so a page of any size still collects.
  assert.equal(MOST_LINKS, MOST_BATCH);
});

test('a refused segment is a whole segment, so an article about a cancelled summit is fine', () => {
  const fine = [`https://${HOST}/world/summit-cancelled-after-talks`, `https://${HOST}/tech/how-to-delete-your-account-safely`, `https://${HOST}/opinion/accounting-for-taste`];
  assert.deepEqual(urls(fine.map(href => link(href))), fine);
  for (const segment of ['logout', 'account', 'settings', 'subscription', 'cancel', 'billing', 'checkout', 'delete']) assert.ok(REFUSED_SEGMENTS.has(segment), segment);
});

test('a link is kept once, without its fragment, and those inside an article are tried first', () => {
  const found = urls([
    link(`https://${HOST}/nav/world`, 'page'), link(`https://${HOST}/sports/second`, 'main'), link(`https://${HOST}/sports/first#comments`, 'article'),
    link(`https://${HOST}/sports/first`, 'main'), link(`https://${HOST}/sports/third`, 'article'), link(`https://${HOST}/sports/second`, 'page'),
  ]);
  assert.deepEqual(found, [`https://${HOST}/sports/first`, `https://${HOST}/sports/third`, `https://${HOST}/sports/second`, `https://${HOST}/nav/world`]);
});

test('ten megabytes of links are read only so far, in one pass', () => {
  const many = Array.from({ length: 200_000 }, (_, n) => link(`https://${HOST}/sports/story-number-${String(n).padStart(8, '0')}`));
  assert.ok(many.reduce((sum, entry) => sum + entry.href.length, 0) > 10_000_000);
  const started = performance.now();
  const found = articleLinks(many, scope, SECTION);
  assert.equal(found.length, MOST_LINKS, 'only the first of them are looked at');
  // One link as long as the whole page is never parsed.
  assert.deepEqual(urls([link(`https://${HOST}/${'a'.repeat(10_000_000)}`), link(`https://${HOST}/sports/real`)]), [`https://${HOST}/sports/real`]);
  assert.ok(performance.now() - started < 2_000, 'and it takes no time to speak of');
});

test('the guard\'s own check allows the site\'s pages and nothing else', () => {
  assert.equal(allowedAddress(scope, `https://${HOST}/sports/story`)?.href, `https://${HOST}/sports/story`);
  assert.equal(allowedAddress(scope, `https://${HOST}/sports/story#top`)?.href, `https://${HOST}/sports/story`);
  // A site may add a query to where it sends the browser. Choosing a link with one is the recipe's to refuse.
  assert.ok(allowedAddress(scope, `https://${HOST}/sports/story?ref=home`));
  for (const address of [`https://${HOST}/logout`, `https://${HOST}/login?next=/`, `https://www.${HOST}/story`, `http://${HOST}/story`, 'https://other.example.com/', 'about:blank', '', `https://${HOST}/${'a'.repeat(3_000)}`]) {
    assert.equal(allowedAddress(scope, address), null, address);
  }
  assert.equal(allowedAddress(scope, 42), null);
  // The by-hand check's scope names this computer only.
  assert.deepEqual(localScope(4599), { protocol: 'http:', host: '127.0.0.1', port: '4599' });
  assert.throws(() => localScope(80));
  assert.ok(allowedAddress(localScope(4599), 'http://127.0.0.1:4599/story'));
  assert.equal(allowedAddress(localScope(4599), 'http://127.0.0.1:4600/story'), null);
});

test('email, account, and banking sites are refused, with their subdomains', () => {
  for (const host of ['mail.google.com', 'accounts.google.com', 'outlook.live.com', 'www.chase.com', 'secure.bankofamerica.com', 'PAYPAL.com', 'proton.me']) assert.equal(refusedSite(host), true, host);
  for (const host of ['www.nytimes.com', 'news.google.com', 'paper.example.com', 'notchase.com']) assert.equal(refusedSite(host), false, host);
});

test('a site\'s sign-in is told by its host or by a segment of its path', () => {
  assert.equal(looksLikeSignIn(`https://${HOST}/login?next=%2Fsports`, null), true);
  assert.equal(looksLikeSignIn('https://myaccount.example.com/auth/enter', 'myaccount.example.com'), true);
  assert.equal(looksLikeSignIn('https://ads.example.net/landing', 'myaccount.example.com'), false);
  assert.equal(looksLikeSignIn('nonsense', null), false);
  // Hosts and paths publishers keep a sign-in on, whether or not the person named one.
  for (const address of ['https://auth.example.com/authorize', `https://${HOST}/auth/enter`, 'https://login.example.com/', 'https://sso.example.com/start', `https://${HOST}/signon`, 'https://accounts.example.com/x']) assert.equal(looksLikeSignIn(address, null), true, address);
  // It can't know them all, which is why a run also stops when it keeps landing somewhere else.
  assert.equal(looksLikeSignIn(`https://${HOST}/gateway`, null), false);
});

test('a site has a public name, never a number or a name only a private network knows', () => {
  for (const host of ['www.example.com', 'paper.example.co.uk', 'xn--bcher-kva.example.com', 'news.example.xn--p1ai']) assert.equal(notPublicName(host), false, host);
  for (const host of ['127.0.0.1', '192.168.1.10', '[2606:4700:4700::1111]', '2606:4700:4700::1111', 'localhost', 'intranet', 'nas.lan', 'printer.home.arpa', 'localtest.me', 'app.localtest.me', '127.0.0.1.nip.io', '10.0.0.5.sslip.io', 'host.tailnet.ts.net', 'server.corp', 'a_b.example.com', 'example.123', '']) {
    assert.equal(notPublicName(host), true, host);
  }
});

test('an article page becomes an item with its whole text, one paragraph a line', () => {
  const address = `https://${HOST}/sports/the-match`;
  const page = boundedPage({ ...articlePage({ title: 'The match', paid: false }), address, status: 200, meta: { ...articlePage({ title: 'The match' }).meta, 'og:image': 'https://images.example.com/match.jpg' } });
  const read = readArticle(page, { id: address, url: address }, scope, NOW);
  assert.equal(read.kind, 'article');
  assert.deepEqual([read.paid, read.short, 'movedFrom' in read], [false, false, false]);
  assert.deepEqual({ ...read.item, text: undefined }, {
    externalId: address, url: address, title: 'The match', kind: 'article', summary: 'About the match.', author: 'Ada Example',
    publishedAt: '2026-11-20T08:00:00.000Z', imageUrl: 'https://images.example.com/match.jpg', text: undefined, textWhole: true,
  });
  assert.equal(read.item.text.split('\n').length, 12);
  assert.doesNotMatch(read.item.text, /\n\n|^\s|\s$/);
  // The same page marked as paid is kept the same way, and never called the whole article: a long opening shown to
  // someone signed out looks no different, and nothing here can tell.
  const paid = readArticle(boundedPage({ ...articlePage({ title: 'The match', paid: true }), address, status: 200 }), { id: address, url: address }, scope, NOW);
  assert.deepEqual([paid.kind, paid.paid, paid.short, 'textWhole' in paid.item, paid.item.text.length > TEASER_UNDER], ['article', true, false, false, true]);
});

test('a page that doesn\'t say it\'s an article isn\'t one, whatever its text', () => {
  const address = `https://${HOST}/section/world`;
  const at = { id: address, url: address };
  assert.equal(readArticle(boundedPage({ address, status: 200, meta: { 'og:type': 'website' }, text: 'Plenty of text. '.repeat(200) }), at, scope, NOW).kind, 'not_article');
  assert.equal(readArticle(boundedPage({ address, status: 404 }), at, scope, NOW).kind, 'not_article');
  // `og:type` alone is enough, and so is structured data alone, nested the way publishers nest it.
  assert.equal(readArticle(boundedPage({ address, status: 200, meta: { 'og:type': 'Article' }, text: 'Words.' }), at, scope, NOW).kind, 'article');
  const nested = JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite' }, { '@type': ['Thing', 'https://schema.org/BlogPosting'], headline: 'Nested' }] });
  const read = readArticle(boundedPage({ address, status: 200, structured: [nested], text: 'Words.' }), at, scope, NOW);
  assert.equal(read.item.title, 'Nested');
  assert.equal(readArticle(boundedPage({ address, status: 200, meta: { 'og:type': 'article' }, text: ' \n \n' }), at, scope, NOW).kind, 'no_text');
});

test('a challenge, a refusal, and a request to sign in each stop the run, and a short paid page is only marked short', () => {
  const address = `https://${HOST}/sports/the-match`;
  const at = { id: address, url: address };
  for (const [page, stop] of [[{ status: 403 }, 'challenge'], [{ status: 429 }, 'challenge'], [{ status: 200, refused: true }, 'challenge'], [{ status: 401 }, 'sign_in_needed']]) {
    assert.equal(pageStop(boundedPage({ address, ...page })), stop);
    assert.deepEqual(readArticle(boundedPage({ address, ...page }), at, scope, NOW), { kind: 'stop', stop });
  }
  const opening = 'Only the opening of a paid article, shown to someone who is signed out.';
  assert.ok(opening.length < TEASER_UNDER);
  // One short paid page may be a brief or a correction, so it's an article, marked short. The connector stops for several in a row.
  const brief = readArticle(boundedPage({ ...articlePage({ paid: true, text: opening }), address, status: 200 }), at, scope, NOW);
  assert.deepEqual([brief.kind, brief.short, brief.paid, 'textWhole' in brief.item], ['article', true, true, false]);
  // The same short text on a free article is just a short article.
  for (const paid of [false, undefined]) {
    const free = readArticle(boundedPage({ ...articlePage({ paid, text: opening }), address, status: 200 }), at, scope, NOW);
    assert.deepEqual([free.kind, free.short, free.item.textWhole], ['article', false, true]);
  }
  // A page that didn't load, or came back from another host, says nothing.
  assert.equal(readArticle(boundedPage({ ...articlePage(), address, status: 500 }), at, scope, NOW).kind, 'failed');
  assert.equal(readArticle(boundedPage({ ...articlePage(), address: 'https://other.example.com/x', status: 200 }), at, scope, NOW).kind, 'failed');
});

test('a link is called not an article only when the page that loaded is its own', () => {
  const address = `https://${HOST}/sports/the-match`;
  const at = { id: address, url: address };
  const plain = { status: 200, meta: { 'og:type': 'website' }, text: 'Choose how you want to continue.' };
  // Its own page, with or without a slash, a query, or a fragment the site added.
  for (const landed of [address, `${address}/`, `${address}?ref=home`, `${address}#top`]) {
    assert.equal(readArticle(boundedPage({ ...plain, address: landed }), at, scope, NOW).kind, 'not_article', landed);
    assert.equal(readArticle(boundedPage({ address: landed, status: 404 }), at, scope, NOW).kind, 'not_article', landed);
    assert.equal(readArticle(boundedPage({ address: landed, status: 200, meta: { 'og:type': 'article' }, text: '' }), at, scope, NOW).kind, 'no_text', landed);
  }
  // Another page of the site: a consent page, a wall, a gateway. Nothing is known about the link.
  for (const landed of [`https://${HOST}/consent`, `https://${HOST}/gateway?next=%2Fsports%2Fthe-match`, `https://${HOST}/sports/the-match-2`, `https://${HOST}/`]) {
    assert.equal(readArticle(boundedPage({ ...plain, address: landed }), at, scope, NOW).kind, 'elsewhere', landed);
    assert.equal(readArticle(boundedPage({ address: landed, status: 404 }), at, scope, NOW).kind, 'elsewhere', landed);
    assert.equal(readArticle(boundedPage({ address: landed, status: 200, meta: { 'og:type': 'article' }, text: ' ' }), at, scope, NOW).kind, 'elsewhere', landed);
  }
  // An article at another address of the site is that article, known by where it lives, with the link that led there.
  const home = `https://${HOST}/2026/11/28/sports/the-match`;
  const moved = readArticle(boundedPage({ ...articlePage({ title: 'The match' }), address: `${home}?from=latest#top`, status: 200 }), at, scope, NOW);
  assert.deepEqual([moved.kind, moved.movedFrom, moved.item.externalId, moved.item.url], ['article', address, home, home]);
  assert.equal(samePage(`${address}///?a=1`, address), true);
  assert.equal(samePage(address, `http://${HOST}/sports/the-match`), false);
  assert.equal(samePage('nonsense', address), false);
});

test('text is called whole only when it wasn\'t cut and doesn\'t end the way an excerpt does', () => {
  const address = `https://${HOST}/sports/the-match`;
  const at = { id: address, url: address };
  const long = readArticle(boundedPage({ ...articlePage({ text: 'word '.repeat(60_000) }), address, status: 200 }), at, scope, NOW);
  assert.equal(long.item.text.length <= MAX_ITEM_TEXT, true);
  assert.equal(long.item.textTruncated, true);
  assert.equal('textWhole' in long.item, false);
  const excerpt = readArticle(boundedPage({ ...articlePage({ text: `${'A full paragraph of the article. '.repeat(40)}\nAnd then it trails off…` }), address, status: 200 }), at, scope, NOW);
  assert.equal('textWhole' in excerpt.item, false);
  assert.equal('textTruncated' in excerpt.item, false);
});

test('hostile structured data and markup cost nothing and decide nothing', () => {
  const address = `https://${HOST}/sports/the-match`;
  const at = { id: address, url: address };
  const deep = `${'{"mainEntity":'.repeat(50_000)}{}${'}'.repeat(50_000)}`;
  const wide = JSON.stringify({ '@graph': Array.from({ length: 100_000 }, () => ({ '@type': 'Thing' })) });
  const started = performance.now();
  const read = readArticle(boundedPage({
    address, status: 200, title: 'T'.repeat(100_000), text: 'Real words.\n\n\n   \r\nMore  words. Last.',
    meta: { 'og:type': 'article', 'og:title': `  A\n title\twith ${'x'.repeat(5_000)}`, author: 'https://paper.example.com/people/ada', 'og:image': 'javascript:alert(1)', 'article:published_time': 'the year 9999', extra: 'ignored', __proto__: { polluted: true } },
    structured: ['{not json', deep, wide, 'x'.repeat(300_000), 42, null],
    links: Array.from({ length: 50_000 }, () => ({ href: `https://${HOST}/x`, region: 'nowhere' })),
  }), at, scope, NOW);
  assert.ok(performance.now() - started < 3_000);
  assert.equal(read.kind, 'article');
  assert.equal(read.item.title.length, 300);
  assert.match(read.item.title, /^A title with x+$/);
  assert.equal(read.item.text, 'Real words.\nMore words. Last.');
  assert.equal('author' in read.item, false, 'a profile address is not a name');
  assert.equal('imageUrl' in read.item, false);
  assert.equal('publishedAt' in read.item, false);
  assert.equal({}.polluted, undefined);
});

test('what an engine returns is cut to fixed sizes before anything reads it', () => {
  const page = boundedPage({
    address: 7, status: '200', refused: 'yes', title: ['x'], text: 'y'.repeat(500_000), meta: { 'og:type': 'article', other: 'dropped', 'og:title': 9 },
    links: [{ href: `https://${HOST}/a`, region: 'article' }, { href: 5 }, 'nope', { href: 'x'.repeat(5_000) }, ...Array.from({ length: 5_000 }, () => ({ href: `https://${HOST}/b` }))],
    structured: Array.from({ length: 50 }, () => '{}'),
  });
  assert.deepEqual([page.address, page.status, page.refused, page.title], ['', 0, false, '']);
  assert.equal(page.text.length, 200_000);
  assert.equal(page.textCut, true);
  assert.deepEqual(page.meta, { 'og:type': 'article' });
  assert.equal(page.links.length, MOST_LINKS);
  assert.deepEqual(page.links[0], { href: `https://${HOST}/a`, region: 'article' });
  assert.equal(page.links[1].region, 'page');
  assert.equal(page.structured.length, 20);
  for (const nothing of [null, undefined, 'text', 12, []]) assert.equal(boundedPage(nothing).links.length, 0);
  assert.equal(paragraphs('one\n\n two  words \r\n\n'), 'one\ntwo words');
});

test('what the browser runs in a page is one fixed expression that only reads', () => {
  // It's kept as text, so no build step can change it. It has to parse, and it mustn't hold a way to act on a page.
  assert.doesNotThrow(() => new Function(`return ${READ_PAGE}`));
  for (const act of ['click(', 'submit(', 'fetch(', 'XMLHttpRequest', 'cookie', 'localStorage', 'sessionStorage', '.value', 'dispatchEvent', 'scroll', 'focus(', 'location =', 'location.assign', 'window.open', 'eval(', 'innerHTML', 'outerHTML']) {
    assert.equal(READ_PAGE.includes(act), false, act);
  }
});

test('the tab\'s own frame loads only what the guard allows, and anything unexpected is refused, not let by', () => {
  const frames = { main: 'main', inside: new Set(['ad', 'embed']) };
  assert.equal(documentVerdict({ id: 'main', ...frames }, true), 'load');
  assert.equal(documentVerdict({ id: 'main', ...frames }, false), 'refuse_and_tell');
  // A frame known to sit inside the page loads as it would for anyone reading it.
  assert.equal(documentVerdict({ id: 'ad', ...frames }, false), 'load');
  // A frame nothing is known about is held to the tab's own rule, and its refusal isn't taken for the page leaving.
  assert.equal(documentVerdict({ id: 'who-knows', ...frames }, false), 'refuse');
  assert.equal(documentVerdict({ id: 'who-knows', ...frames }, true), 'load');
  assert.equal(documentVerdict({ id: '', main: 'main', inside: new Set() }, false), 'refuse');
  // Even if the tab's own frame were somehow listed as one inside the page, it's still the tab's own.
  assert.equal(documentVerdict({ id: 'main', main: 'main', inside: new Set(['main']) }, false), 'refuse_and_tell');
});

test('one page\'s steps fit inside the deadline the guard holds it to', () => {
  for (const deadline of [PAGE_DEADLINE_MS, 60_000, 10_000, 2_000]) {
    const budget = pageBudget(deadline);
    assert.ok(budget.navigate + budget.settle + budget.read <= deadline, `${deadline}: ${JSON.stringify(budget)}`);
    assert.ok(budget.navigate >= deadline / 2, 'most of it is for the page to load');
  }
  assert.deepEqual(pageBudget(PAGE_DEADLINE_MS), { navigate: 23_500, settle: 1_500, read: 5_000 });
});

test('Chrome is started as it runs for anyone, apart from what the guard needs', () => {
  const run = chromeLaunchOptions(true), signIn = chromeLaunchOptions(false);
  for (const options of [run, signIn]) {
    assert.deepEqual([options.channel, options.headless, options.chromiumSandbox, options.acceptDownloads], ['chrome', false, true, false]);
    // No switch that hides what Chrome is, names a port, or points at a profile other than the one it's given.
    assert.equal(options.args.some(arg => /user-agent|remote-debugging|user-data-dir|headless|no-sandbox|disable-web-security|disable-blink-features/.test(arg)), false);
    for (const off of ['--use-mock-keychain', '--password-store=basic', '--disable-popup-blocking', '--disable-ipc-flooding-protection', '--enable-unsafe-swiftshader', '--unsafely-disable-devtools-self-xss-warnings', '--disable-component-update', '--disable-background-networking']) {
      assert.ok(options.ignoreDefaultArgs.includes(off), off);
    }
    const features = options.args.find(arg => arg.startsWith('--disable-features=')).slice('--disable-features='.length).split(',');
    assert.deepEqual(features, [...FEATURES_OFF]);
    for (const kept of ['HttpsUpgrades', 'HttpsFirstBalancedModeAutoEnable', 'ThirdPartyStoragePartitioning']) assert.equal(features.includes(kept), false, `${kept} stays on`);
    assert.ok(options.args.includes('--deny-permission-prompts'));
  }
  // A run can't register a service worker or open a window. The sign-in window is the person's, and can.
  assert.deepEqual([run.serviceWorkers, run.args.includes('--block-new-web-contents')], ['block', true]);
  assert.deepEqual(['serviceWorkers' in signIn, signIn.args.includes('--block-new-web-contents')], [false, false]);

  // Each switch taken off is one the pinned Playwright really adds, spelled as it spells it, and each feature kept off
  // is one it turns off. A new version that renames one fails here, and not silently in Chrome.
  const playwright = readFileSync(new URL('../node_modules/playwright-core/lib/coreBundle.js', import.meta.url), 'utf8');
  const switches = playwright.slice(playwright.indexOf('chromiumSwitches = (options) => ['), playwright.indexOf('var ConnectionEvents'));
  for (const off of SWITCHES_TAKEN_OFF) assert.ok(switches.includes(`"${off}"`), off);
  const disabled = playwright.slice(playwright.indexOf('disabledFeatures = ['), playwright.indexOf('enabledFeatures = () => ['));
  for (const feature of FEATURES_OFF) assert.ok(disabled.includes(`"${feature}"`), feature);
  // And a service worker a site registered while the person signed in is passed by, so every document reaches the check.
  const engine = readFileSync(new URL('../dist/core/site-browser.js', import.meta.url), 'utf8');
  assert.match(engine, /'Network\.setBypassServiceWorker', \{ bypass: true \}/);
  assert.ok(engine.indexOf('Network.setBypassServiceWorker') < engine.indexOf("'Fetch.enable'"), 'before any page is asked for');
  // A refused document is dropped as aborted. In real Chrome any other reason replaced the page with Chrome's error
  // page, so a page that tried to send the tab on was read as some other page, and three of those ended a run.
  assert.equal(REFUSED_AS, 'Aborted');
  assert.match(engine, /'Fetch\.failRequest', \{ requestId: event\.requestId, errorReason: REFUSED_AS \}/);
  assert.equal(engine.includes('BlockedByClient'), false);
});
