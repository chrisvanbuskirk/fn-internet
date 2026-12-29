import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tailnetConflict } from '../ui/src/lib/tailnet.ts';

test('a taken HTTPS port says where it goes, and what to do when that may be another copy of the app', () => {
  const usual = tailnetConflict(8444, 'http://127.0.0.1:4317');
  assert.match(usual, /^Tailscale already sends HTTPS port 8444 to 127\.0\.0\.1:4317\. Nothing was changed\./);
  assert.match(usual, /where fn internet usually runs/);
  assert.match(usual, /tailscale serve --https=8444 off frees the port\.$/);
  assert.match(tailnetConflict(8444, 'http://127.0.0.1:9000'), /If that's another copy of fn internet, stop sharing there first\./);
  // Somewhere that isn't this computer can't be a copy of the app here, so nothing is suggested.
  assert.equal(tailnetConflict(8444, 'http://192.168.1.9:80'), 'Tailscale already sends HTTPS port 8444 to 192.168.1.9:80. Nothing was changed.');
  for (const unknown of [null, undefined, '']) assert.match(tailnetConflict(8444, unknown), /To see what, run tailscale serve status\.$/);
});

test("the usual port is the shell's own default", () => {
  const port = /DEFAULT_PORT: u16 = (\d+);/.exec(readFileSync(new URL('../src-tauri/src/settings.rs', import.meta.url), 'utf8'))?.[1];
  assert.match(tailnetConflict(8444, `http://127.0.0.1:${port}`), /usually runs/);
});

test('TCP and plain HTTP conflicts never claim HTTPS or recommend --https off', () => {
  const tcp = tailnetConflict(8444, '127.0.0.1:22', 'tcp');
  assert.match(tcp, /^Tailscale already forwards TCP port 8444 to 127\.0\.0\.1:22\./);
  assert.doesNotMatch(tcp, /HTTPS|--https|another copy/);
  assert.match(tcp, /tailscale serve status\.$/);

  const http = tailnetConflict(8444, 'http://127.0.0.1:9000', 'http');
  assert.match(http, /^Tailscale already sends HTTP port 8444 to 127\.0\.0\.1:9000\./);
  assert.doesNotMatch(http, /HTTPS|--https|another copy/);
  assert.match(http, /tailscale serve status\.$/);
});
