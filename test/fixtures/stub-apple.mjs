// Loaded with --import in front of the real CLI, so nothing there reaches Apple or a publisher. It answers with Apple's
// response shapes, and STUB_APPLE_FAILURES says what the first requests should get instead, such as "503" or "503,503".
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const failures = (process.env.STUB_APPLE_FAILURES ?? '').split(',').filter(Boolean).map(Number);
const show = { kind: 'podcast', collectionId: 100, collectionName: 'A synthetic show', feedUrl: 'https://podcasts.testsite.org/100.xml' };
const FEED = '<rss version="2.0"><channel><title>A synthetic show</title><item><title>One</title><link>https://podcasts.testsite.org/1</link></item></channel></rss>';

function bodyFor(url) {
  if (url.hostname === 'podcasts.testsite.org') return FEED;
  if (url.hostname !== 'itunes.apple.com') throw new Error(`Unexpected request to ${url.hostname}`);
  return JSON.stringify(url.pathname.includes('/rss/') ? { feed: { entry: { id: { attributes: { 'im:id': '100' } } } } } : { results: [show] });
}

dns.lookup = async () => [{ address: '8.8.8.8', family: 4 }];
https.request = (url, _options, callback) => {
  const req = new EventEmitter();
  req.setTimeout = () => req;
  req.destroy = error => { if (error) req.emit('error', error); return req; };
  req.end = () => queueMicrotask(() => {
    const status = failures.shift() ?? 200;
    const res = new PassThrough();
    res.statusCode = status;
    res.headers = {};
    callback(res);
    res.end(status === 200 ? bodyFor(url) : '');
  });
  return req;
};
