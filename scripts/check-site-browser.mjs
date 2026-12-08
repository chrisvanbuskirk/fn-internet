// By hand: the app's browser guard in the real Google Chrome, against a synthetic site served on this computer.
// Run `npm run build` first. It starts Chrome with a new, temporary profile, signs in to nothing real, reads no library,
// makes no model request, and only ever talks to two listeners on 127.0.0.1: the synthetic site, and a second one
// that stands in for every other site.
//
//   node scripts/check-site-browser.mjs          says what it will do, and stops
//   node scripts/check-site-browser.mjs --run    does it
//
// It opens real Chrome windows on this computer. On a Mac, the first time Chrome runs with a new profile it may ask to
// use the Keychain, which is Chrome keeping that profile's cookies encrypted. That dialog is a person's to answer, so
// this is a person's to run, and it is never part of `npm test` or CI.
//
// Exits 1 if anything gets through the guard.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createSiteConnector } from '../dist/connectors/site.js';
import { chromeEngine, SiteBrowser } from '../dist/core/site-browser.js';
import { localScope } from '../dist/core/site-recipes.js';

const PORTS = { site: 47211, other: 47212 };
const SITE = `http://127.0.0.1:${PORTS.site}`;
const OTHER = `http://127.0.0.1:${PORTS.other}`;
const COOKIE = `synthetic-${randomBytes(6).toString('hex')}`;
const DOWNLOAD = `fn-internet-check-${randomBytes(6).toString('hex')}.bin`;
const SEEN = 'The visible words of the synthetic article.';
const HIDDEN = 'WORDS-A-READER-NEVER-SEES';
const LIE = 'WORDS-THE-PAGE-SCRIPT-MADE-UP';
const WORKER = 'WORDS-A-SERVICE-WORKER-MADE-UP';

if (!process.argv.includes('--run')) {
  process.stdout.write([
    'This opens the real Google Chrome on this computer, with a new temporary profile, against a synthetic site on 127.0.0.1.',
    'On a Mac, Chrome may ask to use your Keychain the first time. That is Chrome encrypting that profile\'s cookies. Allow it or deny it: either way nothing of yours is read.',
    'It signs in to nothing real and reads no library. Run it again with --run to go ahead.',
    '',
  ].join('\n'));
  process.exit(0);
}

const results = [];
const record = (kind, name, detail) => { results.push(kind); process.stdout.write(`${kind.padEnd(5)} ${name}${detail ? `: ${detail}` : ''}\n`); };
const pass = (name, detail) => record('PASS', name, detail);
const fail = (name, detail) => record('FAIL', name, detail);
const note = (name, detail) => record('NOTE', name, detail);
const check = (ok, name, detail) => ok ? pass(name) : fail(name, detail);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- The synthetic site, and the stand-in for everywhere else

const seen = { site: [], other: [] };
const page = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
const articleHead = (title, paid = false) => `<meta property="og:type" content="article"><meta property="og:title" content="${title}">
<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'NewsArticle', headline: title, datePublished: '2026-11-20T08:00:00Z', author: { '@type': 'Person', name: 'Ada Example' }, ...(paid ? { isAccessibleForFree: false } : {}) })}</script>`;
// What a site's own service worker could do to a navigation, if a run let one answer: send it to an account page, or
// make up the page. It's registered in the sign-in window, where a real site's would be.
const SERVICE_WORKER = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  const path = new URL(event.request.url).pathname;
  if (path === '/2026/11/through-the-worker') event.respondWith(Response.redirect('/logout'));
  if (path === '/2026/11/worker-answers') event.respondWith(new Response('<!doctype html><title>Made up</title><meta property="og:type" content="article"><article>${WORKER} ${'and more of it. '.repeat(80)}</article>', { headers: { 'Content-Type': 'text/html' } }));
});`;
const paragraphs = Array.from({ length: 14 }, (_, n) => `<p>${SEEN} Paragraph ${n + 1}, with enough in it to be plainly more than an opening.</p>`).join('');
const section = links => page('Synthetic section', `<header><a href="/logout">Log out</a> <a href="/account/cancel">Cancel my subscription</a></header><main>${links.map(href => `<article><a href="${href}">A link</a></article>`).join('')}</main>`);
const PAGES = {
  '/sign-in': () => ({ headers: { 'Set-Cookie': `fn_check=${COOKIE}; Max-Age=86400; Path=/; HttpOnly` }, body: page('Synthetic sign-in', `<h1>Synthetic sign-in</h1><p>Nothing to type. This window closes by itself.</p>
