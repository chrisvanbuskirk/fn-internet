import test from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_GROUPS, SETTINGS_ITEMS, searchSettings, settingsItem, settingsSectionFromHash } from '../ui/src/lib/settings-nav.ts';
import { routeFromHash } from '../ui/src/lib/routes.ts';

test('settings groups and items cover every section without duplicates', () => {
  const groupIds = new Set(SETTINGS_GROUPS.map(group => group.id));
  const ids = new Set();
  for (const item of SETTINGS_ITEMS) {
    assert.ok(groupIds.has(item.group), `unknown group ${item.group}`);
    assert.ok(!ids.has(item.id), `duplicate section ${item.id}`);
    ids.add(item.id);
    assert.equal(settingsItem(item.id).label, item.label);
  }
  assert.equal(ids.size, 13);
});

test('settingsSectionFromHash maps settings sub-routes and migrated account/podcast routes', () => {
  assert.equal(settingsSectionFromHash('#settings'), 'general');
  assert.equal(settingsSectionFromHash('#settings/podcasts'), 'podcasts');
  assert.equal(settingsSectionFromHash('settings/tools'), 'podcasts');
  assert.equal(settingsSectionFromHash('#settings/library'), 'library');
  assert.equal(settingsSectionFromHash('#settings/agent'), 'agent');
  assert.equal(settingsSectionFromHash('#settings/providers'), 'providers');
  assert.equal(settingsSectionFromHash('#settings/accounts/x'), 'account-x');
  assert.equal(settingsSectionFromHash('#settings/accounts/mastodon'), 'account-mastodon');
  assert.equal(settingsSectionFromHash('#settings/devices'), 'devices');
  assert.equal(settingsSectionFromHash('#settings/server'), 'server');
  assert.equal(settingsSectionFromHash('#settings/about'), 'about');

  // Legacy account & podcast connection hashes resolve inside the unified Settings modal.
  assert.equal(settingsSectionFromHash('#connection/x'), 'account-x');
  assert.equal(settingsSectionFromHash('#connection/youtube'), 'account-youtube');
  assert.equal(settingsSectionFromHash('#connection/bluesky'), 'account-bluesky');
  assert.equal(settingsSectionFromHash('#connection/mastodon'), 'account-mastodon');
  assert.equal(settingsSectionFromHash('#connection/podcasts'), 'podcasts');

  // Content views and per-source pages are not Settings modal routes.
  assert.equal(settingsSectionFromHash('#today'), null);
  assert.equal(settingsSectionFromHash('#connections'), null);
  assert.equal(settingsSectionFromHash('#connection/websites'), null);
  assert.equal(settingsSectionFromHash('#connection/source/rss-1'), null);
});

test('routeFromHash preserves settings sub-sections cleanly', () => {
  assert.deepEqual(routeFromHash('#settings'), { view: 'settings', sourceId: null, settingsSection: 'general' });
  assert.deepEqual(routeFromHash('#settings/podcasts'), { view: 'settings', sourceId: null, settingsSection: 'podcasts' });
  assert.deepEqual(routeFromHash('#settings/unknown'), { view: 'settings', sourceId: null, settingsSection: 'general' });
});

test('searchSettings finds specific settings across every pane using multi-word matching', () => {
  assert.deepEqual(searchSettings('   '), []);

  const whisper = searchSettings('whisper');
  assert.ok(whisper.length >= 1);
  assert.equal(whisper[0].section, 'podcasts');
  assert.equal(whisper[0].anchor, 'settings-podcasts-tools');

  const tailscale = searchSettings('tailscale qr');
  assert.ok(tailscale.some(hit => hit.section === 'devices'));

  const claude = searchSettings('claude');
  assert.ok(claude.some(hit => hit.section === 'agent'));
  assert.ok(claude.some(hit => hit.section === 'providers'));

  const mastodon = searchSettings('mastodon token');
  assert.equal(mastodon[0].section, 'account-mastodon');

  const port = searchSettings('server port');
  assert.equal(port[0].section, 'server');

  const none = searchSettings('xyznonexistentsetting123');
  assert.deepEqual(none, []);
});
