// Answers byte-range requests for the site's videos, and nothing else. Workers static assets answer a Range request
// with the whole file and a 200, and Safari won't play a video from a server that does that, so `/_astro/*.mp4` runs
// this first (`run_worker_first` in ../wrangler.jsonc). Every other path is served as a file, with no Worker.
// The file's own headers, public/_headers included, come through as they are.

const RANGE = /^bytes=(\d*)-(\d*)$/;

/** The one range asked for, as [first, last] bytes, null to send the whole file, or 'unsatisfiable'. */
export function rangeOf(header, size) {
  const match = header ? RANGE.exec(header.trim()) : null;
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let first;
  let last;
  if (match[1] === '') {
    first = Math.max(0, size - Number(match[2]));
    last = size - 1;
  } else {
    first = Number(match[1]);
    last = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (first > last || first >= size) return 'unsatisfiable';
  return [first, last];
}

export default {
  async fetch(request, env) {
    const file = await env.ASSETS.fetch(request);
    if (file.status !== 200) return file;
    const headers = new Headers(file.headers);
    headers.set('accept-ranges', 'bytes');
    const asked = request.headers.get('range');
    const ifRange = request.headers.get('if-range');
    // Several ranges at once, a range with an old If-Range, or a compressed file: the whole file, as HTTP allows.
    if (!asked || !RANGE.test(asked.trim()) || (ifRange && ifRange !== file.headers.get('etag')) || file.headers.get('content-encoding') || !file.body) {
      return new Response(file.body, { status: 200, headers });
    }
    // The asset server gives no length, so the file is read here. The videos are about 9 MB.
    const bytes = await file.arrayBuffer();
    const range = rangeOf(asked, bytes.byteLength);
    if (range === null) return new Response(bytes, { status: 200, headers });
    if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { 'accept-ranges': 'bytes', 'content-range': `bytes */${bytes.byteLength}` } });
    const [first, last] = range;
    headers.set('content-range', `bytes ${first}-${last}/${bytes.byteLength}`);
    headers.set('content-length', String(last - first + 1));
    return new Response(request.method === 'HEAD' ? null : bytes.slice(first, last + 1), { status: 206, headers });
  },
};
