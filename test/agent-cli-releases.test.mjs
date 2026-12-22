import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentCliReleases, installedBy, installedClis, updateCommand, withUpkeep } from '../dist/core/agent-cli-releases.js';
import { CLI_VERSIONS, brokenVersionProblem, cliVersionState, compareVersions } from '../dist/core/agent-cli-versions.js';
import { fetchNpmPackage, npmReleases, topLevelField } from '../dist/connectors/npm-registry.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-26T02:00:00.000Z');
const ago = days => new Date(NOW - days * DAY).toISOString();
const windows = process.platform === 'win32';
const empty = { claude: { floor: null, versions: {} }, codex: { floor: null, versions: {} }, grok: { floor: null, versions: {} } };

/** A stand-in for npm that records what it was asked, so no test reaches the registry. */
function registry(releases) {
  const asked = [];
  const fetchPackage = async (name, etag) => {
    asked.push({ name, etag });
    const answer = releases[name];
    if (answer instanceof Error) throw answer;
    if (answer === 'unchanged') return { unchanged: true };
    return { unchanged: false, etag: `"${name}-1"`, releases: answer ?? [] };
  };
  return { asked, fetchPackage };
}

const codex = (overrides = {}) => ({ id: 'codex', name: 'Codex', installed: true, version: '0.162.1', path: '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js', ...overrides });

test('only the release dates are read from a package document, in one pass', () => {
  const text = JSON.stringify({
    name: '@openai/codex', 'dist-tags': { latest: '0.172.0' },
    versions: { '0.1.0': { time: { nested: '}' }, description: 'a "time": {"9.9.9": "x"} that must not count' } },
    time: { created: '2025-01-01T00:00:00.000Z', '0.167.2': '2026-11-11T22:50:04.191Z', '0.172.0-alpha.1': '2026-11-20T00:00:00.000Z', '0.172.0': '2026-11-24T00:09:39.503Z', '1.0.0': 'not a date', '../x': '2026-11-01T00:00:00.000Z' },
    readme: 'more "time" text { [ ',
  });
  assert.deepEqual(JSON.parse(topLevelField(text, 'time')).created, '2025-01-01T00:00:00.000Z');
  assert.equal(topLevelField(text, 'missing'), null);
  assert.deepEqual(npmReleases(text), [
    { version: '0.167.2', publishedAt: '2026-11-11T22:50:04.191Z' },
    { version: '0.172.0', publishedAt: '2026-11-24T00:09:39.503Z' },
  ]);
  assert.throws(() => npmReleases(JSON.stringify({ versions: { time: {} } })), /without release dates/);
  assert.throws(() => npmReleases('{"time": {"1.0.0": "2026-'), /could not read/);
});

test('the registry is asked only for the three packages the app knows', async () => {
  await assert.rejects(fetchNpmPackage('left-pad', null, new AbortController().signal), /not one the app reads/);
});

test('how a CLI was installed comes from where its program really is', { skip: windows && 'links need extra rights on Windows' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'li-cli-installs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.local', 'bin'), { recursive: true });
  mkdirSync(join(root, '.local', 'share', 'claude', 'versions'), { recursive: true });
  writeFileSync(join(root, '.local', 'share', 'claude', 'versions', '2.1.332'), '');
  symlinkSync(join(root, '.local', 'share', 'claude', 'versions', '2.1.332'), join(root, '.local', 'bin', 'claude'));
  assert.deepEqual(installedBy('claude', join(root, '.local', 'bin', 'claude')), { by: 'native' });
  assert.deepEqual(installedBy('codex', '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'), { by: 'npm' });
  assert.deepEqual(installedBy('codex', '/opt/homebrew/Caskroom/codex/0.172.0/codex-aarch64-apple-darwin'), { by: 'homebrew', cask: 'codex' });
  assert.deepEqual(installedBy('codex', '/Users/demo/.codex/packages/standalone/0.172.0/codex'), { by: 'native' });
  assert.deepEqual(installedBy('grok', '/Users/demo/.grok/downloads/grok-1.0.94-macos-aarch64'), { by: 'native' });
  assert.equal(installedBy('grok', '/usr/local/bin/grok'), null, 'a program the app does not recognize gets no command');
  assert.equal(installedBy('claude', '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'), null, 'another CLI\'s package is not this one');
});

