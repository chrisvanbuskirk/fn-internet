#!/usr/bin/env node
// How many feeds from Apple's search the app can actually add, for running by hand. It makes real requests
// to Apple and to publishers' feed hosts, so it never runs in CI. It uses no account or credential, opens
// no library, and writes nothing. Run `npm run build` first. Usage: check-podcast-search.mjs [rows per word]
// `check-podcast-search.mjs top` asks for each top-shows chart instead, and fetches no feeds. Apple doesn't
// currently document that feed, so this is how to find out it has changed. It exits with 1 if a chart fails.
import { searchApplePodcasts, topApplePodcasts } from '../dist/connectors/apple-podcasts.js';
import { PODCAST_GENRES } from '../dist/core/catalog.js';
import dns from 'node:dns/promises';
import { fetchFeed, isPublicAddress, parseFeedUrl, PODCAST_FEED_BYTES } from '../dist/connectors/http.js';
import { createPodcastConnector } from '../dist/connectors/podcast.js';
import { checkFoundFeed } from '../dist/core/connections.js';

const WORDS = ['arts', 'business', 'comedy', 'education', 'fiction', 'health', 'history', 'music', 'news', 'science', 'sports', 'technology', 'true crime'];
const topMode = process.argv[2] === 'top';
const rowsPerWord = topMode ? 0 : Number(process.argv[2] ?? 10);
const PAUSE_MS = 4_000;
const PARALLEL = 4;
const MEASURE_LIMIT = 64 * 1024 * 1024;
const LIMIT = PODCAST_FEED_BYTES;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const megabytes = bytes => Math.round(bytes / 104_857.6) / 10;

/** The connector stops at its limit, so this reads on, up to a bound, to say how far over a feed is. Each hop has to be public. */
async function realSize(address) {
  let url = parseFeedUrl(address);
  for (let hop = 0; hop <= 3; hop += 1) {
    const answers = await dns.lookup(url.hostname, { all: true, verbatim: true });
    if (!answers.length || answers.some(answer => !isPublicAddress(answer.address))) throw new Error('Not a public address.');
    const response = await fetch(url, { redirect: 'manual', headers: { 'Accept-Encoding': 'identity', 'User-Agent': 'fn-internet/0.1' }, signal: AbortSignal.timeout(60_000) });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      url = parseFeedUrl(new URL(response.headers.get('location'), url).href);
      continue;
    }
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > MEASURE_LIMIT) { await response.body.cancel().catch(() => {}); return `over ${megabytes(MEASURE_LIMIT)} MiB`; }
    }
    return `${megabytes(bytes)} MiB`;
  }
  throw new Error('Too many redirects.');
}

async function check(show) {
  let response;
  const fetcher = async (url, options) => { response = await fetchFeed(url, options); return response; };
  const checked = await checkFoundFeed(show.feedUrl, read => createPodcastConnector(async () => read), fetcher);
  return checked.status === 'ready' ? { outcome: 'ok', bytes: Buffer.byteLength(response.body) } : { outcome: checked.message, ...(response ? { bytes: Buffer.byteLength(response.body) } : {}) };
}

if (topMode) {
  const charts = [];
  for (const [index, [name, genreId]] of [['All', undefined], ...Object.entries(PODCAST_GENRES)].entries()) {
    if (index) await sleep(PAUSE_MS * 2);
    try {
      const { feeds, complete } = await topApplePodcasts({ country: 'US', ...(genreId ? { genreId } : {}), signal: AbortSignal.timeout(30_000) });
      charts.push({ name, shows: feeds.length, complete, withFeed: feeds.filter(show => show.feedUrl).length, first: feeds[0]?.name });
    } catch (error) { charts.push({ name, error: error.message }); }
  }
  process.stdout.write(`${JSON.stringify(charts, null, 2)}\n`);
  process.exit(charts.some(chart => chart.error) ? 1 : 0);
}

const shows = new Map();
let failedSearches = 0;
for (const [index, term] of WORDS.entries()) {
  if (index) await sleep(PAUSE_MS);
  try {
    for (const show of await searchApplePodcasts({ term, country: 'US', limit: rowsPerWord, signal: AbortSignal.timeout(20_000) })) shows.set(show.id, show);
  } catch (error) { failedSearches += 1; process.stderr.write(`Search failed: ${error.message}\n`); }
}

const rows = [...shows.values()];
const addable = rows.filter(show => show.feedUrl);
const results = [];
for (let start = 0; start < addable.length; start += PARALLEL) {
  results.push(...await Promise.all(addable.slice(start, start + PARALLEL).map(async show => ({ show, ...await check(show) }))));
}

const outcomes = {};
for (const { outcome } of results) outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
const accepted = results.filter(result => result.outcome === 'ok');
const sizes = results.filter(result => result.bytes !== undefined).map(result => result.bytes).sort((a, b) => a - b);
const refused = results.filter(result => result.outcome !== 'ok');
const sizeRefused = refused.filter(result => /too large/i.test(result.outcome));
for (const result of sizeRefused) {
  try { result.size = await realSize(result.show.feedUrl); } catch { result.size = 'unknown'; }
}

process.stdout.write(`${JSON.stringify({
  words: WORDS.length, failedSearches, rows: rows.length, noFeed: rows.length - addable.length,
  checked: results.length, accepted: accepted.length, outcomes,
  sizeRefused: sizeRefused.length,
  sizes: sizes.length ? { medianMiB: megabytes(sizes[Math.floor(sizes.length / 2)]), largestMiB: megabytes(sizes.at(-1)), overHalfTheLimit: sizes.filter(bytes => bytes > LIMIT / 2).length } : null,
  refused: refused.map(({ show, outcome, size }) => ({ name: show.name, episodes: show.episodes, host: new URL(show.feedUrl).host, outcome, ...(size ? { size } : {}) })),
}, null, 2)}\n`);
if (failedSearches || !rows.length) process.exitCode = 1;
