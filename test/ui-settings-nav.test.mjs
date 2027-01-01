import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { SETTINGS_ENTRIES, SETTINGS_GROUPS, SETTINGS_ITEMS, searchSettings, settingsAnchorFromHash, searchSourceSettings, settingsItem, settingsSectionFromHash } from '../ui/src/lib/settings-nav.ts';
import { connectionsSectionFromHash, sourceSettingsIdFromHash } from '../ui/src/lib/connections-nav.ts';
import { routeFromHash } from '../ui/src/lib/routes.ts';

test('settings groups and items cover every section without duplicates and every section is searchable', () => {
  const groupIds = new Set(SETTINGS_GROUPS.map(group => group.id));
  const ids = new Set();
  for (const item of SETTINGS_ITEMS) {
    assert.ok(groupIds.has(item.group), `unknown group ${item.group}`);
    assert.ok(!ids.has(item.id), `duplicate section ${item.id}`);
    ids.add(item.id);
    assert.equal(settingsItem(item.id).label, item.label);
    assert.ok(
      SETTINGS_ENTRIES.some(entry => entry.section === item.id),
      `section ${item.id} has no searchable entry`,
    );
  }
  assert.equal(ids.size, 12);
});

test('search and the settings pages agree: every entry has somewhere to land, every openSettings anchor exists, and every part of a page has an entry', () => {
  const read = folder => readdirSync(new URL(`../ui/src/${folder}/`, import.meta.url)).filter(name => name.endsWith('.tsx'))
    .map(name => readFileSync(new URL(`../ui/src/${folder}/${name}`, import.meta.url), 'utf8'));
  const code = [...read('views'), ...read('components')].join('\n');
  // Dynamic ids made from a name: a section's refresh hours, an account card, and individual API provider cards.
  const anchors = new Set([
    ...[...code.matchAll(/id="(settings-[a-z-]+)"/g)].map(match => match[1]),
    // A part of a page a chat can show too, which has no id there: id={part ? undefined : 'settings-...'}.
    ...[...code.matchAll(/id=\{[a-zA-Z]+ \? undefined : '(settings-[a-z-]+)'\}/g)].map(match => match[1]),
    ...[...code.matchAll(/<SectionRefresh section="([a-z]+)"(?:\s+onlyIfCustom)?\s*\/>/g)].map(match => `settings-${match[1]}-refresh`),
    ...['x', 'youtube'].map(provider => `settings-${provider}-account`),
    ...['anthropic', 'brave', 'firecrawl', 'perplexity', 'elevenlabs', 'openai'].map(provider => `settings-provider-${provider}`),
  ]);
  assert.ok(code.includes('id={id ?? `settings-${section}-refresh`}'));
  assert.ok(code.includes('id={`settings-${account.provider}-account`}'));
  assert.ok(code.includes('id={`settings-provider-${provider.id}`}'));
  const found = new Set(SETTINGS_ENTRIES.flatMap(entry => entry.anchor ?? []));
  assert.deepEqual([...found].filter(anchor => !anchors.has(anchor)), [], 'entries that land nowhere');
  assert.deepEqual([...anchors].filter(anchor => !found.has(anchor)), [], 'parts of a page nobody can search for');

  // Every openSettings(section, 'settings-...') call in the UI must target a real anchor.
  const openAnchors = [...code.matchAll(/openSettings\([^)]*'(settings-[a-z-]+)'/g)].map(match => match[1]);
  assert.ok(openAnchors.includes('settings-cloud-voices'));
  assert.deepEqual(openAnchors.filter(anchor => !anchors.has(anchor)), [], 'openSettings calls targeting missing anchors');

  // The rest are elsewhere in the app.
  const elsewhere = SETTINGS_ENTRIES.filter(entry => !entry.section);
  assert.deepEqual([...new Set(elsewhere.map(entry => entry.hash))].sort(), ['agent', 'automations', 'connections/connected', 'connections/opml', 'shortcuts']);
  assert.equal(new Set(SETTINGS_ENTRIES.map(entry => entry.label)).size, SETTINGS_ENTRIES.length);
});