test('the update command is the app\'s own text, and only names a plain version', () => {
  // The owner's npm holds every other package 14 days, and the agent's CLIs aren't held.
  assert.deepEqual(updateCommand('codex', { by: 'npm' }, '0.167.2'), { command: 'npm install -g --min-release-age=0 @openai/codex@0.167.2', pinned: true });
  assert.deepEqual(updateCommand('claude', { by: 'native' }, '2.1.322'), { command: 'claude install 2.1.322', pinned: true });
  assert.deepEqual(updateCommand('grok', { by: 'native' }, '1.0.83'), { command: 'grok update --version 1.0.83', pinned: true });
  assert.deepEqual(updateCommand('grok', { by: 'npm' }, '1.0.83'), { command: 'npm install -g --min-release-age=0 @xai-official/grok@1.0.83', pinned: true });
  assert.deepEqual(updateCommand('codex', { by: 'homebrew', cask: 'codex' }, '0.167.2'), { command: 'brew upgrade --cask codex', pinned: false });
  assert.equal(updateCommand('codex', { by: 'native' }, '0.167.2'), null, 'Codex\'s own installer has no way to name a version that the app knows');
  assert.equal(updateCommand('codex', { by: 'npm' }, '0.167.2; rm -rf ~'), null);
  assert.equal(updateCommand('codex', null, '0.167.2'), null);
});

test('Connections offers the newest release as soon as it is out, with no 14-day wait', async () => {
  const { fetchPackage } = registry({ '@openai/codex': [{ version: '0.162.1', publishedAt: ago(47) }, { version: '0.167.2', publishedAt: ago(15) }, { version: '0.172.0', publishedAt: ago(3) }] });
  const releases = new AgentCliReleases({ fetchPackage, now: () => NOW, table: empty });
  await releases.check(['codex']);
  assert.deepEqual(releases.describe(codex()), {
    checkedAt: new Date(NOW).toISOString(), problem: null,
    allowed: { version: '0.172.0', publishedAt: ago(3), reviewed: false },
    newest: { version: '0.172.0', publishedAt: ago(3), reviewed: false, allowedFrom: null },
    update: { version: '0.172.0', reviewed: false, command: 'npm install -g --min-release-age=0 @openai/codex@0.172.0', pinned: true },
  });
  assert.equal(releases.describe(codex({ version: '0.172.0' })).update, null, 'nothing to install when the installed one is newer');
  assert.equal(releases.describe(codex({ installed: false })), null);
  assert.equal(releases.describe({ ...codex(), id: 'claude' }), null, 'a CLI that was never checked has nothing to show');
});

test('a reviewed release is offered before a newer one that is not', async () => {
  const { fetchPackage } = registry({ '@openai/codex': [{ version: '0.165.0', publishedAt: ago(30) }, { version: '0.167.2', publishedAt: ago(15) }, { version: '0.164.0', publishedAt: ago(32) }] });
  const table = { ...empty, codex: { floor: null, versions: { '0.165.0': { reviewed: '2026-11-20' }, '0.164.0': { reviewed: '2026-11-18', checked: '2026-11-19' } } } };
  const releases = new AgentCliReleases({ fetchPackage, now: () => NOW, table });
  await releases.check(['codex']);
  const described = releases.describe(codex());
  assert.deepEqual(described.update, { version: '0.165.0', reviewed: true, command: 'npm install -g --min-release-age=0 @openai/codex@0.165.0', pinned: true });
  assert.deepEqual(described.newest, { version: '0.167.2', publishedAt: ago(15), reviewed: false, allowedFrom: null });
});

