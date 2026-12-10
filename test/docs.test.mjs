// Keeps the guides honest as the code moves: every route documented, every link alive, every page listed.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = join(root, 'docs');
const pages = readdirSync(docs).filter(name => name.endsWith('.html')).sort();
const read = name => readFileSync(join(docs, name), 'utf8');
const script = readFileSync(join(docs, 'assets/docs.js'), 'utf8');
const listed = [...script.matchAll(/\['([a-z0-9_-]+\.html)', '/g)].map(match => match[1]);
const idsIn = html => [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);

test('the guides are HTML, with no Markdown left in docs', () => {
  assert.deepEqual(readdirSync(docs).filter(name => name.endsWith('.md')), []);
  assert.ok(!existsSync(join(root, 'TODO.md')));
  assert.ok(pages.includes('index.html'));
});

test('every guide is in the list of guides, and everything listed exists', () => {
  assert.deepEqual([...listed].sort(), pages);
  assert.equal(new Set(listed).size, listed.length);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('every page has the shared shell, one title, and unique anchors', () => {
  for (const name of pages) {
    const html = read(name);
    for (const part of ['<!doctype html>', '<html lang="en">', '<meta charset="utf-8">', '<meta name="viewport"', '<link rel="stylesheet" href="assets/docs.css">', '<script src="assets/docs.js"></script>', '<main>', '</main>']) {
      assert.ok(html.includes(part), `${name} has ${part}`);
    }
    assert.match(html, /<title>[^<]+<\/title>/, name);
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, `${name} has one h1`);
    const ids = idsIn(html);
    assert.equal(new Set(ids).size, ids.length, `${name} repeats an id`);
  }
});

test('no page loads anything from the network', () => {
  for (const name of pages) {
    const html = read(name);
    assert.doesNotMatch(html, /<(?:script|img|iframe|video|audio|source)\b[^>]*\ssrc="(?:https?:)?\/\//i, name);
    assert.doesNotMatch(html, /<link\b[^>]*\shref="(?:https?:)?\/\//i, name);
  }
  assert.doesNotMatch(readFileSync(join(docs, 'assets/docs.css'), 'utf8'), /url\(|@import/);
});

test('every local link, anchor, and image resolves', () => {
  const problems = [];
  const anchors = new Map(pages.map(name => [name, new Set(idsIn(read(name)))]));
  for (const name of pages) {
    const html = read(name);
    for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      if (/^[a-z]+:/i.test(href)) continue;
      const [path, hash] = href.replace(/&amp;/g, '&').split('#');
      const target = path ? resolve(docs, path) : join(docs, name);
      if (!existsSync(target)) { problems.push(`${name}: ${href} doesn't exist`); continue; }
      if (hash && target.endsWith('.html') && dirname(target) === resolve(docs) && !anchors.get(target.slice(resolve(docs).length + 1))?.has(hash)) problems.push(`${name}: ${href} has no such anchor`);
    }
    for (const [, src] of html.matchAll(/<(?:img|source)\b[^>]*\ssrc="([^"]+)"/g)) {
      if (/^(?:[a-z]+:|\/\/)/i.test(src)) continue;
      const path = src.replace(/&amp;/g, '&').split(/[?#]/, 1)[0];
      if (!path || !existsSync(resolve(docs, path))) problems.push(`${name}: ${src} doesn't exist`);
    }
    for (const [, srcset] of html.matchAll(/<(?:img|source)\b[^>]*\ssrcset="([^"]+)"/g)) {
      for (const candidate of srcset.replace(/&amp;/g, '&').split(',')) {
        const token = candidate.trim().split(/\s+/)[0];
        if (!token || /^(?:[a-z]+:|\/\/)/i.test(token)) continue;
        const path = token.split(/[?#]/, 1)[0];
        if (!path || !existsSync(resolve(docs, path))) problems.push(`${name}: ${token} doesn't exist`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('files outside the guides point at pages that exist', () => {
  const problems = [];
  for (const file of ['AGENTS.md', 'README.md']) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const [, path, hash] of text.matchAll(/\]\((docs\/[^)#\s]+)(?:#([^)\s]+))?\)/g)) {
      if (!existsSync(join(root, path))) { problems.push(`${file}: ${path}`); continue; }
      if (hash && path.endsWith('.html') && !idsIn(readFileSync(join(root, path), 'utf8')).includes(hash)) problems.push(`${file}: ${path}#${hash}`);
    }
  }
  assert.deepEqual(problems, []);
});

const shape = path => path.replace(/\{[^}]+\}/g, '{}');
const documented = () => {
  const routes = new Set();
  for (const [, cell] of read('api.html').matchAll(/<tr><td>((?:<span class="verb [a-z]+">[A-Z]+<\/span> )+<code>[^<]+<\/code>)<\/td>/g)) {
    const path = cell.match(/<code>([^<]+)<\/code>/)[1];
    for (const [, verb] of cell.matchAll(/class="verb [a-z]+">([A-Z]+)</g)) routes.add(`${verb} ${shape(path)}`);
  }
  return routes;
};

test('the API guide and the OpenAPI contract list the same routes', () => {
  const contract = new Set();
  const spec = JSON.parse(readFileSync(join(root, 'server-assets/openapi.json'), 'utf8'));
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const verb of ['get', 'head', 'post', 'put', 'patch', 'delete']) {
      if (item[verb]) contract.add(`${verb.toUpperCase()} ${shape(path)}`);
    }
  }
  const guide = documented();
  assert.deepEqual([...guide].filter(route => !contract.has(route)).sort(), [], 'in the guide, not the contract');
  assert.deepEqual([...contract].filter(route => !guide.has(route)).sort(), [], 'in the contract, not the guide');
});

test('every path the server matches is in the API guide', () => {
  const source = readFileSync(join(root, 'src/adapters/web.ts'), 'utf8');
  const paths = new Set(shape([...documented()].map(route => route.split(' ')[1]).join('\n')).split('\n'));
  const found = new Set();
  for (const [, path] of source.matchAll(/'\/api(\/[a-z0-9/_-]*[a-z0-9_-])'/g)) if (!path.startsWith('/v1')) found.add(path);
  // Patterns like /^\/api\/items\/[^/]+\/image$/, including one list of alternatives.
  for (const [, body] of source.matchAll(/\/\^\\\/api\\\/((?:[^/\s]|\\\/|\[\^\/\])+)\$\/\.test\(path\)/g)) {
    if (body.includes('(?:') && /\(\?:.*\(\?:/.test(body)) continue; // The agent's routes, which the contract test covers.
    const plain = `/${body.replace(/\\\//g, '/').replace(/\[\^\/\]\+/g, '{}')}`;
    const alternatives = plain.match(/\(\?:([^)]+)\)/);
    for (const path of alternatives ? alternatives[1].split('|').map(word => plain.replace(alternatives[0], word)) : [plain]) found.add(path);
  }
  assert.ok(found.size > 40, `found ${found.size} paths, so the patterns above need updating`);
  assert.deepEqual([...found].filter(path => !paths.has(path)).sort(), []);
});

test('the MCP guide lists every tool a client gets, and every one it does not', async () => {
  const { TOOLS } = await import('../dist/core/tools.js');
  const names = tools => tools.map(tool => tool.name).sort();
  const html = read('mcp.html');
  const rows = [...html.matchAll(/<tr id="tool-([a-z_]+)">/g)].map(match => match[1]).sort();
  assert.deepEqual(rows, names(TOOLS.filter(tool => tool.mcp)), 'rows under Tools');
  const section = html.slice(html.indexOf('<h2 id="not-offered">'), html.indexOf('<h2 id="keeping-this-page-current">'));
  const refused = [...section.matchAll(/<tr id="not-[a-z_]+"><td>(.*?)<\/td>/g)]
    .flatMap(match => [...match[1].matchAll(/<code>([a-z_]+)<\/code>/g)].map(code => code[1])).sort();
  assert.deepEqual(refused, names(TOOLS.filter(tool => !tool.mcp)), 'tools under Not offered');
  assert.match(html, new RegExp(`offers ${rows.length} of its ${TOOLS.length} tools`), 'the count in the first paragraph');
  assert.match(section, new RegExp(`These ${refused.length} tools`), 'the count under Not offered');
  const offered = new Set(TOOLS.filter(tool => tool.mcp).map(tool => `fn_internet_${tool.name}`));
  for (const name of pages) {
    for (const [mention] of read(name).matchAll(/fn_internet_[a-z_]+/g)) assert.ok(offered.has(mention), `${name} names ${mention}, which MCP doesn't offer`);
  }
});