test('settingsSectionFromHash maps every alias, fallback, and migrated account/podcast hash', () => {
  const cases = [
    ['#settings', 'general'],
    ['#settings/', 'general'],
    ['#settings/general', 'general'],
    ['#settings/home', 'home'],
    ['#settings/podcasts', 'podcasts'],
    ['settings/tools', 'podcasts'],
    ['#settings/library', 'library'],
    ['#settings/refresh', 'library'],
    ['#settings/storage', 'library'],
    ['#settings/backups', 'library'],
    ['#settings/agent', 'agent'],
    ['#settings/providers', 'providers'],
    ['#settings/accounts', 'account-x'],
    ['#settings/account-x', 'account-x'],
    ['#settings/accounts/x', 'account-x'],
    ['#settings/account-youtube', 'account-youtube'],
    ['#settings/accounts/youtube', 'account-youtube'],
    ['#settings/account-bluesky', 'account-bluesky'],
    ['#settings/accounts/bluesky', 'account-bluesky'],
    ['#settings/account-mastodon', 'account-mastodon'],
    ['#settings/accounts/mastodon', 'account-mastodon'],
    ['#settings/devices', 'devices'],
    ['#settings/remote', 'devices'],
    ['#settings/server', 'server'],
    ['#settings/keys', 'server'],
    ['#settings/about', 'server'],
    ['#settings/updates', 'server'],
    // Unknown settings sub-paths fall back cleanly to general (never blank).
    ['#settings/unknown', 'general'],
    ['  #SETTINGS/PODCASTS  ', 'podcasts'],
    // Migrated account & podcast connection hashes resolve inside the unified Settings modal.
    ['#connection/x', 'account-x'],
    ['#connection/youtube', 'account-youtube'],
    ['#connection/bluesky', 'account-bluesky'],
    ['#connection/mastodon', 'account-mastodon'],
    ['#connection/podcasts', 'podcasts'],
    ['#connection/websites', 'library'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(settingsSectionFromHash(input), expected, `expected ${input} -> ${expected}`);
  }

  // An address for a part of a page lands on that part.
  for (const [input, anchor] of [['#settings/about', 'settings-about'], ['settings/updates', 'settings-about'], ['#settings/keys', 'settings-keys'], ['#settings/backups/', 'settings-backups'], ['#settings/server', undefined], ['#today', undefined]]) {
    assert.equal(settingsAnchorFromHash(input), anchor, `expected ${input} -> ${anchor}`);
  }

  // Empty, content views, and per-source pages are not Settings modal routes.
  for (const nonSettings of ['', '#', '   ', '#today', '#connections', '#connection/source/rss-1']) {
    assert.equal(settingsSectionFromHash(nonSettings), null, `expected ${nonSettings} -> null`);
  }
});

test('routeFromHash aligns with settingsSectionFromHash on case, whitespace, and fallbacks', () => {
  assert.deepEqual(routeFromHash('#settings'), { view: 'settings', sourceId: null, settingsSection: 'general' });
  assert.deepEqual(routeFromHash('#settings/podcasts'), { view: 'settings', sourceId: null, settingsSection: 'podcasts' });
  assert.deepEqual(routeFromHash(' #SETTINGS/PODCASTS '), { view: 'settings', sourceId: null, settingsSection: 'podcasts' });
  assert.deepEqual(routeFromHash('#settings/unknown'), { view: 'settings', sourceId: null, settingsSection: 'general' });
});

test('typing what you are after finds it first', () => {
  const first = {
    'dark mode': 'Appearance',
    'font size': 'Text size',
    'reading speed': 'Read aloud & voices',
    'realtime voice': 'Read aloud & voices',
    quit: 'Keep the server running after you quit',
    'set up': 'Setup guide',
    refresh: 'Scheduled work & default refresh',
    'run scheduled work': 'Scheduled work & default refresh',
    retention: 'Storage & default keep rule',
    'delete old items': 'Storage & default keep rule',
    'websites refresh': 'Websites refresh & keep rule',
    'refresh youtube': 'YouTube refresh & keep rule',
    'backup folder': 'Library backups',
    icloud: 'Library backups',
    transcribe: 'Downloads & transcripts for every show',
    'auto chapters': 'Downloads & transcripts for every show',
    whisper: 'Whisper models & FFmpeg',
    'playback speed': 'Playback for every show',
    'skip ads': 'Playback for every show',
    'skip intro': 'Skip intro & outro',
    notifications: 'Release alerts',
    'turn off notifications': 'Release alerts',
    priority: 'Name, folder & priority of a source',
    'full text': 'Fetch full text',
    pause: 'Refresh, keep, or pause one source',
    ollama: 'Local or Tailscale model',
    'default agent': 'Agent & model for a chat',
    'api key': 'Anthropic API key',
    'claude search': 'Web search (Local models)',
    spending: 'X collecting & daily allowance',
    'mute words': 'X topics & hidden words',
    'bearer token': 'X account',
    'mastodon token': 'Mastodon server & access token',
    'pair phone': 'Connected devices, QR & typed pairing codes',
    'typed code': 'Connected devices, QR & typed pairing codes',
    port: 'Local server, port & logs',
    'how do I change the port?': 'Local server, port & logs',
    'not encrypted': 'Saved keys & Keychain',
    'auto update': 'Version & signed updates',
    automations: 'Automations',
    'export opml': 'OPML import & export',
    'keyboard shortcuts': 'Keyboard shortcuts',
    'Skip cloud audio confirmations': 'Read aloud & voices',
    'Keep running when the window closes': 'Open at login & Keep running',
    'run in the background': 'Keep the server running after you quit',
    'stop the server': 'Keep the server running after you quit',
    'after quitting': 'Keep the server running after you quit',
    'Automatically skip sponsors': 'Playback for every show',
    'cloud voices': 'Cloud voices',
    'home themes': 'Home themes',
    'brave search': 'Brave Search API key',
    'Local transcription & audio tools': 'Whisper models & FFmpeg',
    'Web search & browser': 'Web search confirmations',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(first).map(query => [query, searchSettings(query)[0]?.label])), first);
  assert.equal(searchSettings('home themes')[0]?.anchor, 'settings-home-themes');
  assert.equal(searchSettings('brave search')[0]?.anchor, 'settings-provider-brave');
  assert.equal(searchSettings('cloud voices')[0]?.anchor, 'settings-cloud-voices');
});

