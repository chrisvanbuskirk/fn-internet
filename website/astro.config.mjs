import { defineConfig } from 'astro/config';
import { statSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import vm from 'node:vm';

const REPO = 'https://github.com/chrisvanbuskirk/fn-internet';
const repoRoot = new URL('../', import.meta.url);
const docs = new URL('docs/', repoRoot);

// Which guides the site shows is decided where a guide is added: the list in docs/assets/docs.js. A group marked
// 'repository' there is the project's own working files, such as plans and the to-do, and stays off the site.
// Only a page in a group without the mark is copied, so a page nobody listed isn't published by accident.
async function guideList() {
  const script = await readFile(new URL('assets/docs.js', docs), 'utf8');
  const found = script.match(/const GUIDES = (\[\n[\s\S]*?\n {2}\]);\n/);
  if (!found) throw new Error('docs/assets/docs.js: the list of guides is not where the website expects it');
  const shown = new Set();
  const kept = new Set();
  for (const [, pages, where] of vm.runInNewContext(found[1])) {
    for (const [file] of pages) (where === 'repository' ? kept : shown).add(file);
  }
  if (!shown.has('index.html')) throw new Error('docs/assets/docs.js: the website needs index.html in a group it shows');
  return { shown, kept };
}

function stripRepositorySections(html, name) {
  const openTag = /<section\b[^>]*\bdata-where="repository"[^>]*>/gi;
  const tag = /<\/?section\b[^>]*>/gi;
  let result = '';
  let cursor = 0;
  while (true) {
    openTag.lastIndex = cursor;
    const match = openTag.exec(html);
    if (!match) break;
    result += html.slice(cursor, match.index);
    tag.lastIndex = match.index + match[0].length;
    let depth = 1;
    let end = -1;
    while (depth > 0) {
      const next = tag.exec(html);
      if (!next) throw new Error(`${name}: unclosed <section data-where="repository">`);
      depth += next[0].startsWith('</') ? -1 : 1;
      if (depth === 0) end = next.index + next[0].length;
    }
    cursor = html[end] === '\n' ? end + 1 : end;
  }
  result += html.slice(cursor);
  if (/<[^>]+data-where="repository"/i.test(result)) {
    throw new Error(`${name}: unexpected data-where="repository" element remained after stripping`);
  }
  return result;
}

function collectImages(html, into) {
  const add = raw => {
    const clean = raw.split(/[?#]/, 1)[0];
    if (clean.startsWith('images/')) into.add(clean);
  };
  for (const [, value] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) add(value.trim());
  for (const [, value] of html.matchAll(/\bsrcset="([^"]+)"/g)) {
    for (const candidate of value.split(',')) {
      const token = candidate.trim().split(/\s+/)[0];
      if (token) add(token);
    }
  }
}

async function htmlFilesIn(dirUrl, prefix = '') {
  const files = [];
  for (const entry of await readdir(dirUrl, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await htmlFilesIn(new URL(`${entry.name}/`, dirUrl), rel));
    } else if (entry.name.endsWith('.html')) {
      files.push({ rel, url: new URL(entry.name, dirUrl) });
    }
  }
  return files;
}

// The guides are the hand-written pages in docs/, and those files stay the source. A build copies the ones the site
// shows to /docs/ as they are, with four changes. A part of a page marked data-where="repository" is left out. A
// link to a page the site leaves out, or to a file elsewhere in the repository, goes to GitHub. The API contract is
// copied so its link keeps working. And the copy of docs.js is told it is on the website.
function guides() {
  return {
    name: 'fn-internet-guides',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const { shown, kept } = await guideList();
        const to = new URL('docs/', dir);
        await mkdir(to, { recursive: true });
        await cp(new URL('assets/', docs), new URL('assets/', to), { recursive: true });

        const flag = 'const ON_WEBSITE = false;';
        const scriptFile = new URL('assets/docs.js', to);
        const script = await readFile(scriptFile, 'utf8');
        if (script.split(flag).length !== 2) throw new Error(`docs/assets/docs.js: expected one "${flag}"`);
        await writeFile(scriptFile, script.replace(flag, 'const ON_WEBSITE = true;'));

        const pictures = new Set();
        for (const name of shown) {
          let html = await readFile(new URL(name, docs), 'utf8');
          html = stripRepositorySections(html, name);
          html = html.replace(/href="\.\.\/([^"]*)"/g, (whole, path) => {
            if (path === 'server-assets/openapi.json' || path.startsWith('server-assets/openapi.json#')) return whole;
            const target = path.split(/[?#]/, 1)[0];
            let isDir = target === '' || target.endsWith('/');
            if (!isDir) {
              try { isDir = statSync(new URL(target, repoRoot)).isDirectory(); } catch { /* leave as blob */ }
            }
            const kind = isDir ? 'tree' : 'blob';
            return `href="${REPO}/${kind}/main/${path}"`;
          });
          html = html.replace(/href="([a-z0-9_-]+\.html)(#[^"]*)?"/g, (whole, file, hash = '') => {
            if (kept.has(file)) return `href="${REPO}/blob/main/docs/${file}${hash}" data-repo-doc`;
            if (shown.has(file)) {
              const clean = file === 'index.html' ? '/docs/' : `/docs/${file.slice(0, -5)}`;
              return `href="${clean}${hash}"`;
            }
            return whole;
          });
          collectImages(html, pictures);
          await writeFile(new URL(name, to), html);
        }
        for (const picture of pictures) {
          await mkdir(new URL('.', new URL(picture, to)), { recursive: true });
          await cp(new URL(picture, docs), new URL(picture, to));
        }

        await mkdir(new URL('server-assets/', dir), { recursive: true });
        await cp(new URL('server-assets/openapi.json', repoRoot), new URL('server-assets/openapi.json', dir));

        // Every page in the built site may only link to a guide that is on the site.
        for (const { rel, url } of await htmlFilesIn(dir)) {
          const page = await readFile(url, 'utf8');
          for (const [, target] of page.matchAll(/href="\/docs\/([a-z0-9_-]+(?:\.html)?)\/?(?:[#?][^"]*)?"/g)) {
            const file = target.endsWith('.html') ? target : `${target}.html`;
            if (!shown.has(file)) throw new Error(`${rel} links to /docs/${target}, which the website leaves out`);
          }
        }
        logger.info(`copied ${shown.size} guides to /docs/, and left ${kept.size} in the repository`);
      },
    },
  };
}

export default defineConfig({
  site: 'https://fninter.net',
  integrations: [guides()],
  build: { inlineStylesheets: 'never' },
  devToolbar: { enabled: false },
});
