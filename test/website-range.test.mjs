// The site's one bit of code for its own files: the videos answer byte ranges, which Safari needs to play them.
import assert from 'node:assert/strict';
import test from 'node:test';
import worker, { rangeOf } from '../website/media/range.js';

const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
const assets = (status = 200) => ({
  fetch: async () => (status === 200
    ? new Response(bytes, { status, headers: { 'content-type': 'video/mp4', etag: '"v1"', 'cache-control': 'public, max-age=31536000, immutable' } })
    : new Response(null, { status })),
});
const ask = (headers = {}, method = 'GET', status = 200) => worker.fetch(new Request('https://fninter.net/_astro/fn-internet.mp4', { method, headers }), { ASSETS: assets(status) });

test('a range is read the way HTTP says', () => {
  assert.deepEqual(rangeOf('bytes=0-1', 1000), [0, 1]);
  assert.deepEqual(rangeOf('bytes=990-', 1000), [990, 999]);
  assert.deepEqual(rangeOf('bytes=-10', 1000), [990, 999]);
  assert.deepEqual(rangeOf('bytes=-5000', 1000), [0, 999]);
  assert.deepEqual(rangeOf('bytes=900-5000', 1000), [900, 999]);
  assert.equal(rangeOf('bytes=1000-', 1000), 'unsatisfiable');
  assert.equal(rangeOf('bytes=-0', 1000), 'unsatisfiable');
  assert.equal(rangeOf('bytes=5-4', 1000), 'unsatisfiable');
  assert.equal(rangeOf('bytes=-', 1000), null);
  assert.equal(rangeOf('bytes=0-1,5-6', 1000), null);
  assert.equal(rangeOf('items=0-1', 1000), null);
  assert.equal(rangeOf(null, 1000), null);
});

test("Safari's first probe gets two bytes and a 206", async () => {
  const response = await ask({ range: 'bytes=0-1' });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 0-1/1000');
  assert.equal(response.headers.get('content-length'), '2');
  assert.equal(response.headers.get('accept-ranges'), 'bytes');
  assert.equal(response.headers.get('content-type'), 'video/mp4');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes.slice(0, 2));
});

test('a range in the middle or at the end is exactly those bytes', async () => {
  const middle = await ask({ range: 'bytes=300-399' });
  assert.equal(middle.status, 206);
  assert.deepEqual(new Uint8Array(await middle.arrayBuffer()), bytes.slice(300, 400));
  const end = await ask({ range: 'bytes=-10' });
  assert.equal(end.headers.get('content-range'), 'bytes 990-999/1000');
  assert.deepEqual(new Uint8Array(await end.arrayBuffer()), bytes.slice(990));
});

test('no range, several ranges, or an old If-Range gets the whole file, saying ranges work', async () => {
  for (const headers of [{}, { range: 'bytes=0-1,5-6' }, { range: 'bytes=0-1', 'if-range': '"v0"' }]) {
    const response = await ask(headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal((await response.arrayBuffer()).byteLength, 1000);
  }
  assert.equal((await ask({ range: 'bytes=0-1', 'if-range': '"v1"' })).status, 206);
});

test('a range past the end is refused with the size', async () => {
  const response = await ask({ range: 'bytes=5000-' });
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('content-range'), 'bytes */1000');
});

test('anything but a file passes through as the asset server answered', async () => {
  assert.equal((await ask({ range: 'bytes=0-1' }, 'GET', 404)).status, 404);
  assert.equal((await ask({ 'if-none-match': '"v1"' }, 'GET', 304)).status, 304);
});
