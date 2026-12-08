import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fetchWhisperFile } from '../connectors/podcast-media.js';

// The LFS object size and SHA-256 published at this exact whisper.cpp repository revision.
const revision = '5359861c739e955e79d9a303bcbc70fb988958b1';
export const WHISPER_MODELS = [
  { id: 'base', label: 'Base', name: 'ggml-base.bin', bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' },
  { id: 'small', label: 'Small', name: 'ggml-small.bin', bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' },
  { id: 'turbo', label: 'Large v3 Turbo (Q5)', name: 'ggml-large-v3-turbo-q5_0.bin', bytes: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' },
] as const;
type Model = { name: string; bytes: number; sha256: string };

export class WhisperModelError extends Error { constructor(message: string, readonly code?: 'busy') { super(message); } }

/** Verify bytes on disk, including an existing file left by another installer. Never overwrite a person's file. */
async function matches(path: string, model: Model, signal: AbortSignal) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== model.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex') === model.sha256;
}

export async function installWhisperModel(folder: string, model: Model, signal: AbortSignal, fetcher = fetchWhisperFile) {
  const target = join(folder, model.name);
  async function alreadyInstalled() {
    try {
      if (await matches(target, model, signal)) return true;
      throw new WhisperModelError('A different file already has this model’s name. Move it out of the models folder before downloading this version.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  if (await alreadyInstalled()) return;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(folder, '.whisper-'));
  const partial = join(temporary, 'download');
  try {
    await fetcher(`https://huggingface.co/ggerganov/whisper.cpp/resolve/${revision}/${model.name}`, partial, model.bytes, signal);
    if (!await matches(partial, model, signal)) throw new WhisperModelError('The model failed its size or SHA-256 check. Try downloading it again.');
    signal.throwIfAborted();
    try { await link(partial, target); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !await alreadyInstalled()) throw error; }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** At most one model transfer per server. The app supplies a catalog ID and the host owns the directory. */
export class WhisperDownloads {
  private active: { id: string; controller: AbortController; done: Promise<void> } | null = null;
  download(id: string, folder: string) {
    const model = WHISPER_MODELS.find(entry => entry.id === id);
    if (!model) throw new WhisperModelError('Choose a model from Settings.');
    if (this.active) {
      if (this.active.id === id) return this.active.done;
      throw new WhisperModelError('Another model is downloading. Wait for it to finish.', 'busy');
    }
    const controller = new AbortController();
    const done = installWhisperModel(folder, model, controller.signal).catch(error => {
      if (error instanceof WhisperModelError) throw error;
      throw new WhisperModelError('Could not download the model. Check your connection and free disk space, then try again.');
    }).finally(() => { this.active = null; });
    this.active = { id, controller, done };
    return done;
  }
  stop() { this.active?.controller.abort(); }
}
