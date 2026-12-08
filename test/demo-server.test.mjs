import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/demo-server.mjs', import.meta.url));
const port = 4700 + (process.pid % 200);

/** The demo has to start, in either form, with a library that can never reach a real credential store. */
async function startsWithPlainFiles(t, args) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-demo-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const child = spawn(process.execPath, [script, '--port', String(port), '--keep-in', dir, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  try {
    const line = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No answer in 60 seconds. ${errors}`)), 60_000);
      createInterface({ input: child.stdout }).once('line', text => { clearTimeout(timer); resolve(text); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`The demo exited with ${code}. ${errors}`)); });
    });
    assert.match(line, /Synthetic library/);
    assert.equal(JSON.parse(readFileSync(join(dir, 'credentials', 'storage.json'), 'utf8')).mode, 'private-file');
    const key = await fetch(`http://127.0.0.1:${port}/api/v1/credentials/youtube.apiKey`, { method: 'PUT', body: JSON.stringify({ secret: 'synthetic-demo-key-123456' }), headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1' } });
    assert.equal(key.status, 200);
    assert.equal((await key.json()).storage, 'private-file');
  } finally {
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  }
}

test('the synthetic demo starts and keeps keys in plain files', t => startsWithPlainFiles(t, []));
test('the empty demo keeps keys in plain files too', t => startsWithPlainFiles(t, ['--empty']));