test('a hit says where it is, and matches the starts of words only', () => {
  assert.deepEqual(searchSettings('   '), []);
  assert.deepEqual(searchSettings('xyznonexistentsetting123'), []);
  assert.deepEqual(searchSettings('dark').map(hit => hit.label), ['Appearance']);
  assert.deepEqual(searchSettings('backup').map(hit => [hit.where, hit.section, hit.anchor]), [['Refresh & Storage', 'library', 'settings-backups']]);
  assert.deepEqual(searchSettings('opml').map(hit => [hit.where, hit.section, hit.hash]), [['Connections', undefined, 'connections/opml']]);
  // Half a word is enough while typing, and the middle of one isn't a match.
  assert.equal(searchSettings('notif')[0]?.label, 'Release alerts');
  assert.deepEqual(searchSettings('ackup'), []);
  // A page's group isn't part of a match: "account" used to list everything under Agent & Accounts.
  assert.ok(searchSettings('account').every(hit => hit.where !== 'API Providers'));
  // Both a local model's search and the keys it needs.
  const search = searchSettings('search');
  assert.ok(search.some(hit => hit.anchor === 'settings-local-model') && search.some(hit => hit.section === 'providers'));
  const claude = searchSettings('claude');
  assert.ok(claude.some(hit => hit.section === 'agent') && claude.some(hit => hit.section === 'providers'));
});

