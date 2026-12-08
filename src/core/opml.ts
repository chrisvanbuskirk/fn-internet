import { randomUUID } from 'node:crypto';
import { closeSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFeedUrl } from '../connectors/http.js';
import { privateDirectory } from './credentials.js';
import type { Store } from './store.js';
import type { SubscriptionKind } from './types.js';

/** XML 1.0 attribute values. Name and address are data, including when they contain quotes or ampersands. */
function attribute(text: string): string {
  return text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
}

/** Only subscriptions are portable. The caller cannot select a filesystem path or export other source configuration. */
export function exportFeedSubscriptions(store: Store, dataDir: string, kind: 'all' | SubscriptionKind) {
  const folder = join(dataDir, 'exports');
  privateDirectory(folder);
  const name = `fn-internet-feeds-${new Date().toISOString().slice(0, 10)}-${randomUUID()}.opml`;
  const temporary = join(folder, name + '.partial');
  const file = openSync(temporary, 'wx', 0o600);
  let count = 0;
  try {
    try {
      writeFileSync(file, '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n  <head><title>fn internet subscriptions</title></head>\n  <body>\n');
      for (const connectorId of ['rss', 'podcast'] as const) {
        if (kind !== 'all' && kind !== connectorId) continue;
        const grouped = new Map<string, { name: string; address: string }[]>();
        const unfiled: { name: string; address: string }[] = [];
        for (const source of store.subscriptionOutlines(connectorId)) {
          let address: string;
          try { address = parseFeedUrl(source.url).href; } catch { continue; }
          if (source.folder) {
            const list = grouped.get(source.folder) ?? [];
            list.push({ name: source.name, address });
            grouped.set(source.folder, list);
          } else {
            unfiled.push({ name: source.name, address });
          }
        }
        if (!grouped.size && !unfiled.length) continue;
        writeFileSync(file, `    <outline text="${connectorId === 'rss' ? 'Websites' : 'Podcasts'}">\n`);
        for (const [folderName, entries] of [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))) {
          writeFileSync(file, `      <outline text="${attribute(folderName)}">\n`);
          for (const entry of entries) {
            writeFileSync(file, `        <outline type="rss" text="${attribute(entry.name)}" xmlUrl="${attribute(entry.address)}"/>\n`);
            count++;
          }
          writeFileSync(file, '      </outline>\n');
        }
        for (const entry of unfiled) {
          writeFileSync(file, `      <outline type="rss" text="${attribute(entry.name)}" xmlUrl="${attribute(entry.address)}"/>\n`);
          count++;
        }
        writeFileSync(file, '    </outline>\n');
      }
      writeFileSync(file, '  </body>\n</opml>\n');
    } finally { closeSync(file); }
    renameSync(temporary, join(folder, name));
    return { name, count };
  } finally { rmSync(temporary, { force: true }); }
}
