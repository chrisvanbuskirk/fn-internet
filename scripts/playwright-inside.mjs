// How Playwright's library goes inside the packaged server. Playwright reads its own package.json and browsers.json by
// a path it works out at run time, and a single executable has no such files beside it. This names both as plain
// requires, so the bundler takes them in like any other module. It fails the build if a version of Playwright no longer
// has exactly those two reads, so a change there can't quietly leave the server without its browser.
//
// Nothing else of Playwright is changed, and no browser is bundled or downloaded: the server uses the Google Chrome
// already installed on the computer.
import { readFileSync } from 'node:fs';

const READS = [
  [/require\(import_path\d*\.default\.join\(packageRoot, "package\.json"\)\)/g, 'require("../package.json")'],
  [/require\(import_path\d*\.default\.join\(packageRoot, "browsers\.json"\)\)/g, 'require("../browsers.json")'],
];

/** An esbuild plugin. Give it to any build that bundles `playwright-core`. */
export const playwrightInside = {
  name: 'playwright-inside',
  setup(build) {
    build.onLoad({ filter: /playwright-core[\\/]lib[\\/]coreBundle\.js$/ }, args => {
      let contents = readFileSync(args.path, 'utf8');
      for (const [read, literal] of READS) {
        const found = contents.match(read)?.length ?? 0;
        if (found !== 1) throw new Error(`playwright-core has changed how it reads its own files (${found} matches for ${read}). Update scripts/playwright-inside.mjs for this version.`);
        contents = contents.replace(read, literal);
      }
      return { contents, loader: 'js' };
    });
  },
};