test('connectionsSectionFromHash resolves #connections and sub-paths while ignoring other views', () => {
  const cases = [
    ['#connections', 'all'],
    ['connections', 'all'],
    ['  #CONNECTIONS  ', 'all'],
    ['#connections/', 'all'],
    ['#connections/add', 'add'],
    ['#connections/connected', 'connected'],
    ['#connections/opml', 'opml'],
    ['#connections/podcasts', 'podcasts'],
    ['#connections/youtube', 'youtube'],
    ['#connections/news?foo=bar', 'news'],
    ['#connections/a/b', 'all'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(connectionsSectionFromHash(input), expected, `expected ${input} -> ${expected}`);
  }
  for (const other of ['', '#', '   ', '#today', '#settings', '#connection/websites', '#connection/source/rss-1']) {
    assert.equal(connectionsSectionFromHash(other), null, `expected ${other} -> null`);
  }
});

test('sourceSettingsIdFromHash resolves #connection/source/<id> and ignores other hashes', () => {
  assert.equal(sourceSettingsIdFromHash('#connection/source/rss-1'), 'rss-1');
  assert.equal(sourceSettingsIdFromHash('#connection/source/a%20b?from=youtube'), 'a b');
  assert.equal(sourceSettingsIdFromHash('  #CONNECTION/SOURCE/pod-42/  '), 'pod-42');
  for (const other of ['', '#', '#today', '#connections', '#connection/websites', '#connection/source/', '#connection/source/a/b', '#connection/source/%E0%A4%A']) {
    assert.equal(sourceSettingsIdFromHash(other), null, `expected ${other} -> null`);
  }
});

test('searchSourceSettings finds individual content sources by name, folder, kind, and paused state', () => {
  const sample = [
    { id: 'pod-1', name: 'Hard Fork', connectorId: 'podcast', enabled: true, folder: null },
    { id: 'rss-1', name: 'Stratechery', connectorId: 'rss', enabled: true, folder: 'Tech' },
    { id: 'yt-1', name: 'Veritasium', connectorId: 'youtube', enabled: false, folder: null },
    { id: 'x-1', name: 'NASA', connectorId: 'x', enabled: true, folder: null },
  ];
  assert.deepEqual(searchSourceSettings('   ', sample), []);
  assert.deepEqual(searchSourceSettings('hard fork', sample).map(hit => hit.sourceId), ['pod-1']);
  assert.equal(searchSourceSettings('hard fork', sample)[0].kindLabel, 'Podcast');
  assert.deepEqual(searchSourceSettings('tech website', sample).map(hit => hit.sourceId), ['rss-1']);
  assert.deepEqual(searchSourceSettings('paused youtube', sample).map(hit => hit.sourceId), ['yt-1']);
  assert.match(searchSourceSettings('veritasium', sample)[0].description, /Paused/);
  assert.equal(searchSourceSettings('a', sample, 2).length, 2);
});

test('each action has one name: Read, Refresh, and Up Next', () => {
  const read = folder => readdirSync(new URL(`../ui/src/${folder}/`, import.meta.url)).filter(name => /\.tsx?$/.test(name))
    .map(name => [name, readFileSync(new URL(`../ui/src/${folder}/${name}`, import.meta.url), 'utf8')]);
  // Collecting is whether something is followed, and a job can be queued. Neither is a button.
  for (const [name, code] of [...read('views'), ...read('components'), ...read('lib')]) {
    for (const old of [/Mark seen/, /' · Seen'/, /\} seen`/, /Collect (?:now|posts|folder)\b/, /[`'"]Collect \$\{/, /\/>Queue\b/, /['"]Queue['"]/, /Podcast queue/i]) assert.doesNotMatch(code, old, `${name} uses the old name`);
  }
});
