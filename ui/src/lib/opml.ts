const MAX_FILE_BYTES = 8 * 1024 * 1024;

export interface OpmlOutline { label?: string; url: string; folder?: string }
export interface OpmlFile { feeds: OpmlOutline[]; repeated: number }

const TOP_CONTAINERS = new Set(['websites', 'podcasts']);

function folderFromPath(path: readonly string[]): string | undefined {
  const parts = path.length > 0 && TOP_CONTAINERS.has(path[0]!.toLowerCase()) ? path.slice(1) : path;
  const joined = parts.join(' / ').replace(/\s+/g, ' ').trim().slice(0, 60).trim();
  return joined || undefined;
}

/** Read only RSS subscription outlines. OPML also supports links and included outlines, which are never opened. */
export async function readOpmlFile(file: File): Promise<OpmlFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error('Choose an OPML file of 8 MB or less.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let encoding = 'utf-8';
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) encoding = 'utf-16le';
  else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) encoding = 'utf-16be';
  else {
    const declaration = new TextDecoder().decode(bytes.subarray(0, 256));
    encoding = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([\w.-]+)["']/i.exec(declaration)?.[1] ?? encoding;
  }
  let text: string;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('The file’s text encoding could not be read. Save the OPML as UTF-8 and try again.'); }
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Choose an OPML file without document types or custom entities.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  const body = Array.from(root.children).find(child => child.localName === 'body' && child.namespaceURI === root.namespaceURI);
  if (root.localName !== 'opml' || !body || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('Choose a valid OPML subscription file.');
  }

  const feeds: OpmlOutline[] = [];
  const seen = new Set<string>();
  let repeated = 0;
  const pending: { node: Element; path: string[] }[] = Array.from(body.children).reverse().map(node => ({ node, path: [] }));
  while (pending.length) {
    const { node, path } = pending.pop()!;
    if (node.localName !== 'outline' || node.namespaceURI !== root.namespaceURI) continue;
    const type = node.getAttribute('type')?.trim().toLowerCase();
    if (type === 'include' || type === 'link') continue;
    const url = node.getAttribute('xmlUrl')?.trim();
    const label = (node.getAttribute('text')?.trim() || node.getAttribute('title')?.trim() || '').replace(/\s+/g, ' ');
    if (url && (!type || ['rss', 'atom', 'feed', 'podcast'].includes(type))) {
      if (seen.has(url)) repeated++;
      else {
        seen.add(url);
        const folder = folderFromPath(path);
        feeds.push({ ...(label ? { label: label.slice(0, 200) } : {}), url, ...(folder ? { folder } : {}) });
      }
    }
    const nextPath = !url && label ? [...path, label] : path;
    for (let i = node.children.length - 1; i >= 0; i--) pending.push({ node: node.children[i]!, path: nextPath });
  }
  if (!feeds.length) throw new Error('This file contains no feed subscriptions.');
  return { feeds, repeated };
}
