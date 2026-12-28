import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../src/', import.meta.url);
const files = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.ts'));

test('messages send people to Settings for accounts, keys, and allowances, where they are', () => {
  // Connections is where sources are found and added, so only what is about that may name it.
  const adding = /YouTube in Connections|chooses in Connections|person in Connections|results open in Connections|Bluesky in Connections|search in Connections/;
  const wrong = files.flatMap(name => readFileSync(new URL(name, root), 'utf8').split('\n')
    .map((line, index) => ({ at: `${name}:${index + 1}`, line }))
    .filter(({ line }) => /\b(in|to|through|Reopen|local|web) Connections\b(?!')/.test(line) && !adding.test(line)));
  assert.deepEqual(wrong, []);
});
