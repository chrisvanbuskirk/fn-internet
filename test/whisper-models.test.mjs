import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installWhisperModel, WhisperDownloads } from '../dist/core/whisper-models.js';
import { fetchWhisperFile } from '../dist/connectors/podcast-media.js';

const bytes = Buffer.from('synthetic model bytes');
const model = { name: 'ggml-fixture.bin', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };

test('a model is visible only after its size and checksum match, including simultaneous installs', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'fn-model-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const controller = new AbortController();
  const install = fetcher => installWhisperModel(folder, model, controller.signal, fetcher);
  const target = join(folder, model.name);
  for (const content of [Buffer.alloc(0), Buffer.alloc(bytes.length)]) {
    await assert.rejects(install(async (_url, path) => writeFile(path, content)), /size or SHA-256/);
    assert.deepEqual(await readdir(folder), []);
  }
  const valid = async (url, path, maxBytes) => {
    assert.match(url, /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\/ggml-fixture.bin$/);
    assert.equal(maxBytes, bytes.length);
    await writeFile(path, bytes);
  };
  await Promise.all([install(valid), install(valid)]);
  assert.deepEqual(await readdir(folder), [model.name]);
  assert.deepEqual(await readFile(target), bytes);
  await install(() => assert.fail('verified existing model should reuse the file'));
  await writeFile(target, 'previous');
  await assert.rejects(install(() => assert.fail('never replace an existing file')), /different file/);
  assert.equal(await readFile(target, 'utf8'), 'previous');
});

test('unknown models refuse before I/O and failed or cancelled transfers remove partials', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'fn-model-cancel-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  assert.throws(() => new WhisperDownloads().download('../elsewhere', folder), /Choose a model/);
  const control = new AbortController();
  await assert.rejects(installWhisperModel(folder, model, control.signal, async (_url, path) => {
    await writeFile(path, bytes); control.abort();
  }), /abort/i);
  assert.deepEqual(await readdir(folder), []);
  await assert.rejects(fetchWhisperFile('https://example.org/model', join(folder, 'partial'), 20, AbortSignal.timeout(1000)), /model download failed/);
  assert.deepEqual(await readdir(folder), []);
});
