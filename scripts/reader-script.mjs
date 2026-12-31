// Reading mode's script as the shell runs it in a page: `reader_script` in `src-tauri/src/browser.rs` builds the same
// thing from the same files. For `scripts/check-reader.mjs` and the tests, which can't run the shell.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const READER_FOLDER = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'src-tauri', 'reader');

export function readerScript(call) {
  const read = name => readFileSync(join(READER_FOLDER, name), 'utf8');
  return read('wrap.js')
    .replace('/*READABILITY*/', () => read('Readability.js'))
    .replace('/*READERABLE*/', () => read('Readability-readerable.js'))
    .replace('/*READER*/', () => read('reader.js'))
    .replace('/*ARGS*/', () => JSON.stringify(call));
}