test('npm is asked at most every ten minutes per CLI, with the last answer\'s tag, and a failure keeps what was known', async () => {
  let now = NOW;
  const answers = { '@openai/codex': [{ version: '0.167.2', publishedAt: ago(15) }] };
  const { asked, fetchPackage } = registry(answers);
  const releases = new AgentCliReleases({ fetchPackage, now: () => now, table: empty });
  await Promise.all([releases.check(['codex', 'codex']), releases.check(['codex'])]);
  assert.deepEqual(asked, [{ name: '@openai/codex', etag: null }], 'two clicks at once ask once');
  now += 11 * 60_000;
  answers['@openai/codex'] = 'unchanged';
  await releases.check(['codex']);
  assert.deepEqual(asked.at(-1), { name: '@openai/codex', etag: '"@openai/codex-1"' });
  assert.equal(releases.describe(codex()).allowed.version, '0.167.2', 'an unchanged answer keeps the releases');
  now += 11 * 60_000;
  answers['@openai/codex'] = new Error('HTTP 503 with a stray detail');
  await releases.check(['codex']);
  const described = releases.describe(codex());
  assert.equal(described.problem, "Couldn't read npm's list of releases just now.");
  assert.equal(described.allowed.version, '0.167.2');
});

test('the daily check starts a minute after the server does, and stops with it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { asked, fetchPackage } = registry({ '@anthropic-ai/claude-code': [], '@xai-official/grok': [] });
  const releases = new AgentCliReleases({ fetchPackage, now: () => NOW, table: empty });
  const stop = releases.startDaily(async () => ['claude', 'grok']);
  t.mock.timers.tick(59_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asked.length, 0);
  t.mock.timers.tick(1_000);
  for (let turns = 0; turns < 10 && asked.length < 2; turns++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(asked.map(entry => entry.name), ['@anthropic-ai/claude-code', '@xai-official/grok']);
  stop();
});

test('a version below a floor is refused with the version to install, and the table starts with none', () => {
  for (const id of ['claude', 'codex', 'grok']) assert.equal(CLI_VERSIONS[id].floor, null, `${id} starts with no floor`);
  // The Codex versions PR 198 reviewed, with no real-model check passed yet.
  for (const version of ['0.162.1', '0.167.1', '0.172.0']) assert.deepEqual(cliVersionState('codex', version), { reviewed: true, checked: false, broken: null }, version);
  assert.deepEqual(cliVersionState('codex', '0.168.0'), { reviewed: false, checked: false, broken: null });
  const table = { ...empty, codex: { floor: { below: '0.156.0', reason: 'Its app server cannot take this app\'s tools.' }, versions: { '0.162.1': { reviewed: '2026-11-25' } } } };
  assert.deepEqual(cliVersionState('codex', '0.150.3', table), { reviewed: false, checked: false, broken: table.codex.floor });
  assert.deepEqual(cliVersionState('codex', '0.162.1', table), { reviewed: true, checked: false, broken: null });
  assert.deepEqual(cliVersionState('codex', null, table), { reviewed: false, checked: false, broken: null });
  assert.deepEqual(cliVersionState('codex', 'unknown', table), { reviewed: false, checked: false, broken: null }, 'a version that can\'t be read is never below a floor');
  assert.equal(brokenVersionProblem('Codex', '0.150.3', table.codex.floor), 'Codex 0.150.3 doesn\'t work with this version of fn internet. Its app server cannot take this app\'s tools. Update Codex to 0.156.0 or newer, as Settings → Agent shows, then check again.');
  assert.equal(compareVersions('1.0.94', '1.0.100') < 0, true);
  assert.equal(compareVersions('2.1.332', '2.1.332'), 0);
  assert.equal(compareVersions('x', '1.0.0'), null);
});

test('a report gains what the app knows of each version, and releases only once they were checked', async () => {
  const { fetchPackage } = registry({ '@openai/codex': [{ version: '0.167.2', publishedAt: ago(15) }] });
  const releases = new AgentCliReleases({ fetchPackage, now: () => NOW, table: empty });
  const report = { available: true, checkedAt: ago(0), items: [codex(), { id: 'grok', name: 'Grok Build', installed: false, version: null, path: null }] };
  assert.deepEqual(installedClis(report), ['codex']);
  const before = withUpkeep(report, releases, empty);
  assert.deepEqual(before.items.map(item => [item.installedBy, item.reviewed, item.checked, item.broken, item.releases]), [['npm', false, false, null, null], [null, false, false, null, null]]);
  await releases.check(installedClis(report));
  assert.equal(withUpkeep(report, releases, empty).items[0].releases.allowed.version, '0.167.2');
});
