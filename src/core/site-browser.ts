import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { privateDirectory } from './credentials.js';
import { allowedAddress, looksLikeSignIn, MOST_LINKS, type SiteScope } from './site-recipes.js';
import type { SiteLink, SitePage, SiteSearchForm } from './types.js';

/**
 * The app's own browser, for sites a person reads with their sign-in: the installed Google Chrome, with a profile that
 * belongs to the app, driven by Playwright from this process over a pipe. No model takes part in anything here.
 *
 * `SiteBrowser` is the guard. A run is held to one site, and it can only go to a page and read it: nothing here clicks,
 * types, scrolls, or submits a form, and there is no method that could. Every address is checked before the browser is
 * asked to go there and again, inside the browser, before any page loads, so a redirect or a page's own script can't
 * take it anywhere else. One page loads at a time, each with a deadline, with a pause between them, and the browser is
 * closed after each run. What comes back is cut to fixed sizes before anything else sees it.
 *
 * The one exception is the sign-in window, which is the person's: the app opens it at the site and then leaves it
 * alone until they close it.
 */

export type SiteFailure =
  | 'no_browser' | 'browser_busy' | 'not_started' | 'timeout' | 'refused_address' | 'left_site' | 'closed' | 'failed'
  | 'no_text' | 'not_here' | 'challenge' | 'sign_in_needed' | 'teaser' | 'sent_elsewhere';

/** What a person is told, in the app's own words. A page's words, a title, or an address never go in one of these. */
export const SITE_WORDS: Readonly<Record<SiteFailure, string>> = {
  no_browser: 'Google Chrome isn\'t installed on this computer. Install it and try again. fn internet uses the Chrome you have, and never downloads a browser.',
  browser_busy: 'The app\'s browser is already in use. Close its sign-in window, or wait for the collection that\'s running.',
  not_started: 'The app\'s browser couldn\'t start. If Chrome asked for your password, allow it, then try again.',
  timeout: 'A page on this site took too long to load.',
  refused_address: 'That address isn\'t one collection opens.',
  left_site: 'This site sent the browser somewhere else, so nothing was read there.',
  closed: 'The app\'s browser closed before the page was read.',
  failed: 'A page on this site couldn\'t be read.',
  no_text: 'Articles were found on this site, but not their text. It needs a recipe of its own, and those pages won\'t be opened again.',
  not_here: 'A site is collected from its own page, on the computer running fn internet.',
  challenge: 'This site showed a challenge or turned the browser away, so nothing more was opened. Try again later.',
  sign_in_needed: 'This site asked for a sign-in. Sign in to it again, then collect.',
  teaser: 'Several paid articles in a row came back short, as their openings only, so the sign-in has likely ended. Sign in to this site again, then collect.',
  sent_elsewhere: 'This site kept answering with some other page than the article, which usually means it wants a sign-in or is showing a wall. Sign in to it again, then collect.',
};

/** Something a site run couldn't do, or a reason it stopped, as a fixed code with the app's own words. */
export class SiteError extends Error {
  constructor(readonly code: SiteFailure) {
    super(SITE_WORDS[code]);
    this.name = 'SiteError';
  }
}

/** The longest one page may take, the wait between pages, and how long a sign-in window may stay open. */
export const PAGE_DEADLINE_MS = 30_000;
export const PAGE_PAUSE_MS = 3_000;
export const SIGN_IN_MOST_MS = 30 * 60_000;
/** The most of a page's text that is read. The library keeps less, and says when there was more. */
const MOST_TEXT = 200_000;
const META_KEYS = ['og:type', 'og:title', 'og:description', 'og:image', 'description', 'author', 'article:published_time'] as const;

