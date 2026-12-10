import { defineConfig } from 'astro/config';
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
          html = html.replace(/<section data-where="repository">[\s\S]*?<\/section>\n?/g, '');
          html = html.replace(/href="\.\.\/([^"]*)"/g, (whole, path) => {
            if (path.startsWith('server-assets/openapi.json')) return whole;
            const kind = path === '' || path.endsWith('/') ? 'tree' : 'blob';
            return `href="${REPO}/${kind}/develop/${path}"`;
          });
          html = html.replace(/href="([a-z-]+\.html)(?:#[^"]*)?"/g, (whole, file) =>
            kept.has(file) ? `href="${REPO}/blob/develop/docs/${file}"` : whole);
          for (const [, picture] of html.matchAll(/(?:src|srcset|href)="(images\/[^"#? ]+)"/g)) pictures.add(picture);
          await writeFile(new URL(name, to), html);
        }
        for (const picture of pictures) {
          await mkdir(new URL('.', new URL(picture, to)), { recursive: true });
          await cp(new URL(picture, docs), new URL(picture, to));
        }

        await mkdir(new URL('server-assets/', dir), { recursive: true });
        await cp(new URL('server-assets/openapi.json', repoRoot), new URL('server-assets/openapi.json', dir));

        // The site's own pages may only link to a guide that is on the site.
        for (const name of await readdir(dir)) {
          if (!name.endsWith('.html')) continue;
          const page = await readFile(new URL(name, dir), 'utf8');
          for (const [, file] of page.matchAll(/href="\/docs\/([a-z-]+\.html)/g)) {
            if (!shown.has(file)) throw new Error(`${name} links to /docs/${file}, which the website leaves out`);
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
