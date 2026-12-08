import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkReleaseVersion } from '../scripts/check-release-version.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const current = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

test('release version check matches the current repository version across manifests', () => {
  assert.equal(checkReleaseVersion(`v${current}`, root), current);
});

test('release version check rejects mismatched tags and malformed strings', () => {
  assert.throws(() => checkReleaseVersion('v99.99.99', root), /expects version 99\.99\.99/);
  assert.throws(() => checkReleaseVersion('0.1.0', root), /must match vX\.Y\.Z/);
  assert.throws(() => checkReleaseVersion('', root), /must match vX\.Y\.Z/);
});