/** A window collection reads through. It has one page, and going to an address and reading it is all it does. */
export interface SiteWindow {
  /** Goes to an address and returns what was read there, which the guard cuts down. Rejects when the page didn't load. */
  read(address: string, deadlineMs: number): Promise<unknown>;
  close(): Promise<void>;
}
/** A window that is the person's. Nothing is done to it but closing it. */
export interface SignInWindow { closed: Promise<void>; close(): Promise<void> }
/** What really moves a browser. The app's is `chromeEngine`, and tests use a stand-in that opens nothing. */
export interface SiteEngine {
  installed(): boolean;
  /**
   * Opens a window for collection, kept out of the way. `allow` is asked before every page the window's one tab would
   * load, including where a redirect or a script sends it, and `turnedAway` hears about each one it refused.
   */
  open(options: { profile: string; allow(address: string, method: string): boolean; turnedAway(address: string): void }): Promise<SiteWindow>;
  /** Opens a window the person can see, at one address, and leaves it alone. */
  show(options: { profile: string; address: string }): Promise<SignInWindow>;
  /** Clears cookies and site storage for the given hosts inside the app's profile when a site is removed. */
  clear?(options: { profile: string; hosts: readonly string[] }): Promise<void>;
}

/** Whether a cookie domain belongs to one of the removed site's hosts (exact match or subdomain). */
export function cookieMatchesHosts(domain: string, hosts: readonly string[]): boolean {
  const clean = domain.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  if (!clean) return false;
  return hosts.some(raw => {
    const host = raw.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
    return Boolean(host) && (clean === host || clean.endsWith(`.${host}`));
  });
}

const text = (value: unknown, most: number): string => typeof value === 'string' ? value.slice(0, most) : '';

/** Cuts what an engine returned to the fixed shape and sizes everything else is written for. Nothing in it is trusted. */
export function boundedPage(raw: unknown): SitePage {
  const page = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const links: SiteLink[] = [];
  if (Array.isArray(page.links)) {
    for (let index = 0; index < page.links.length && links.length < MOST_LINKS; index += 1) {
      const entry = page.links[index] as { href?: unknown; region?: unknown; text?: unknown } | null;
      if (!entry || typeof entry !== 'object' || typeof entry.href !== 'string' || entry.href.length > 2_048) continue;
      const linkText = typeof entry.text === 'string' && entry.text.trim() ? entry.text.slice(0, 200) : undefined;
      links.push({ href: entry.href, region: entry.region === 'article' || entry.region === 'main' ? entry.region : 'page', ...(linkText ? { text: linkText } : {}) });
    }
  }
  const meta: Record<string, string> = {};
  if (page.meta && typeof page.meta === 'object') {
    for (const key of META_KEYS) {
      const value = (page.meta as Record<string, unknown>)[key];
      if (typeof value === 'string') meta[key] = value.slice(0, 2_000);
    }
  }
  const structured = (Array.isArray(page.structured) ? page.structured.slice(0, 20) : []).filter((block): block is string => typeof block === 'string' && block.length <= 200_000);
  const searchHref = typeof page.searchHref === 'string' && page.searchHref.length <= 2_048 ? page.searchHref : null;
  const searchForms: SiteSearchForm[] = [];
  if (Array.isArray(page.searchForms)) {
    for (const entry of page.searchForms.slice(0, 5)) {
      const form = entry as { action?: unknown; param?: unknown; isSearch?: unknown } | null;
      if (!form || typeof form !== 'object' || typeof form.action !== 'string' || typeof form.param !== 'string') continue;
      if (form.action.length > 2_048 || form.param.length > 64) continue;
      searchForms.push({ action: form.action, param: form.param, ...(form.isSearch === true ? { isSearch: true } : {}) });
    }
  }
  const whole = typeof page.text === 'string' ? page.text : '';
  return {
    address: text(page.address, 2_048), status: Number.isInteger(page.status) ? page.status as number : 0, refused: page.refused === true,
    title: text(page.title, 500), links, meta, structured, text: whole.slice(0, MOST_TEXT), textCut: page.textCut === true || whole.length > MOST_TEXT,
    ...(searchHref ? { searchHref } : {}),
    ...(searchForms.length ? { searchForms } : {}),
  };
}

function deadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    work.finally(() => clearTimeout(timer)),
    new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new SiteError('timeout')), ms); }),
  ]);
}

export interface SiteBrowserOptions {
  /** The app's Chrome profile, in the library's folder and out of its backups. */
  profile: string;
  pauseMs?: number;
  deadlineMs?: number;
  /** Replaced in tests, so nothing really waits. */
  wait?: (ms: number) => Promise<void>;
}

/** One run on one site. It goes to pages on that site and reads them, one at a time, and that is all it can do. */
export class SiteRun {
  private reading = false;
  private done = false;
  private pages = 0;
  /** Where the window was last refused, since the read began. */
  turnedAway: string | null = null;

  constructor(private readonly scope: SiteScope, private readonly signInHost: string | null, private readonly window: SiteWindow,
    private readonly timing: { pauseMs: number; deadlineMs: number; wait: (ms: number) => Promise<void> }, private readonly release: () => void) {}

  /** Whether the window may load this, which the browser asks before every page. Only a plain read of the site's own pages. */
  allows(address: string, method: string): boolean {
    return method === 'GET' && allowedAddress(this.scope, address) !== null;
  }

  async read(address: string): Promise<SitePage> {
    const url = allowedAddress(this.scope, address);
    // Nothing the app chooses to open as a section or article carries a query. One would be something a page wrote.
    if (!url || url.search) throw new SiteError('refused_address');
    return this.readValidated(url);
  }

  /** Reads a validated same-host search page URL (which may carry the person's normalized search words in its query). */
  async readSearch(address: string): Promise<SitePage> {
    const url = allowedAddress(this.scope, address);
    if (!url) throw new SiteError('refused_address');
    return this.readValidated(url);
  }

  private async readValidated(url: URL): Promise<SitePage> {
    if (this.done) throw new SiteError('closed');
    if (this.reading) throw new SiteError('browser_busy');
    this.reading = true;
    try {
      if (this.pages > 0) await this.timing.wait(this.timing.pauseMs);
      if (this.done) throw new SiteError('closed');
      this.pages += 1;
      this.turnedAway = null;
      let raw: unknown;
      try {
        // The engine has the same deadline. This one is in case it never answers at all.
        raw = await deadline(this.window.read(url.href, this.timing.deadlineMs), this.timing.deadlineMs + Math.min(5_000, this.timing.deadlineMs));
      } catch (error) {
        const refused = this.turnedAway as string | null;
        if (refused !== null) throw this.away(refused);
        if (error instanceof SiteError && error.code === 'timeout') {
          // A window that didn't answer isn't asked again.
          await this.close();
          throw error;
        }
        throw new SiteError(this.done ? 'closed' : 'failed');
      }
      // The page loaded, and then tried to send the tab on, which was refused. Toward a sign-in, that is the site asking
      // for one. Toward anywhere else it's only a page trying something, and what loaded is still what was asked for.
      const refused = this.turnedAway as string | null;
      if (refused !== null && looksLikeSignIn(refused, this.signInHost)) throw new SiteError('sign_in_needed');
      const page = boundedPage(raw);
      // The browser's own guard has already held it here. This is the same check on what it reported.
      if (!allowedAddress(this.scope, page.address)) throw new SiteError('left_site');
      return page;
    } finally {
      this.reading = false;
    }
  }

  private away(address: string): SiteError {
    return new SiteError(looksLikeSignIn(address, this.signInHost) ? 'sign_in_needed' : 'left_site');
  }

  /** Closes the browser. Safe to call more than once. */
  async close(): Promise<void> {
    if (this.done) return;
    this.done = true;
    try { await this.window.close(); } catch { /* It's gone either way. */ } finally { this.release(); }
  }
}

