// What a signed Mac build has to be. On a Mac, a keychain item trusts the program that made it by its identifier
// and certificate, so a build that keeps both keeps its key. See docs/desktop.html.
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Tauri signs the copy in the app again, and names it after its file there, so this has to be that name.
export const SERVER_IDENTIFIER = 'fn-internet-server';
export const ADDON_IDENTIFIER = 'fn-internet-keyring';
export const ENTITLEMENTS = join(repo, 'src-tauri', 'Entitlements.plist');
export const IDENTITY_SETTING = 'fn-internet.macosSigningIdentity';
export const TEAM_SETTING = 'fn-internet.macosTeamId';

// Node compiles JavaScript at runtime, and voice input records the microphone, which the hardened runtime blocks without
// its entitlement. Tauri signs the app and the server it bundles with one file, so both have all three.
const NEEDED = ['com.apple.security.cs.allow-jit', 'com.apple.security.cs.allow-unsigned-executable-memory', 'com.apple.security.device.audio-input'];

/** Optional 10-character Apple Team ID (from APPLE_TEAM_ID or git config). Null verifies any real non-adhoc team. */
export function signingTeam(value) {
  const team = value?.trim().toUpperCase();
  if (!team) return null;
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('APPLE_TEAM_ID must be a 10-character Apple Developer Team ID.');
  return team;
}

/** The certificate's hash, or null for no signing. A certificate's name can match two certificates, so a name is refused. */
export function signingIdentity(value) {
  const identity = value?.trim();
  if (!identity || identity === '-') return null;
  if (!/^[0-9A-Fa-f]{40}$/.test(identity)) throw new Error("Sign by the certificate's SHA-1 hash, from `security find-identity -v -p codesigning`. A name can match more than one certificate.");
  return identity.toUpperCase();
}

/** Signs one file. `entitlements` are for a program, not for a library it loads. Pass `timestamp: true` (or APPLE_SIGNING_TIMESTAMP=1) for Developer ID notarization. */
export function signFile(path, { identity, identifier, entitlements = false, timestamp = process.env.APPLE_SIGNING_TIMESTAMP === '1' }) {
  execFileSync('codesign', ['--force', '--sign', identity, '--options', 'runtime', timestamp ? '--timestamp' : '--timestamp=none', '--identifier', identifier, ...(entitlements ? ['--entitlements', ENTITLEMENTS] : []), path], { stdio: 'inherit' });
}

/** What's wrong with a signature, from what `codesign` reports. Nothing here reads the file. */
export function signatureProblems({ metadata, requirement, entitlements }, { identifier, program = true, team = null }) {
  const problems = [];
  const lines = metadata.split('\n');
  if (!lines.includes(`Identifier=${identifier}`)) problems.push(`Its identifier isn't ${identifier}.`);
  const expectedTeam = signingTeam(team ?? process.env.APPLE_TEAM_ID);
  if (expectedTeam) {
    if (!lines.includes(`TeamIdentifier=${expectedTeam}`)) problems.push(`It isn't signed by team ${expectedTeam}.`);
  } else if (!lines.some(line => /^TeamIdentifier=[A-Z0-9]{10}$/.test(line))) {
    problems.push("It isn't signed by an Apple Developer team.");
  }
  if (metadata.includes('Signature=adhoc')) problems.push('It only has an ad-hoc signature.');
  if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/.test(metadata)) problems.push("It doesn't have the hardened runtime.");
  if (!requirement.includes(`identifier "${identifier}"`) || !requirement.includes('anchor apple generic') || /\bcdhash\b/.test(requirement)) problems.push('Its designated requirement would change with each build.');
  if (program) {
    const granted = [...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map(match => match[1]).sort();
    if (granted.join() !== NEEDED.join()) problems.push(`It should have exactly the entitlements ${NEEDED.join(', ')}, and has: ${granted.join(', ') || 'none'}.`);
  }
  return problems;
}

/** Throws unless the file on disk is signed the way `signatureProblems` wants. */
export function verifySignature(path, expected) {
  const report = args => {
    const run = spawnSync('codesign', args, { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`codesign could not read ${path}: ${run.stderr.trim()}`);
    return `${run.stdout}${run.stderr}`;
  };
  report(['--verify', '--strict', path]);
  const problems = signatureProblems({
    metadata: report(['-dv', '--verbose=4', path]),
    requirement: report(['-d', '-r-', path]),
    entitlements: expected.program === false ? '' : report(['-d', '--entitlements', '-', '--xml', path]),
  }, expected);
  if (problems.length) throw new Error(`${path}: ${problems.join(' ')}`);
}