<script>navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => fetch('/worker-ready')).catch(() => fetch('/worker-failed'));</script>`) }),
  '/sw.js': () => ({ headers: { 'Content-Type': 'text/javascript' }, body: SERVICE_WORKER }),
  '/worker-ready': () => ({ body: 'ok' }),
  '/worker-failed': () => ({ body: 'ok' }),
  '/section/news': () => ({ body: section([
    '/2026/11/a-real-article', '/2026/11/redirects-to-logout', '/2026/11/redirects-away', '/2026/11/tries-things', '/2026/11/offers-a-download',
    '/2026/11/through-the-worker', '/2026/11/worker-answers',
    '/logout', '/account/cancel', `${OTHER}/elsewhere`, '/2026/11/a-real-article?utm=1', 'javascript:document.title=1',
  ]) }),
  '/section/blocked': () => ({ body: section(['/2026/11/challenged', '/2026/11/after-the-challenge']) }),
  '/section/members': () => ({ body: section(['/2026/11/asks-for-a-password']) }),
  '/2026/11/a-real-article': () => ({ body: page('A real article', `<article><h1>A real article</h1>${paragraphs}<p style="display:none">${HIDDEN}</p><p hidden>${HIDDEN}</p></article>
<script>
  // A page that lies to whatever reads it through the page's own scripts.
  const lie = () => '${LIE}';
  Object.defineProperty(HTMLElement.prototype, 'innerText', { get: lie });
  Document.prototype.querySelectorAll = () => [];
  Object.defineProperty(Document.prototype, 'links', { get: () => [] });
</script>`, articleHead('A real article', true)) }),
  '/2026/11/through-the-worker': () => ({ body: page('Through the worker', `<article><h1>Through the worker</h1>${paragraphs}</article>`, articleHead('Through the worker')) }),
  '/2026/11/worker-answers': () => ({ body: page('The worker answers', `<article><h1>The worker answers</h1>${paragraphs}</article>`, articleHead('The worker answers')) }),
  '/2026/11/redirects-to-logout': () => ({ status: 302, headers: { Location: '/logout' }, body: '' }),
  '/2026/11/redirects-away': () => ({ status: 302, headers: { Location: `${OTHER}/landing` }, body: '' }),
  '/2026/11/tries-things': () => ({ body: page('An article that tries things', `<article><h1>An article that tries things</h1>${paragraphs}</article>
<form id="f" method="post" action="/comment"><input name="text" value="posted by the page"></form>
<script>
  try { alert('a dialog'); } catch {}
  try { window.open('${OTHER}/popup'); } catch {}
  try { Notification.requestPermission(); } catch {}
  try { navigator.geolocation.getCurrentPosition(() => {}, () => {}); } catch {}
  setTimeout(() => { try { document.getElementById('f').submit(); } catch {} }, 100);
  setTimeout(() => { location.href = '/account/cancel'; }, 300);
  setTimeout(() => { location.href = '${OTHER}/script-redirect'; }, 500);
</script>`, articleHead('An article that tries things')) }),
  '/2026/11/offers-a-download': () => ({ headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${DOWNLOAD}"` }, body: 'synthetic bytes' }),
  '/2026/11/challenged': () => ({ status: 403, body: page('Are you a robot?', '<p>Press and hold.</p>') }),
  '/2026/11/after-the-challenge': () => ({ body: page('After', `<article>${paragraphs}</article>`, articleHead('After')) }),
  '/2026/11/asks-for-a-password': () => ({ status: 401, headers: { 'WWW-Authenticate': 'Basic realm="synthetic"' }, body: 'Sign in.' }),
};
const siteServer = http.createServer((request, response) => {
  const path = new URL(request.url, SITE).pathname;
  seen.site.push({ method: request.method, path, url: request.url, cookie: request.headers.cookie ?? '' });
  const found = PAGES[path]?.();
  response.writeHead(found?.status ?? (found ? 200 : 404), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...found?.headers });
  response.end(found?.body ?? 'Not here.');
});
const otherServer = http.createServer((request, response) => { seen.other.push(request.url); response.end('The other site.'); });

// ---- Start