/** The guard around the app's browser. Only one thing uses it at a time: a run on one site, or the sign-in window. */
export class SiteBrowser {
  private use: { kind: 'collecting' | 'signing_in'; site: string; close(): Promise<void> } | null = null;
  private starting = false;

  constructor(private readonly engine: SiteEngine, private readonly options: SiteBrowserOptions) {}

  installed(): boolean { return this.engine.installed(); }

  /** What the browser is doing, and for which site. */
  busy(): { kind: 'collecting' | 'signing_in'; site: string } | null {
    return this.use ? { kind: this.use.kind, site: this.use.site } : null;
  }

  /** Whether Chrome has run with this profile before. The first time, macOS may ask to let Chrome use the Keychain. */
  started(): boolean { return existsSync(join(this.options.profile, 'Local State')); }

  private begin(): void {
    if (this.use || this.starting) throw new SiteError('browser_busy');
    if (!this.engine.installed()) throw new SiteError('no_browser');
    // Chrome keeps the sign-ins here, so the folder is the person's alone, like the credentials folder.
    privateDirectory(this.options.profile);
    this.starting = true;
  }

  /** Starts a run on one site. `site` names it for `busy`, and `signInHost` is where its sign-in lives, if elsewhere. */
  async run(site: string, scope: SiteScope, signInHost: string | null = null): Promise<SiteRun> {
    this.begin();
    try {
      let run: SiteRun | undefined;
      const window = await this.engine.open({
        profile: this.options.profile,
        allow: (address, method) => run?.allows(address, method) ?? false,
        turnedAway: address => { if (run) run.turnedAway = address; },
      });
      run = new SiteRun(scope, signInHost, window, {
        pauseMs: this.options.pauseMs ?? PAGE_PAUSE_MS, deadlineMs: this.options.deadlineMs ?? PAGE_DEADLINE_MS,
        wait: this.options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
      }, () => { if (this.use?.close === close) this.use = null; });
      const made = run;
      const close = () => made.close();
      this.use = { kind: 'collecting', site, close };
      return run;
    } catch (error) {
      throw error instanceof SiteError ? error : new SiteError('not_started');
    } finally {
      this.starting = false;
    }
  }

  /**
   * Opens the sign-in window at a site, for the person. Nothing here touches the page: the app waits for them to close
   * the window, and closes it itself only after `SIGN_IN_MOST_MS`, so the profile isn't left open for good.
   */
  async signIn(site: string, address: string): Promise<{ closed: Promise<void> }> {
    this.begin();
    try {
      const window = await this.engine.show({ profile: this.options.profile, address });
      const close = () => window.close().catch(() => undefined);
      const use = { kind: 'signing_in' as const, site, close };
      this.use = use;
      const timer = setTimeout(() => { void close(); }, SIGN_IN_MOST_MS);
      timer.unref();
      const closed = window.closed.catch(() => undefined).then(() => { clearTimeout(timer); if (this.use === use) this.use = null; });
      return { closed };
    } catch (error) {
      throw error instanceof SiteError ? error : new SiteError('not_started');
    } finally {
      this.starting = false;
    }
  }

  /**
   * Signs a removed site out of the app's Chrome profile. When no sites remain, removes the profile folder directly
   * without starting Chrome. Returns true if the session was cleared (or never existed), false if Chrome is unavailable
   * while other sites still share the profile.
   */
  async clearSite(site: string, hosts: readonly string[], removeProfile: boolean): Promise<boolean> {
    if (this.use || this.starting) throw new SiteError('browser_busy');
    if (removeProfile) {
      rmSync(this.options.profile, { recursive: true, force: true });
      return true;
    }
    if (!this.started()) return true;
    if (!this.engine.installed() || !this.engine.clear) return false;
    this.starting = true;
    const use = { kind: 'collecting' as const, site, close: async () => undefined };
    this.use = use;
    try {
      await this.engine.clear({ profile: this.options.profile, hosts });
      return true;
    } finally {
      if (this.use === use) this.use = null;
      this.starting = false;
    }
  }

