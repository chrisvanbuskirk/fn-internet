import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('every SETTINGS_ENTRIES anchor exists as a DOM id in the Settings pane components', () => {
  const sources = [
    'ui/src/views/Settings.tsx',
    'ui/src/components/SettingsModal.tsx',
    'ui/src/components/AgentProviders.tsx',
    'ui/src/components/HomeThemes.tsx',
    'ui/src/components/PodcastLibrary.tsx',
  ].map(file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).join('\n');

  for (const entry of SETTINGS_ENTRIES) {
    assert.ok(entry.anchor, `entry "${entry.label}" is missing an anchor`);
    assert.ok(
      sources.includes(`id="${entry.anchor}"`),
      `anchor id="${entry.anchor}" for "${entry.label}" was not found in Settings components`,
    );
  }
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

test('searchSettings returns precise multi-word matches without cross-entry keyword noise', () => {
  assert.deepEqual(searchSettings('   '), []);

  const dark = searchSettings('dark');
  assert.deepEqual(dark.map(hit => hit.label), ['Appearance']);

  const whisper = searchSettings('whisper');
  assert.deepEqual(whisper.map(hit => hit.label), ['Whisper models & FFmpeg']);
  assert.equal(whisper[0].section, 'podcasts');
  assert.equal(whisper[0].anchor, 'settings-podcasts-tools');

  const backup = searchSettings('backup');
  assert.deepEqual(backup.map(hit => hit.label), ['Library backups']);

  const tailscale = searchSettings('tailscale qr');
  assert.ok(tailscale.some(hit => hit.section === 'devices' && hit.anchor === 'settings-devices'));

  const typedCode = searchSettings('typed code');
  assert.equal(typedCode[0]?.section, 'devices');

  const muted = searchSettings('muted words');
  assert.equal(muted[0]?.section, 'account-x');

  const webSearchConfirm = searchSettings('web search confirmation');
  assert.ok(webSearchConfirm.some(hit => hit.section === 'agent' && hit.anchor === 'settings-agent-web-search'));
  const skipConfirm = searchSettings('skip confirmation');
  assert.ok(skipConfirm.some(hit => hit.section === 'agent' && hit.anchor === 'settings-agent-web-search'));

  const bearer = searchSettings('bearer token');
  assert.equal(bearer[0]?.section, 'account-x');

  const intro = searchSettings('skip intro');
  assert.equal(intro[0]?.section, 'podcasts');
  assert.equal(intro[0]?.anchor, 'settings-podcasts-playback');

  const outro = searchSettings('outro');
  assert.equal(outro[0]?.section, 'podcasts');
  assert.equal(outro[0]?.anchor, 'settings-podcasts-playback');

  const claude = searchSettings('claude');
  assert.ok(claude.some(hit => hit.section === 'agent'));
  assert.ok(claude.some(hit => hit.section === 'providers'));

  const mastodon = searchSettings('mastodon token');
  assert.equal(mastodon[0]?.section, 'account-mastodon');

  const port = searchSettings('server port');
  assert.equal(port[0]?.section, 'server');

  // Typing "search" finds both local-model Web search settings and API Provider search keys.
  const searchHits = searchSettings('search');
  assert.ok(searchHits.some(hit => hit.section === 'agent' && hit.anchor === 'settings-local-model' && /web search/i.test(hit.label)));
  assert.ok(searchHits.some(hit => hit.section === 'providers' && hit.anchor === 'settings-providers'));

  // Recent settings (local model, read aloud, Android pairing, iCloud backups, auto chapters, sponsor skipping) are all searchable.
  assert.ok(searchSettings('local web search').some(hit => hit.section === 'agent' && hit.anchor === 'settings-local-model'));
  assert.ok(searchSettings('claude search').some(hit => hit.section === 'agent' && hit.anchor === 'settings-local-model'));
  assert.ok(searchSettings('read aloud').some(hit => hit.section === 'general' && hit.anchor === 'settings-read-aloud'));
  assert.ok(searchSettings('realtime voice').some(hit => hit.section === 'general' && hit.anchor === 'settings-read-aloud'));
  assert.ok(searchSettings('android qr').some(hit => hit.section === 'devices' && hit.anchor === 'settings-devices'));
  assert.ok(searchSettings('icloud').some(hit => hit.section === 'library' && hit.anchor === 'settings-backups'));
  assert.ok(searchSettings('auto chapters').some(hit => hit.section === 'podcasts' && hit.anchor === 'settings-podcasts-defaults'));
  assert.ok(searchSettings('skip sponsors').some(hit => hit.section === 'podcasts' && hit.anchor === 'settings-podcasts-playback'));

  assert.deepEqual(searchSettings('xyznonexistentsetting123'), []);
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
