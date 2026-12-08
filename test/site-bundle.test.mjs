// Playwright's library has to go inside the packaged server whole, because a single executable has no files beside it.
// This bundles it the way `scripts/build-sidecar.mjs` does and loads the result from an empty folder. Nothing here
// starts a browser: the check only loads the library and looks for Chrome's usual path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { playwrightInside } from '../scripts/playwright-inside.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Playwright\'s library bundles into one file that loads with nothing beside it, and starts no browser', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-site-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const entry = `import { checkSiteBrowser } from ${JSON.stringify(join(repo, 'dist', 'core', 'site-browser.js'))}; checkSiteBrowser().then(result => process.stdout.write(JSON.stringify(result)));`;
  await build({ stdin: { contents: entry, resolveDir: repo, loader: 'js' }, outfile: join(dir, 'check.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent', plugins: [playwrightInside] });
  const bundle = readFileSync(join(dir, 'check.cjs'), 'utf8');
  assert.doesNotMatch(bundle, /join\(packageRoot, "(?:package|browsers)\.json"\)/, 'neither of its own files is looked for by path');
  const result = JSON.parse(execFileSync(process.execPath, [join(dir, 'check.cjs')], { cwd: dir, encoding: 'utf8' }));
  assert.equal(result.ok, true, result.detail);
  assert.equal(typeof result.chrome, 'boolean');
  assert.match(result.detail, /No browser was started/);
});

test('the build stops if a new Playwright reads its own files some other way', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-site-bundle-'));
  try {
    const path = join(dir, 'playwright-core', 'lib', 'coreBundle.js');
    mkdirSync(dirname(path), { recursive: true });
    let load;
    playwrightInside.setup({ onLoad: (_options, callback) => { load = callback; } });
    writeFileSync(path, 'packageJSON = require(import_path8.default.join(packageRoot, "package.json")); registry = new Registry(require(import_path19.default.join(packageRoot, "browsers.json")));');
    assert.equal(load({ path }).contents, 'packageJSON = require("../package.json"); registry = new Registry(require("../browsers.json"));');
    writeFileSync(path, 'packageJSON = readPackage(packageRoot);');
    assert.throws(() => load({ path }), /changed how it reads its own files/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the pinned Playwright is the one the build was written for', () => {
  const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).dependencies['playwright-core'];
  assert.match(version, /^\d+\.\d+\.\d+$/, 'an exact version, never a range');
  assert.equal(JSON.parse(readFileSync(join(repo, 'node_modules', 'playwright-core', 'package.json'), 'utf8')).version, version);
});