  /** Closes whatever is open, as when the server stops. */
  async stop(): Promise<void> {
    await this.use?.close();
  }
}

/** Where Google Chrome installs itself. The app looks nowhere else, and never downloads a browser. */
function chromePath(): string | null {
  const candidates = process.platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : process.platform === 'win32' ? [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].flatMap(root => root ? [join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')] : [])
    : ['/opt/google/chrome/chrome'];
  return candidates.find(path => existsSync(path)) ?? null;
}

/**
 * What the browser runs in a page to read it: the links, a few `meta` tags, the structured data, and the visible text
 * of the `article` or `main` element. It runs in a world of its own, so the page's scripts can't change what any of it
 * means, and it only reads. It's kept as text so that no build step can change it.
 */
export const READ_PAGE = `(() => {
  const cut = (value, most) => typeof value === 'string' ? value.slice(0, most) : '';
  const links = [];
  const anchors = document.links;
  for (let i = 0; i < anchors.length && links.length < ${MOST_LINKS}; i += 1) {
    const anchor = anchors[i];
    const href = anchor.href;
    if (typeof href !== 'string' || href.length > 2048) continue;
    const label = cut((anchor.innerText || anchor.textContent || '').trim(), 200);
    links.push({ href, region: anchor.closest('article') ? 'article' : anchor.closest('main, [role="main"]') ? 'main' : 'page', ...(label ? { text: label } : {}) });
  }
  const wanted = ${JSON.stringify(META_KEYS)};
  const meta = {};
  const tags = document.querySelectorAll('meta[property], meta[name]');
  for (let i = 0; i < tags.length && i < 500; i += 1) {
    const key = (tags[i].getAttribute('property') || tags[i].getAttribute('name') || '').toLowerCase();
    if (wanted.includes(key) && !Object.prototype.hasOwnProperty.call(meta, key)) meta[key] = cut(tags[i].getAttribute('content'), 2000);
  }
  const structured = [];
  const blocks = document.querySelectorAll('script[type="application/ld+json"]');
  for (let i = 0; i < blocks.length && structured.length < 20; i += 1) {
    const block = blocks[i].textContent;
    if (typeof block === 'string' && block.length <= 200000) structured.push(block);
  }
  const searchLink = document.querySelector('link[rel~="search"][href]');
  const searchHref = searchLink && typeof searchLink.href === 'string' && searchLink.href.length <= 2048 ? searchLink.href : null;
  const searchForms = [];
  const forms = document.querySelectorAll('form');
  for (let i = 0; i < forms.length && searchForms.length < 5; i += 1) {
    const form = forms[i];
    const method = (form.getAttribute('method') || 'get').trim().toLowerCase();
    if (method && method !== 'get') continue;
    const input = form.querySelector('input[type="search"][name], input[type="text"][name], input:not([type])[name]');
    if (!input) continue;
    const param = cut((input.getAttribute('name') || '').trim(), 64);
    if (!param) continue;
    let action = '';
    try { action = new URL(form.getAttribute('action') || location.href, location.href).href; } catch { continue; }
    if (action.length > 2048) continue;
    const role = (form.getAttribute('role') || '').toLowerCase();
    const hints = [input.getAttribute('type') || '', param, input.getAttribute('aria-label') || '', input.getAttribute('placeholder') || '', role].join(' ').toLowerCase();
    searchForms.push({ action, param, isSearch: /search|query|\bq\b/.test(hints) });
  }
  let best = null;
  const articles = document.querySelectorAll('article');
  for (let i = 0; i < articles.length && i < 20; i += 1) {
    const words = articles[i].innerText;
    if (typeof words === 'string' && (best === null || words.length > best.length)) best = words;
  }
  if (best === null) {
    const main = document.querySelector('main, [role="main"]');
    if (main && typeof main.innerText === 'string') best = main.innerText;
  }
  const text = best || '';
  return { title: cut(document.title, 500), links, meta, structured, text: text.slice(0, ${MOST_TEXT}), textCut: text.length > ${MOST_TEXT}, searchHref, searchForms };
})()`;

/** After a page loads: how long it gets to settle, so one that builds itself with scripts has its text, and how long reading it may take. */
const SETTLE_MS = 1_500;
const READ_MS = 5_000;
const LOAD_MS = 15_000;

/**
 * How one page's deadline is shared out, so that going to it, letting it settle, and reading it together never take
 * longer than the deadline the guard holds it to. Going to the page and waiting for it to finish loading share `navigate`.
 */
export function pageBudget(deadlineMs: number): { navigate: number; settle: number; read: number } {
  const read = Math.max(250, Math.min(READ_MS, Math.floor(deadlineMs / 4)));
  const settle = Math.min(SETTLE_MS, Math.floor(deadlineMs / 10));
  return { navigate: Math.max(250, deadlineMs - read - settle), settle, read };
}

/**
 * Switches Playwright adds by default that the app takes off again, so Chrome runs here as it does for anyone, both in
 * the sign-in window and while collecting. Nothing here changes what Chrome says it is.
 */
export const SWITCHES_TAKEN_OFF: readonly string[] = [
  // These two would leave the profile's cookies readable on disk. Without them Chrome encrypts them with the Keychain.
  '--use-mock-keychain', '--password-store=basic',
  // Let a page open windows freely, flood the browser with messages, and reach an unsafe software renderer.
  '--disable-popup-blocking', '--disable-ipc-flooding-protection', '--enable-unsafe-swiftshader',
  // Turns off the warning Chrome shows before something is pasted into its console.
  '--unsafely-disable-devtools-self-xss-warnings',
  // Stop Chrome keeping itself current and checking pages: its revocation lists, and Safe Browsing, which is what
  // warns a person about a fake sign-in page.
  '--disable-component-update', '--disable-background-networking',
  // Only for tests that type before a page is ready, resend forms without asking, or compare colors.
  '--allow-pre-commit-input', '--disable-prompt-on-repost', '--force-color-profile=srgb',
];
/**
 * The Chrome features that stay off, which replaces Playwright's own list. Its list also turns off Chrome's upgrade to
 * HTTPS and its partitioning of third-party storage, which a person signing in to a site should keep, so those three
 * names are left out here. What remains is what Playwright needs to follow a navigation, and Chrome's own start-up
 * requests to Google, which this profile has no use for.
 */
export const FEATURES_OFF: readonly string[] = [
  'AvoidUnnecessaryBeforeUnloadCheckSync', 'DestroyProfileOnBrowserClose', 'LensOverlay', 'MediaRouter', 'PaintHolding',
  // Chrome otherwise ends a cross-origin redirect while requests are being checked, which the guard always does.
  'AvoidCorsURLLoaderRestartOnRedirect', 'TcpPortRandomizationWin',
  'OptimizationHints', 'NetworkTimeServiceQuerying', 'AimEnabled', 'PreconnectToSearch',
];

/**
 * How Chrome is started. `collecting` is a run the guard holds: service workers can't be registered, and a page can't
 * open a window at all. The sign-in window gets neither, because it's the person's, and a site's own sign-in may use both.
 */
export function chromeLaunchOptions(collecting: boolean) {
  return {
    // The Chrome this computer already has, as a real window, with its sandbox on. Playwright reaches it over a pipe.
    channel: 'chrome', headless: false, chromiumSandbox: true, viewport: null,
    ignoreDefaultArgs: [...SWITCHES_TAKEN_OFF],
    args: [
      // Chrome reads the last of a repeated switch, so this list is the one in force.
      `--disable-features=${FEATURES_OFF.join(',')}`,
      // Chrome answers no to anything a page asks permission for, without showing a prompt.
      '--deny-permission-prompts',
      ...(collecting ? ['--block-new-web-contents'] : []),
    ],
    acceptDownloads: false,
    ...(collecting ? { serviceWorkers: 'block' as const } : {}),
    // The server closes the browser when it stops. Playwright's own handlers would end this process instead.
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    timeout: PAGE_DEADLINE_MS,
  };
}

async function launch(profile: string, collecting: boolean) {
  const { chromium } = await import('playwright-core');
  return chromium.launchPersistentContext(profile, chromeLaunchOptions(collecting));
}

/**
 * What to do with a document a frame is about to load. The tab's own frame loads only what the guard allows, and a
 * refusal there is told to the run. A frame known to sit inside the page loads as it would for anyone reading it. A
 * frame nothing is known about is held to the same rule as the tab's own, so anything unexpected is refused, not let by.
 */
export function documentVerdict(frame: { id: string; main: string; inside: ReadonlySet<string> }, allowed: boolean): 'load' | 'refuse' | 'refuse_and_tell' {
  if (frame.id !== frame.main && frame.inside.has(frame.id)) return 'load';
  if (allowed) return 'load';
  return frame.id === frame.main ? 'refuse_and_tell' : 'refuse';
}
/** How a refused document is failed. See where it's used. */
export const REFUSED_AS = 'Aborted';
/** The most frames inside a page that are kept track of. Past it they're forgotten, and so held to the tab's own rule. */
const MOST_FRAMES = 2_000;

/** The app's engine: the installed Google Chrome, driven by Playwright. Tests never reach it. */
export const chromeEngine: SiteEngine = {
  installed: () => chromePath() !== null,

  async open({ profile, allow, turnedAway }) {
    const context = await launch(profile, true);
    try {
      const open = context.pages();
      const page = open[0] ?? await context.newPage();
      // One tab. Any other that Chrome brought back is closed before anything loads in it again.
      for (const other of open.slice(1)) await other.close().catch(() => undefined);
      const cdp = await context.newCDPSession(page);
      // Out of the way. A window that can't be minimized is still only a window.
      try {
        const { windowId } = await cdp.send('Browser.getWindowForTarget');
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
      } catch { /* Left where it opened. */ }
      // Chrome is told not to open windows at all. One that opens anyway is closed, and nothing a page asks is answered yes.
      context.on('page', other => { if (other !== page) void other.close().catch(() => undefined); });
      page.on('dialog', dialog => { void dialog.dismiss().catch(() => undefined); });
      page.on('download', download => { void download.cancel().catch(() => undefined); });
      page.on('filechooser', () => { /* Taken from Chrome, and never answered. */ });
      // A service worker a site registered in the sign-in window would answer navigations itself, where nothing here
      // sees them. Every request goes past it, to the network, and so through the check below.
      await cdp.send('Network.enable');
      await cdp.send('Network.setBypassServiceWorker', { bypass: true });
      // Which frames sit inside the page, so that only they load freely.
      const { frameTree } = await cdp.send('Page.getFrameTree');
      const main = frameTree.frame.id;
      const inside = new Set<string>();
      cdp.on('Page.frameAttached', event => {
        if (!event.parentFrameId || event.frameId === main) return;
        if (inside.size >= MOST_FRAMES) inside.clear();
        inside.add(event.frameId);
      });
      cdp.on('Page.frameDetached', event => { if (event.reason !== 'swap') inside.delete(event.frameId); });
      await cdp.send('Page.enable');
      // Every document this tab would load stops here first, each step of a redirect included, which a Playwright
      // route doesn't see.
      cdp.on('Fetch.requestPaused', event => {
        const verdict = documentVerdict({ id: event.frameId, main, inside }, allow(event.request.url, event.request.method));
        if (verdict === 'load') {
          void cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => undefined);
          return;
        }
        if (verdict === 'refuse_and_tell') turnedAway(event.request.url);
        // Refused as aborted, which is the one way Chrome drops a navigation and leaves the page as it was. Any other
        // reason puts Chrome's own error page in the tab, so a page that tried to send the tab on could no longer be read.
        void cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: REFUSED_AS }).catch(() => undefined);
      });
      // A password box from the server is a prompt like any other, and gets no answer.
      cdp.on('Fetch.authRequired', event => {
        void cdp.send('Fetch.continueWithAuth', { requestId: event.requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(() => undefined);
      });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }], handleAuthRequests: true });
      return {
        async read(address, deadlineMs) {
          const budget = pageBudget(deadlineMs);
          const started = Date.now();
          const response = await page.goto(address, { waitUntil: 'domcontentloaded', timeout: budget.navigate });
          const left = Math.min(LOAD_MS, budget.navigate - (Date.now() - started));
          if (left > 0) await page.waitForLoadState('load', { timeout: left }).catch(() => undefined);
          await new Promise(resolve => setTimeout(resolve, budget.settle));
          const world = await cdp.send('Page.createIsolatedWorld', { frameId: main, worldName: 'fn-internet-read' });
          const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression: READ_PAGE, contextId: world.executionContextId, returnByValue: true, timeout: budget.read });
          if (exceptionDetails) throw new SiteError('failed');
          return {
            ...(result.value && typeof result.value === 'object' ? result.value as Record<string, unknown> : {}),
            address: page.url(), status: response?.status() ?? 0,
            // Cloudflare says so in a header when it serves a challenge in place of the page.
            refused: response?.headers()['cf-mitigated'] === 'challenge',
          };
        },
        close: () => context.close(),
      };
    } catch (error) {
      await context.close().catch(() => undefined);
      throw error;
    }
  },

  async show({ profile, address }) {
    const context = await launch(profile, false);
    const closed = new Promise<void>(resolve => context.on('close', () => resolve()));
    // The window is the person's from here. On a Mac, closing its last tab leaves Chrome running, so that is noticed
    // and Chrome is closed, which is the only thing done to it.
    const watch = (page: { on(event: 'close', listener: () => void): unknown }) => page.on('close', () => { if (!context.pages().length) void context.close().catch(() => undefined); });
    context.on('page', watch);
    const first = context.pages()[0] ?? await context.newPage();
    watch(first);
    void first.goto(address).catch(() => undefined);
    return { closed, close: () => context.close() };
  },

  async clear({ profile, hosts }) {
    if (!hosts.length || !existsSync(join(profile, 'Local State'))) return;
    const context = await launch(profile, true);
    try {
      const page = context.pages()[0] ?? await context.newPage();
      const cdp = await context.newCDPSession(page);
      try {
        const { windowId } = await cdp.send('Browser.getWindowForTarget');
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
      } catch { /* Left where it opened. */ }
      const { cookies } = await cdp.send('Storage.getCookies');
      for (const cookie of cookies) {
        if (!cookieMatchesHosts(cookie.domain, hosts)) continue;
        await cdp.send('Network.deleteCookies', { name: cookie.name, domain: cookie.domain, path: cookie.path }).catch(() => undefined);
      }
      for (const host of new Set(hosts.map(entry => entry.trim().toLowerCase()).filter(Boolean))) {
        await cdp.send('Storage.clearDataForOrigin', { origin: `https://${host}`, storageTypes: 'all' }).catch(() => undefined);
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  },
};

/**
 * Proves a packaged server holds Playwright's library whole, and says whether Google Chrome is on this computer. It
 * starts no browser and opens no profile, so it shows no dialog.
 */
export async function checkSiteBrowser(): Promise<{ ok: boolean; detail: string; chrome: boolean }> {
  try {
    const { chromium } = await import('playwright-core');
    if (typeof chromium?.launchPersistentContext !== 'function') throw new Error('Playwright loaded without its Chrome launcher.');
    return { ok: true, detail: 'Playwright loaded. No browser was started.', chrome: chromeEngine.installed() };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message.slice(0, 300) : 'Playwright could not be loaded.', chrome: false };
  }
}