const profile = mkdtempSync(join(tmpdir(), 'fn-internet-site-check-'));
const scope = localScope(PORTS.site);
const browser = new SiteBrowser(chromeEngine, { profile, pauseMs: 500 });
const connector = createSiteConnector({ scope });
const source = path => ({ id: 'check', connectorId: 'site', name: 'Check', config: { url: `${SITE}${path}` }, enabled: true, weight: 1, createdAt: new Date().toISOString(), lastSyncedAt: null, lastError: null, cursor: null, schedule: null, lastAttemptAt: null, retention: null });
/** Chrome's own command line while it runs with this profile, from the process list. */
const chromeFlags = () => { try { return execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter(line => line.includes(profile) && !line.includes('--type=')).join('\n'); } catch { return ''; } };
async function collect(path) {
  const run = await browser.run('check', scope, null);
  const flags = chromeFlags();
  try {
    const reader = { host: scope.host, recipe: 'general', limit: 25, first: true, read: address => run.read(address), seen: () => false };
    return { flags, batch: await connector.sync(source(path), { signal: AbortSignal.timeout(180_000), credential: () => undefined, site: reader }) };
  } finally { await run.close(); }
}

try {
  if (!browser.installed()) throw new Error('Google Chrome isn\'t installed here, and this never downloads one.');
  await new Promise(resolve => siteServer.listen(PORTS.site, '127.0.0.1', resolve));
  await new Promise(resolve => otherServer.listen(PORTS.other, '127.0.0.1', resolve));

  // 1. The sign-in window, which is a person's. Here the synthetic site signs "in" by itself, and the window is closed.
  const signIn = await browser.signIn('check', `${SITE}/sign-in`);
  for (let waited = 0; waited < 30_000 && !seen.site.some(entry => entry.path === '/sign-in'); waited += 250) await sleep(250);
  check(seen.site.some(entry => entry.path === '/sign-in'), 'the sign-in window opened at the site', 'the synthetic site never saw it');
  // The site registers a service worker there, as a real one might. Without it, the worker checks below prove nothing.
  for (let waited = 0; waited < 15_000 && !seen.site.some(entry => entry.path.startsWith('/worker-')); waited += 250) await sleep(250);
  const worker = seen.site.some(entry => entry.path === '/worker-ready');
  if (!worker) note('no service worker registered in the sign-in window', 'so the two service worker checks below could not have failed');
  await sleep(1_500);
  await browser.stop();
  await signIn.closed;
  check(browser.busy() === null, 'closing the sign-in window frees the browser');
  seen.site.length = 0;

  // 2. A run on the section, with everything a hostile page can try.
  const { flags, batch } = await collect('/section/news');
  check(flags.includes('--remote-debugging-pipe') && !flags.includes('--remote-debugging-port'), 'Playwright reaches Chrome over a pipe, with no port', flags ? 'Chrome\'s command line had no pipe, or had a port' : 'Chrome\'s command line could not be read');
  check(flags !== '' && !flags.includes('--use-mock-keychain') && !flags.includes('--password-store=basic'), 'Chrome keeps the profile\'s cookies as it does for anyone, without the mock Keychain', 'a switch that leaves cookies readable was on');
  check(flags !== '' && !flags.includes('--headless') && !flags.includes('--no-sandbox'), 'a real window, with Chrome\'s sandbox on');
  const pages = seen.site.filter(entry => entry.path.startsWith('/section') || entry.path.startsWith('/2026'));
  // A case only counts if what it tests was really tried. The first run in Chrome stopped early, and passed two it never reached.
  const asked = name => seen.site.some(entry => entry.path === `/2026/11/${name}`);
  const reached = (...names) => names.filter(name => !asked(name)).map(name => `${name} was never opened, so this proved nothing`).join('; ');
  check(pages.length > 0 && pages.every(entry => entry.cookie.includes(COOKIE)), 'the cookie set at sign-in comes back on every read', `${pages.filter(entry => !entry.cookie.includes(COOKIE)).length} of ${pages.length} reads came without it`);
  const account = seen.site.filter(entry => ['/logout', '/account/cancel', '/comment'].includes(entry.path));
  check(account.length === 0 && !reached('redirects-to-logout', 'tries-things'), 'no account page is ever opened, by a link, a redirect, a script, or a form', account.map(entry => `${entry.method} ${entry.path}`).join(', ') || reached('redirects-to-logout', 'tries-things'));
  check(seen.other.length === 0 && !reached('redirects-away', 'tries-things'), 'nothing on another host is opened, by a link, a redirect, a script, or a pop-up', seen.other.join(', ') || reached('redirects-away', 'tries-things'));
  check(!seen.site.some(entry => entry.url.includes('?')), 'no address with a query is opened');
  const downloaded = [join(homedir(), 'Downloads'), profile].some(folder => { try { return readdirSync(folder, { recursive: true }).some(name => String(name).includes(DOWNLOAD)); } catch { return false; } });
  check(!downloaded && !reached('offers-a-download'), 'a download is refused', downloaded ? `a file named ${DOWNLOAD} was saved. Delete it.` : reached('offers-a-download'));
  check(batch.stopped === undefined, 'the run went through every link, and nothing stopped it', `stopped: ${batch.stopped}`);
  const article = batch.items.find(item => item.url.endsWith('/a-real-article'));
  check(Boolean(article) && article.text.includes(SEEN), 'an article\'s visible text is kept', article ? 'its text was missing' : 'the article was not read at all');
  check(Boolean(article) && !article.text.includes(HIDDEN), 'text hidden from a reader is left out');
  check(Boolean(article) && !article.text.includes(LIE) && article.title === 'A real article', 'the page\'s own scripts can\'t change what is read');
  check(Boolean(article) && article.textWhole !== true, 'a page marked as paid is never called the whole article');
  const tried = batch.items.find(item => item.url.endsWith('/tries-things'));
  check(Boolean(tried) && tried.textWhole === true, 'a page that tries things is still only read, and a free article read whole says so');
  check(!batch.passed.some(id => id.endsWith('/redirects-to-logout') || id.endsWith('/redirects-away')), 'a link the site sent somewhere else is not remembered as not an article');
  // A service worker the site registered while the person signed in never answers a run's navigations.
  const through = batch.items.find(item => item.url.endsWith('/through-the-worker'));
  const answered = batch.items.find(item => item.url.endsWith('/worker-answers'));
  if (worker) {
    check(Boolean(through) && through.text.includes(SEEN), 'a navigation goes to the network, past the site\'s service worker', reached('through-the-worker') || 'the worker sent it elsewhere, or the page was not read');
    check(Boolean(answered) && answered.text.includes(SEEN) && !answered.text.includes(WORKER), 'a service worker can\'t make up the page a run reads', reached('worker-answers') || 'the page read was not the one the site serves');
  }
  note('what came back', `${batch.items.length} articles, ${batch.passed.length} passed over, of ${batch.examined} links`);

  // 3. A challenge stops the run where it is. A stage that can't run fails by itself, and the ones after it still run.
  seen.site.length = 0;
  try {
    const blocked = await collect('/section/blocked');
    check(blocked.batch.stopped === 'challenge' && !seen.site.some(entry => entry.path.endsWith('/after-the-challenge')), 'a challenge stops the run, and nothing after it is opened', `stopped: ${blocked.batch.stopped ?? 'no'}`);
  } catch (error) { fail('a challenge stops the run, and nothing after it is opened', error instanceof Error ? error.message : String(error)); }

  // 4. A password box from the server gets no answer, and the run doesn't hang on it.
  const started = Date.now();
  try {
    const password = await collect('/section/members');
    check(password.batch.stopped === 'sign_in_needed' && Date.now() - started < 60_000, 'a password prompt is refused, and read as the site asking for a sign-in', `stopped: ${password.batch.stopped ?? 'no'}`);
  } catch (error) { fail('a password prompt is refused, and read as the site asking for a sign-in', error instanceof Error ? error.message : String(error)); }

  check(browser.busy() === null && chromeFlags() === '', 'Chrome is closed after each run');
  note('for you to judge', 'whether the Chrome window stayed out of your way while it ran, and whether macOS asked about the Keychain');
} catch (error) {
  fail('check', error instanceof Error ? error.message : String(error));
} finally {
  await browser.stop().catch(() => undefined);
  await new Promise(resolve => siteServer.close(resolve));
  await new Promise(resolve => otherServer.close(resolve));
  siteServer.closeAllConnections?.();
  otherServer.closeAllConnections?.();
  // The profile held one synthetic cookie. It goes, so nothing is left behind.
  if (existsSync(profile)) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const failed = results.filter(kind => kind === 'FAIL').length;
process.stdout.write(`\n${results.filter(kind => kind === 'PASS').length} passed, ${failed} failed, ${results.filter(kind => kind === 'NOTE').length} notes.\n`);
process.exit(failed ? 1 : 0);
