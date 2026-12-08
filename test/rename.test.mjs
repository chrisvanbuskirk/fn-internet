import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { defaultDataDir, InternetService } from '../dist/core/service.js';

const installer = fileURLToPath(new URL('../scripts/install-macos.mjs', import.meta.url));

// A home folder of its own, so these never touch a real library.
function home(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-rename-')));
  const saved = Object.fromEntries(['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'XDG_DATA_HOME', 'FN_INTERNET_DATA_DIR', 'LITTLE_INTERNET_DATA_DIR'].map(name => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  process.env.LOCALAPPDATA = join(dir, 'local');
  delete process.env.XDG_DATA_HOME;
  delete process.env.FN_INTERNET_DATA_DIR;
  delete process.env.LITTLE_INTERNET_DATA_DIR;
  const parent = process.platform === 'darwin' ? join(dir, 'Library', 'Application Support')
    : process.platform === 'win32' ? join(dir, 'local') : join(dir, '.local', 'share');
  const [current, former] = process.platform === 'darwin' || process.platform === 'win32' ? ['fn internet', 'Little Internet'] : ['fn-internet', 'little-internet'];
  return { dir, parent, current: join(parent, current), former: join(parent, former) };
}

test('a new computer uses the new folder name', t => {
  const { current } = home(t);
  assert.equal(defaultDataDir(), current);
});

test('a library in the folder the app used under its old name is moved to the new one, whole, once', t => {
  const { current, former } = home(t);
  mkdirSync(join(former, 'credentials'), { recursive: true });
  writeFileSync(join(former, 'credentials', 'kept'), 'synthetic');
  assert.equal(defaultDataDir(), current);
  assert.ok(!existsSync(former), 'the old folder is gone');
  assert.equal(readFileSync(join(current, 'credentials', 'kept'), 'utf8'), 'synthetic', 'and everything in it came along');
  assert.equal(defaultDataDir(), current, 'asking again moves nothing');
});

test('once the new folder exists it is used, and the old one is left alone', t => {
  const { current, former } = home(t);
  mkdirSync(former, { recursive: true });
  mkdirSync(current, { recursive: true });
  assert.equal(defaultDataDir(), current);
  assert.ok(existsSync(former), 'two libraries are a person\'s to sort out, so nothing is merged or removed');
});

test('a chosen folder wins, and the old variable name means nothing', t => {
  const { dir, current } = home(t);
  process.env.LITTLE_INTERNET_DATA_DIR = join(dir, 'set-earlier');
  assert.equal(defaultDataDir(), current);
  process.env.FN_INTERNET_DATA_DIR = join(dir, 'set-now');
  assert.equal(defaultDataDir(), resolve(dir, 'set-now'));
});

test('a library whose file has the old name is renamed as it opens, with everything it held', async t => {
  const { dir } = home(t);
  const library = join(dir, 'library');
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [{ externalId: '1', url: 'https://example.com/1', title: 'Kept', kind: 'article' }] }) };
  const first = new InternetService(library, [connector]);
  const source = first.sourceAdd({ connectorId: 'rss', name: 'Feed', config: {} });
  await first.sync(source.id);
  first.close();
  assert.ok(existsSync(join(library, 'fn-internet.sqlite')), 'a new library has the new file name');
  // As the app left it when it was called Little Internet.
  renameSync(join(library, 'fn-internet.sqlite'), join(library, 'little-internet.sqlite'));
  const again = new InternetService(library, [connector]);
  // Closed here, because Windows cannot delete the folder while the database is open.
  try { assert.equal(again.itemList().items[0].title, 'Kept'); } finally { again.close(); }
  assert.ok(existsSync(join(library, 'fn-internet.sqlite')));
  assert.ok(!existsSync(join(library, 'little-internet.sqlite')), 'one file, under the new name');
});

test('installing on a Mac uses the app\'s name, and stops for jobs installed under the old one', { skip: process.platform !== 'darwin' && 'the installer is for macOS' }, t => {
  const { dir } = home(t);
  const run = spawnSync(process.execPath, [installer, '--dry-run'], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.equal(run.status, 0, run.stderr);
  const { jobs } = JSON.parse(run.stdout);
  assert.deepEqual(jobs.map(job => job.Label), ['com.fn-internet.web', 'com.fn-internet.refresh']);
  assert.equal(jobs[0].ProgramArguments[jobs[0].ProgramArguments.indexOf('--data-dir') + 1], join(dir, 'Library', 'Application Support', 'fn internet'));
  assert.equal(jobs[0].StandardOutPath, join(dir, 'Library', 'Logs', 'fn internet', 'web.log'));

  // A job from before would keep running beside the new one, on the same library, so the installer won't go on.
  mkdirSync(join(dir, 'Library', 'LaunchAgents'), { recursive: true });
  writeFileSync(join(dir, 'Library', 'LaunchAgents', 'com.little-internet.web.plist'), 'synthetic');
  const stopped = spawnSync(process.execPath, [installer], { encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /Jobs from when this app was called Little Internet are still installed: com\.little-internet\.web/);
});

test('the old name is only where it explains itself', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  // Each of these says what the old name was, in order to find and rename what still has it.
  const allowed = new Set(['src/core/store.ts', 'src/core/service.ts', 'src/adapters/installed-jobs.ts', 'scripts/install-macos.mjs']);
  for (const folder of ['src', 'scripts', 'ui/src', 'src-tauri/src']) {
    for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(ts|tsx|mjs|rs|json|css)$/.test(entry.name)) continue;
      const file = relative(root, join(entry.parentPath, entry.name)).split('\\').join('/');
      if (allowed.has(file)) continue;
      assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /little[-_ ]?internet/i, `${file} still uses the old name`);
    }
  }
});

test('links name the repository where it is now, and so does the checkout', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = ['README.md', 'AGENTS.md', 'package.json', 'src-tauri/tauri.conf.json'].map(file => join(root, file));
  for (const folder of ['docs', '.github', 'server-assets']) {
    for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(html|md|json|ya?ml|txt)$/.test(entry.name)) files.push(join(entry.parentPath, entry.name));
    }
  }
  // Links point at chrisvanbuskirk/fn-internet, not the old name.
  const olds = [['chrisvanbuskirk', 'little-internet']].map(name => ['github.com', ...name].join('/'));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const old of olds) assert.ok(!text.includes(old), `${relative(root, file)} links to ${old}`);
  }
  // The installed checkout's folder was renamed too, and the old name is a link to it for whatever still names it.
  assert.ok(readFileSync(join(root, 'AGENTS.md'), 'utf8').includes('`~/GitHub/fn-internet`'));
});
