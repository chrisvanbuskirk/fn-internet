import test from 'node:test';
import assert from 'node:assert/strict';
import { ADDON_IDENTIFIER, SERVER_IDENTIFIER, signatureProblems, signingIdentity, signingTeam } from '../scripts/mac-signing.mjs';

const TEAM_ID = 'ABCDE12345';
const HASH = 'ab'.repeat(20);
const metadata = (fields = {}) => [
  `Identifier=${fields.identifier ?? SERVER_IDENTIFIER}`,
  `CodeDirectory v=20500 size=1 flags=${fields.flags ?? '0x10000(runtime)'} hashes=1+1 location=embedded`,
  `TeamIdentifier=${fields.team ?? TEAM_ID}`,
  fields.signature ?? 'Authority=Apple Development: Someone (ABCDE12345)',
].join('\n');
const requirement = identifier => `designated => identifier "${identifier}" and anchor apple generic and certificate leaf[subject.CN] = "Apple Development: Someone (ABCDE12345)" and certificate 1[field.1.2.840.113635.100.6.2.1] /* exists */`;
const plist = keys => `<plist version="1.0"><dict>${keys.map(key => `<key>${key}</key><true/>`).join('')}</dict></plist>`;
const NEEDED = ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.device.audio-input'];
const server = (changes = {}) => ({ metadata: metadata(), requirement: requirement(SERVER_IDENTIFIER), entitlements: plist(NEEDED), ...changes });
const check = (changes, options = {}) => signatureProblems(server(changes), { identifier: SERVER_IDENTIFIER, team: TEAM_ID, ...options });

test('a certificate is chosen by its hash, because a name can match two', () => {
  assert.equal(signingIdentity(` ${HASH}\n`), HASH.toUpperCase());
  assert.equal(signingIdentity(undefined), null);
  assert.equal(signingIdentity(''), null);
  assert.equal(signingIdentity('-'), null);
  assert.throws(() => signingIdentity('Apple Development: Someone (ABCDE12345)'), /hash/);
  assert.throws(() => signingIdentity('abc123'), /hash/);
});

test('a build signed the way the keychain needs has nothing wrong with it', () => {
  assert.deepEqual(check(), []);
  assert.deepEqual(signatureProblems({ metadata: metadata({ identifier: ADDON_IDENTIFIER }), requirement: requirement(ADDON_IDENTIFIER), entitlements: '' }, { identifier: ADDON_IDENTIFIER, program: false }), []);
});

test('a signature that would lose access or protection is refused', () => {
  assert.match(check({ metadata: metadata({ identifier: 'fn-internet-server-5555abcd' }) })[0], /identifier/);
  assert.match(check({ metadata: metadata({ team: 'not set' }) })[0], /team/);
  assert.match(check({ metadata: metadata({ team: 'not set' }) }, { team: null })[0], /team/);
  assert.match(check({ metadata: metadata({ team: 'ZZZZZ99999' }) })[0], /team/);
  assert.deepEqual(check({}, { team: null }), []);
  assert.equal(signingTeam('abcde12345'), 'ABCDE12345');
  assert.equal(signingTeam(''), null);
  assert.throws(() => signingTeam('not-a-team'), /Team ID/);
  assert.match(check({ metadata: metadata({ signature: 'Signature=adhoc' }) })[0], /ad-hoc/);
  assert.match(check({ metadata: metadata({ flags: '0x2(adhoc)' }) })[0], /hardened/);
  assert.match(check({ requirement: `designated => cdhash H"${'ab'.repeat(20)}"` })[0], /each build/);
});

test('a build can only hold the entitlements Node and the microphone need', () => {
  for (const extra of ['com.apple.security.cs.disable-library-validation', 'com.apple.security.cs.allow-dyld-environment-variables', 'com.apple.security.get-task-allow']) {
    assert.match(check({ entitlements: plist([...NEEDED, extra]) })[0], new RegExp(extra.replaceAll('.', '\\.')));
  }
  assert.match(check({ entitlements: plist(['com.apple.security.cs.allow-jit']) })[0], /entitlements/);
  assert.match(check({ entitlements: '' })[0], /none/);
});

test('the app asks for the microphone with a reason, and is allowed to use it under the hardened runtime', async () => {
  const { readFile } = await import('node:fs/promises');
  const keys = text => [...text.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map(match => match[1]).sort();
  const entitlements = await readFile(new URL('../src-tauri/Entitlements.plist', import.meta.url), 'utf8');
  assert.deepEqual(keys(entitlements), [...NEEDED].sort(), 'the file the app is signed with is what the check expects');
  assert.deepEqual(check({ entitlements }), []);
  const info = await readFile(new URL('../src-tauri/Info.plist', import.meta.url), 'utf8');
  const reason = /<key>NSMicrophoneUsageDescription<\/key>\s*<string>([^<]+)<\/string>/.exec(info)?.[1];
  assert.ok(reason && /on this computer/.test(reason), 'macOS refuses the microphone, or quits the app, without a reason to show');
});
