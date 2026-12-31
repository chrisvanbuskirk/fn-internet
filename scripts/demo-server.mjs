#!/usr/bin/env node
// A complete synthetic library for designing and checking the app. Every source, post and
// image here is invented, nothing leaves this computer, and it never opens a real library.
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { KeyStoreUnavailable, osKeyStore } from '../dist/core/keystore.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { Agent } from '../dist/core/agent.js';
import { AgentCliReleases } from '../dist/core/agent-cli-releases.js';
import { feedSizeError } from '../dist/connectors/http.js';
import { ProviderRefusedError } from '../dist/connectors/api-http.js';
import { WhisperModelError } from '../dist/core/whisper-models.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';
import { createMastodonConnector } from '../dist/connectors/mastodon.js';

const uncoveredCountry = process.env.DEMO_UNCOVERED_COUNTRY;
// --youtube-down keeps YouTube's stand-in failing after setup, for working on how a refresh with failures looks.
// --slow-refresh SECONDS makes each website take that long and bring a new article, for working on how the window follows one.
// --tailscale-origin ORIGIN answers as that private Serve origin, so a phone signs in and is held to what it was allowed,
// as on a real library. Add the Serve route to this port by hand, and take it away afterwards.
const { values } = parseArgs({ options: { port: { type: 'string', default: '4399' }, 'tailscale-origin': { type: 'string' }, 'ui-port': { type: 'string', default: '1420' }, empty: { type: 'boolean' }, 'keep-in': { type: 'string' }, keys: { type: 'string' }, 'youtube-down': { type: 'boolean' }, 'slow-refresh': { type: 'string' } } });
const hours = n => new Date(Date.now() - n * 3_600_000).toISOString();

const WEBSITES = {
  'The Slow Web': [
    ['Why I stopped optimizing my reading list', 'A list that only grows is not a library. It is a debt. What changed when I started letting things go.'],
    ['The small joy of a personal homepage', 'Twenty years of tiny sites, and what they still get right about being a person online.'],
    ['Notes on attention, written by hand', 'Paper does not have a notification tray. An experiment in slower thinking, three months in.'],
    ['A field guide to independent newsletters', 'How to find the writers who are not trying to grow, and why they are often the best ones.'],
  ],
  'Tiny Atlas': [
    ['The last map shop on Canal Street', 'Three generations, one flat file drawer, and the customers who still come in for paper.'],
    ['Walking the edges of an unfinished city', 'What you notice when a neighborhood is drawn before it is built.'],
    ['Every lighthouse keeper’s log I could find', 'A quiet archive of weather, boredom, and very occasional drama.'],
  ],
  'Field Notes on Software': [
    ['Local-first is a promise about who owns the mess', 'Your data on your disk means your backups, your migrations, and your 2 a.m. problems. It is still worth it.'],
    ['SQLite, one more time, with feeling', 'What a single file can carry, and the point at which it finally cannot.'],
    ['The case for finite feeds', 'A feed with an end is a design decision. Here is what it costs and what it gives back.'],
  ],
};
const CHANNELS = {
  'Workshop Hours': ['Restoring a 1952 hand plane, start to finish', 'I built a chair with no power tools', 'The joint that holds everything together'],
  'Long Shot Cinema': ['How one lens defined a decade of film', 'The most patient opening shot ever made', 'Why old movies are so quiet'],
  'Night Garden': ['Moths of the high desert, filmed in 4K', 'What actually happens in a pond after dark'],
  'Field Recordings': ['Ten minutes of rain on a tin roof', 'Recording a city at four in the morning'],
  'Small Engines': ['Rebuilding a carburetor on the kitchen table', 'Why old motors are easier to fix'],
};
const SHOWS = {
  'Good Company Radio': ['Episode 212: The people who repair things', 'Episode 211: A short history of the waiting room', 'Episode 210: What makes a neighbor'],
  'The Quiet Hour': ['Listening to the last glacier in the range', 'A conversation with a sound archivist'],
  'Second Draft': ['Rewriting your first novel, twenty years later', 'The editor who said no to everyone'],
};
const X_PEOPLE = [
  ['1', 'avery', 'Avery Lin'], ['2', 'jordanmakes', 'Jordan Reyes'], ['3', 'robin_w', 'Robin Walsh'], ['4', 'samfield', 'Sam Field'], ['5', 'noor', 'Noor Haddad'], ['6', 'kaiwrites', 'Kai Morgan'],
];
// Which of X_POSTS quote another post, by its place: the post it quotes, and the handle in the link X sends.
const X_QUOTES = { 2: ['8999', 'jordanmakes'], 4: ['8998', 'lenabuilds'], 6: ['8997', 'samfield'] };
const X_QUOTED = {
  '8999': { author_id: '2', text: 'The best software leaves room for quiet days.', created_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), attachments: { media_keys: ['q1'] } },
  '8998': { author_id: '77', text: 'Our first draft of the shed plans was wrong in six places. The second draft was wrong in two. Shipping the third.', created_at: new Date(Date.now() - 9 * 3_600_000).toISOString() },
};
const X_POSTS = [
  'Spent the morning deleting apps from my phone. Nobody warned me how quiet it would get. Highly recommend.',
  'A good tool disappears. A great tool makes you forget you ever did it the old way.',
  'The best thing on the internet today is a stranger’s very long post about bread hydration.',
  'Small teams do not win because they move fast. They win because everyone can hold the whole thing in their head.',
  'Reminder that your first draft is allowed to be bad. That is its entire job.',
  'I keep coming back to personal websites. Nobody is performing there. They are just home.',
  'Built a tiny weather station with my kid this weekend. It is wrong constantly. We love it.',
  'Most of what feels urgent today will not be remembered on Thursday.',
  'Read a whole book on a plane with the wifi off. Felt like getting away with something.',
];
const did = letter => `did:plc:${letter.repeat(24)}`;
const SKY = [
  ['a', 'mira.example.com', 'Mira Okafor', 'Found an old hand-drawn map of my town at the library. Half of these streets are gone now. Going walking this weekend to find what is left.'],
  ['b', 'theo.example.com', 'Theo Marsh', 'Small joy: a neighbor has started leaving tomatoes on the wall with a sign that says “take some, please, I am begging you.”'],
  ['c', 'june.example.com', 'June Park', 'I think the nicest thing you can say about a website is that it feels like somebody lives there.'],
  ['d', 'iris.example.com', 'Iris Vale', 'New rule: if a thing has an end, I will finish it. If it scrolls forever, I will leave when I feel like leaving.'],
];

const TOOTERS = [
  ['201', 'rowan', 'Rowan Hale', 'Spent the morning repairing a radio older than I am. It works. It only gets one station, and the station is very sure of itself.'],
  ['202', 'sana@other.example', 'Sana Reyes', 'The library has a seed drawer now. You borrow beans, and in the fall you bring back more beans than you took.'],
  ['203', 'pell@other.example', 'Pell Moreau', 'I keep a list of websites that still have a guestbook. It is a short list, and I sign all of them.'],
];

function png(seed, width = 480, height = 270) {
  const hash = [...seed].reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 7);
  const palettes = [[[38, 70, 53], [216, 240, 110]], [[46, 30, 82], [255, 150, 110]], [[16, 42, 86], [120, 200, 255]], [[92, 40, 26], [255, 196, 96]], [[28, 56, 64], [190, 230, 190]], [[70, 24, 54], [255, 120, 150]]];
  const [from, to] = palettes[hash % palettes.length];
  const cx = (hash % 100) / 100 * width, cy = ((hash >> 8) % 100) / 100 * height, radius = height * (.45 + ((hash >> 16) % 40) / 100);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  let offset = 0;
  for (let y = 0; y < height; y++) {
    rows[offset++] = 0;
    for (let x = 0; x < width; x++) {
      const glow = Math.max(0, 1 - Math.hypot(x - cx, y - cy) / radius);
      const ramp = Math.min(1, y / height * .35 + glow * glow * 1.15);
      for (let channel = 0; channel < 3; channel++) rows[offset++] = from[channel] + (to[channel] - from[channel]) * ramp;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4); check.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const image = name => `https://images.example.com/${encodeURIComponent(name).replaceAll('%', '_')}.png`;
// What a feed carries of an article: plain text, one paragraph a line. The first is surely whole, the second is a
// description that stops partway, and the third is longer than the library keeps. All of it is made up.
const WHOLE = {
  'The case for finite feeds': [
    'A feed with an end is a design decision. Here is what it costs and what it gives back.',
    'For most of a decade I measured my reading by how much of it was left. The number never went down. Every app I used was built so that it couldn’t, because an empty list looks, to the people who make these things, like a customer about to leave.',
    'So I tried the opposite for a season. Twenty things a day, chosen once in the morning, and then nothing. No pull to refresh, no “while you were away.” When the twenty were read, the screen said so, and I closed it.',
    'The first week was uncomfortable in the way a quiet room is uncomfortable. I kept reaching for more and finding the bottom of the page. By the third week the reaching had mostly stopped, and I noticed that I could tell you what I had read the day before, which had not been true for years.',
    'It costs something. I miss things. A post that everyone I know was talking about went by on a day when it didn’t make the twenty, and I heard about it at dinner like someone back from a long trip. I have decided that this is fine. Being told about a thing by a friend is an older and better way to find it.',
    'What it gives back is harder to put a number on, which may be the point. Finishing is a feeling, and software had quietly taken it away from reading. A book ends. A newspaper ends. A conversation ends when somebody has to go home. Only the feed was built to outlast you.',
    'If you make one of these, try giving it a last page. Say plainly how the things on it were chosen, so that nobody has to wonder what they are not being shown. Then let people leave. They will come back tomorrow, and they will be glad to.',
  ],
  'The small joy of a personal homepage': [
    'Twenty years of tiny sites, and what they still get right about being a person online.',
    'My first homepage had a hit counter, a page of links to friends’ pages, and a photograph of a cat that was not mine. It was hosted on a university server under a path with a tilde in it, and I thought it was the most important thing I had ever made.',
    'It is still up, more or less. The university moved it twice and broke the counter, and the cat is a grey square now. But the links page works, and about a third of the friends are still at the addresses I wrote down in 2004. That is a better record than any service I have joined since.',
    'What those pages get right is that nobody is in charge of them but the person whose name is at the top. There is no feed to keep up with and no number that goes up. You visit, the way you would visit a house, and you leave when you have seen what there is to see.',
  ],
  'Every lighthouse keeper’s log I could find': [
    'A quiet archive of weather, boredom, and very occasional drama.',
    'Keepers were required to write something every day, and most days there was nothing to write. So the logs are full of wind directions, the state of the lamp, and the price of paraffin, set down in a careful hand by someone with nobody to talk to.',
    'Then, once or twice a year, a line like this one, from a station on a rock eleven miles out: “Boat did not come. Have eaten the last of the onions.” No more is said about it. The next day’s entry is the wind again.',
    'I have read about four hundred of these now, from nineteen stations, and what follows is the longest of them, transcribed in full from the keeper’s own pages.',
  ],
};
const feed = (rows, kind, describe, withImage) => ({
  items: rows.map(([title, summary], index) => ({
    externalId: title, url: `https://example.com/${encodeURIComponent(title)}`, title, kind,
    summary: summary ?? describe(title), publishedAt: hours(2 + index * 9 + title.length % 7),
    ...(withImage(index) ? { imageUrl: image(title) } : {}),
    // Each of the three is a different thing for the pane to say: whole, maybe an excerpt, and cut.
    ...(WHOLE[title] ? { text: WHOLE[title].join('\n'), ...(title.startsWith('Every lighthouse') ? { textTruncated: true } : {}), ...(title.startsWith('The case for') ? { textWhole: true } : {}) } : {}),
  })),
});
const stub = (id, name, description, configSchema, sync) => ({ id, name, description, configSchema, sync });
// Set after setup by --slow-refresh SECONDS: each website then takes that long, and brings one new article each time, so a
// refresh is long enough to overlap and visibly adds something, for working on how the window follows one.
let slowWebsites = 0;
const rss = stub('rss', 'Website', 'Follow publications, independent writers, and websites through their public feeds.', z.object({ url: z.string() }).strict(),
  async (source, context) => {
    const rows = WEBSITES[source.name] ?? [];
    if (!slowWebsites) return feed(rows, 'article', () => '', index => index % 2 === 0);
    await new Promise(resolve => setTimeout(resolve, slowWebsites * 1000));
    context.signal.throwIfAborted();
    const fresh = { externalId: `${source.name} ${Date.now()}`, url: `https://example.com/${Date.now()}`, title: `${source.name}: a new note`, kind: 'article', summary: 'Written for this refresh.', publishedAt: new Date().toISOString() };
    return { items: [fresh, ...feed(rows, 'article', () => '', index => index % 2 === 0).items] };
  });
// Set while setting up, for one refresh in which YouTube's feed is down, so the refresh log has failures to show.
let youtubeDown = false;
const youtube = stub('youtube', 'YouTube', 'Follow channels and playlists. Public channel feeds need no key.', z.object({ channelId: z.string() }).strict(),
  async source => {
    if (youtubeDown) throw new Error('Feed returned HTTP 404.');
    return feed((CHANNELS[source.name] ?? []).map(title => [title, `From ${source.name}.`]), 'video', () => '', () => true);
  });
const harborVoices = 'https://demo.example.com/harbor-voices.xml';
// Each show has an episode in the digest window whatever time the preview starts.
const yesterday = new Date();
yesterday.setDate(yesterday.getDate() - 1);
yesterday.setHours(12, 0, 0, 0);
const podcast = stub('podcast', 'Podcast', 'Follow shows through their publisher feeds.', z.object({ url: z.string() }).strict(),
  async source => ({
    podcastDiscovery: {
      hosts: ['The Quiet Hour', 'Second Draft'].includes(source.name) ? [{ name: 'Mira Lane' }] : [],
      recommendations: source.name === 'The Quiet Hour' ? [{ url: harborVoices, title: 'Harbor Voices' }] : [],
    },
    items: feed((SHOWS[source.name] ?? []).map(title => [title, 'An unhurried conversation about the small things that turn out to matter.']), 'article', () => '', () => false).items.map((item, index) => ({ ...item, publishedAt: index === 1 ? yesterday.toISOString() : item.publishedAt, podcast: { audioUrl: 'https://media.example.com/synthetic.wav', mime: 'audio/wav', duration: 8, transcripts: [{ url: 'https://media.example.com/synthetic.vtt', type: 'text/vtt' }], chaptersUrl: 'https://media.example.com/chapters.json', notes: 'A synthetic conversation about repair, patience, and the tools we keep. No real podcast was downloaded.' } })), imageUrl: image(source.name) }));

const tooter = (id, acct, display_name) => ({ id, acct, display_name, avatar_static: image(`face-${id}`) });
const toot = (id, by, content, extra = {}) => ({ id, uri: `https://mastodon.example.com/users/${by.id}/statuses/${id}`, url: `https://mastodon.example.com/@${by.acct}/${id}`, content, visibility: 'public', account: by,
  created_at: hours(1 + Number(id) % 7), replies_count: Number(id) % 5, reblogs_count: Number(id) % 9, favourites_count: Number(id) % 31, ...extra });
const longLink = (host, path, rest) => `<a href="https://${host}/${path}${rest}" rel="nofollow noopener" target="_blank"><span class="invisible">https://</span><span class="ellipsis">${host}/${path}</span><span class="invisible">${rest}</span></a>`;
const [rowan, sana, pell] = TOOTERS.map(([id, acct, name]) => tooter(id, acct, name));
const stranger = tooter('301', 'bob@far.example', 'Bob Lin');
const elder = tooter('302', 'wen@far.example', 'Wen Abara');
const tootsFor = id => ({
  201: [
    toot('2011', rowan, `<p>${TOOTERS[0][3]}</p><p>Notes are here: ${longLink('radio.example.com', 'repairing-an-old-receiver', '-part-two')} <a href="https://mastodon.example.com/tags/radio" class="mention hashtag" rel="tag">#<span>radio</span></a></p>`, { media_attachments: [{ type: 'image', preview_url: image('radio'), description: 'A radio with its back off, on a workbench', meta: { small: { width: 640, height: 360 } } }] }),
    { ...toot('2012', rowan, ''), created_at: hours(2), reblog: toot('3011', stranger, '<p>This class changed how I read a profiler. If you have never opened one, start with the slow thing you already know about.</p>', { quote: { state: 'accepted', quoted_status: toot('3021', elder, '<p>Next Monday is the first class of the updated course. It is the last run this year, and I hope you can join us.</p><p><a href="https://course.example.com/" rel="nofollow">https://course.example.com/</a></p>') } }) },
  ],
  202: [
    toot('2021', sana, `<p>${TOOTERS[1][3]}</p>`, { card: { url: 'https://library.example.com/seeds', title: 'How the seed library works', description: 'Borrow in the spring, return more in the fall. What we learned in the first year of running one.', provider_name: 'Town Library', image: image('seeds') } }),
    toot('2022', sana, '<p><span class="h-card"><a href="https://mastodon.example.com/@rowan" class="u-url mention">@<span>rowan</span></a></span> One station, and it knows exactly what it wants to say.</p>', { in_reply_to_account_id: '201', mentions: [{ id: '201', acct: 'rowan' }] }),
    toot('2023', sana, '<p>A reply to someone nobody here follows, which a home timeline would leave out.</p>', { in_reply_to_account_id: '999', mentions: [{ id: '999', acct: 'nobody' }] }),
    toot('2024', sana, '<p>Followers only, so this stays on the server.</p>', { visibility: 'private' }),
  ],
  203: [
    toot('2031', pell, `<p>${TOOTERS[2][3]}</p>`, { media_attachments: ['one', 'two', 'three'].map(name => ({ type: 'image', preview_url: image(`guestbook-${name}`), description: null })) }),
    toot('2032', pell, '<p>Tried the recipe again, and it went about how you would expect.</p>', { spoiler_text: 'Food, mildly upsetting', sensitive: true, media_attachments: [{ type: 'image', preview_url: image('soup'), description: 'A bowl of soup' }] }),
    { ...toot('2033', pell, ''), created_at: hours(3), reblog: toot('2011', rowan, '<p>Followed already, so this boost is left out.</p>') },
  ],
})[id] ?? [];

const api = async (value, options) => {
  const url = new URL(value);
  if (url.pathname === '/api/v1/accounts/verify_credentials') return { id: '100', username: 'fninternet', acct: 'fninternet', display_name: 'fn internet', following_count: TOOTERS.length };
  if (url.pathname === '/api/v2/instance') return { configuration: { statuses: { max_characters: 500 } }, api_versions: { mastodon: 7 } };
  if (url.pathname === '/api/v1/accounts/100/following') { options?.onLink?.(null); return [rowan, sana, pell]; }
  if (url.pathname.startsWith('/api/v1/accounts/') && url.pathname.endsWith('/statuses')) return tootsFor(/accounts\/(\d+)\//.exec(url.pathname)?.[1]);
  if (url.pathname === '/api/v1/notifications') {
    // Who mentioned the demo account: a reply, a mention, and a direct message the app leaves out. Each refresh after
    // the first finds nothing new, as a quiet account would.
    if (url.searchParams.get('min_id')) return [];
    return [
      { id: '5003', type: 'mention', created_at: hours(1), status: toot('4003', stranger, '<p><span class="h-card"><a href="https://mastodon.example.com/@fninternet" class="u-url mention">@<span>fninternet</span></a></span> Thanks for the link to the seed library. Ours opens next month.</p>', { in_reply_to_account_id: '100' }) },
      { id: '5002', type: 'mention', created_at: hours(3), status: toot('4002', elder, '<p>Asking <span class="h-card"><a href="https://mastodon.example.com/@fninternet" class="u-url mention">@<span>fninternet</span></a></span> and the radio people: what was the first thing you ever repaired?</p>') },
      { id: '5001', type: 'mention', created_at: hours(4), status: toot('4001', sana, '<p>A direct message the app never keeps.</p>', { visibility: 'direct' }) },
    ];
  }
  if (/^\/api\/v1\/statuses\/\d+\/context$/.test(url.pathname)) {
    // One synthetic conversation around whichever post was opened. The followers-only reply is left out by the app.
    const id = /statuses\/(\d+)\//.exec(url.pathname)[1];
    return {
      ancestors: [toot('3901', elder, '<p>What is the best thing you fixed yourself this year?</p>', { in_reply_to_id: null })],
      descendants: [
        toot('3902', stranger, '<p>A lamp from the curb. New cord, new switch, and it works better than the one I bought.</p>', { in_reply_to_id: id, replies_count: 1 }),
        toot('3903', rowan, '<p>Same here. The curb is the best hardware store in town.</p>', { in_reply_to_id: '3902' }),
        toot('3904', sana, '<p>Followers only, so the app leaves this one out.</p>', { in_reply_to_id: id, visibility: 'private' }),
      ],
    };
  }
  if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'fninternet', name: 'fn internet', public_metrics: { following_count: 6 } } };
  if (url.pathname.endsWith('/following')) return { data: X_PEOPLE.map(([id, username, name]) => ({ id, username, name, profile_image_url: image(`x-${id}`) })) };
  // The posts the timeline's posts quote, and who wrote the one by someone the demo account doesn't follow. 8997 was deleted.
  if (url.pathname === '/2/tweets') {
    const ids = (url.searchParams.get('ids') ?? '').split(',');
    const data = ids.flatMap(id => X_QUOTED[id] ? [{ id, ...X_QUOTED[id] }] : []);
    const errors = ids.filter(id => !X_QUOTED[id]).map(id => ({ value: id, resource_id: id, resource_type: 'tweet', parameter: 'ids', title: 'Not Found Error', type: 'https://api.twitter.com/2/problems/resource-not-found' }));
    return { data, includes: { media: [{ media_key: 'q1', type: 'photo', url: image('walk'), alt_text: 'A footpath through a quiet field', width: 640, height: 400 }] }, ...(errors.length ? { errors } : {}) };
  }
  if (url.pathname === '/2/users') return { data: [{ id: '77', username: 'lenabuilds', name: 'Lena Ortiz', profile_image_url: image('x-77') }] };
  if (/^\/2\/tweets\/\d+$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const author = X_PEOPLE[0];
    const quoted = X_PEOPLE[1];
    return {
      data: {
        id,
        author_id: author[0],
        conversation_id: id,
        text: `${X_POSTS[0]} https://t.co/demoq`,
        created_at: hours(2),
        referenced_tweets: [{ type: 'quoted', id: '8999' }],
        entities: { urls: [{ start: X_POSTS[0].length + 1, end: X_POSTS[0].length + 21, url: 'https://t.co/demoq', expanded_url: `https://x.com/${quoted[1]}/status/8999` }] },
      },
      includes: {
        users: [
          { id: author[0], username: author[1], name: author[2], profile_image_url: image(`x-${author[0]}`) },
          { id: quoted[0], username: quoted[1], name: quoted[2], profile_image_url: image(`x-${quoted[0]}`) },
        ],
        tweets: [
          { id: '8999', author_id: quoted[0], text: 'The best software leaves room for quiet days.', created_at: hours(5) },
        ],
      },
    };
  }
  if (url.pathname === '/2/tweets/search/recent') {
    const cid = /conversation_id:(\d+)/.exec(url.searchParams.get('query') ?? '')?.[1] ?? '9000';
    const replier = X_PEOPLE[2];
    return {
      data: [
        { id: '9501', author_id: replier[0], conversation_id: cid, text: 'Agreed. A calm home screen changes how the morning starts.', created_at: hours(1), referenced_tweets: [{ type: 'replied_to', id: cid }] },
      ],
      includes: {
        users: [{ id: replier[0], username: replier[1], name: replier[2], profile_image_url: image(`x-${replier[0]}`) }],
      },
    };
  }
  if (url.pathname.endsWith('/reverse_chronological')) {
    return {
      data: X_POSTS.map((text, index) => ({ id: String(9000 + index), author_id: X_PEOPLE[index % X_PEOPLE.length][0], text: index === 1 ? `${text} https://t.co/demo1` : X_QUOTES[index] ? `${text} https://t.co/dq${index}` : text, created_at: hours(1 + index * 3),
        public_metrics: { reply_count: index * 3, retweet_count: index * 7, like_count: index * 41, quote_count: index },
        ...(index === 1 ? { entities: { urls: [{ start: text.length + 1, end: text.length + 21, url: 'https://t.co/demo1', expanded_url: 'https://writing.example.com/on-tools', display_url: 'writing.example.com/on-tools', title: 'On tools that disappear', description: 'The best ones make you forget you ever did it the old way.', images: [{ url: image('tools') }] }] } } : {}),
        ...(X_QUOTES[index] ? { referenced_tweets: [{ type: 'quoted', id: X_QUOTES[index][0] }], entities: { urls: [{ start: text.length + 1, end: text.length + 20, url: `https://t.co/dq${index}`, expanded_url: `https://twitter.com/${X_QUOTES[index][1]}/status/${X_QUOTES[index][0]}`, display_url: `twitter.com/${X_QUOTES[index][1]}/status/${X_QUOTES[index][0]}` }] } } : {}),
        ...(index === 0 ? { attachments: { media_keys: ['m1'] } } : {}) })),
      includes: { media: [{ media_key: 'm1', type: 'photo', url: image('phone'), alt_text: 'A phone with an almost empty home screen', width: 640, height: 480 }] },
    };
  }
  // Starter packs, stand-ins for Bluesky's public server.
  const PACK = `at://${did('p')}/app.bsky.graph.starterpack/stars`;
  const STAR_PEOPLE = [['q', 'telescope.example.com', 'Rowan Telescope'], ['r', 'comet.example.com', 'Comet Hart'], ['s', 'nebula.example.com', 'Nell Nebula'], ...SKY.slice(0, 1)];
  if (url.pathname.endsWith('getProfile')) {
    const actor = url.searchParams.get('actor');
    const person = [...STAR_PEOPLE, ...SKY].find(([letter, handle]) => handle === actor || did(letter) === actor);
    return person ? { did: did(person[0]), handle: person[1], displayName: person[2] } : { did: did('z'), handle: 'fninternet.example.com', displayName: 'fn internet' };
  }
  if (url.pathname.endsWith('searchStarterPacks')) return { starterPacks: [{ uri: PACK, record: { name: 'Night sky people', description: 'Astronomers and stargazers worth following.' }, creator: { did: did('p'), handle: 'stars.example.com' }, listItemCount: STAR_PEOPLE.length }] };
  if (url.pathname.endsWith('getStarterPack')) return { starterPack: { uri: PACK, record: { name: 'Night sky people', description: 'Astronomers and stargazers worth following.' }, creator: { did: did('p'), handle: 'stars.example.com' }, listItemCount: STAR_PEOPLE.length, list: { uri: `at://${did('p')}/app.bsky.graph.list/stars` } } };
  if (url.pathname.endsWith('getList')) return { items: STAR_PEOPLE.map(([letter, handle, displayName]) => ({ subject: { did: did(letter), handle, displayName } })) };
  if (url.pathname.endsWith('getFollows')) return { subject: { did: did('z'), handle: 'fninternet.example.com' }, follows: SKY.map(([letter, handle, displayName]) => ({ did: did(letter), handle, displayName, avatar: image(`sky-${letter}`) })) };
  if (url.pathname.endsWith('getAuthorFeed')) {
    const actor = url.searchParams.get('actor');
    const person = SKY.find(([letter]) => did(letter) === actor);
    if (!person) return { feed: [] };
    const [letter, handle, displayName, text] = person;
    const author = { did: actor, handle, displayName, avatar: image(`sky-${letter}`) };
    const counts = { replyCount: letter.charCodeAt(0) % 4, repostCount: letter.charCodeAt(0) % 7, likeCount: letter.charCodeAt(0) % 40, quoteCount: letter.charCodeAt(0) % 2 };
    const post = { uri: `at://${actor}/app.bsky.feed.post/${letter}1`, author, record: { text, createdAt: hours(3 + letter.charCodeAt(0) % 5) }, ...counts };
    const feed = [{ post: letter === 'a' ? { ...post, embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb: image(`sky-${letter}`), alt: 'A hand-drawn map', aspectRatio: { width: 4, height: 3 } }] } } : post }];
    if (letter === 'b') {
      const link = 'tomatoes.example.com';
      const body = `Wrote up the tomato wall: ${link}`;
      feed.push({ post: { ...post, uri: `at://${actor}/app.bsky.feed.post/${letter}2`, record: { text: body, createdAt: hours(6), facets: [{ index: { byteStart: Buffer.byteLength(body) - link.length, byteEnd: Buffer.byteLength(body) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: `https://${link}/` }] }] }, embed: { $type: 'app.bsky.embed.external#view', external: { uri: `https://${link}/`, title: 'The tomato wall', description: 'What happens when one neighbor grows far too many.', thumb: image('tomato') } } } });
    }
    if (letter === 'c') {
      const far = 'did:plc:' + 'z'.repeat(24);
      feed.push({ post: { uri: `at://${far}/app.bsky.feed.post/far1`, author: { did: far, handle: 'kai.example.org', displayName: 'Kai Sato', avatar: image('kai') }, record: { text: 'Small websites are a kind of hospitality.', createdAt: hours(9) }, replyCount: 2, repostCount: 11, likeCount: 58, quoteCount: 1 }, reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: author, indexedAt: hours(2) } });
    }
    return { feed };
  }
  if (url.pathname.endsWith('getPostThread')) {
    // One synthetic conversation around whichever post was opened: a stranger started it, Theo's post in the library
    // answered, and it has replies, one hidden behind a warning, one Bluesky won't show, and one that goes deeper.
    const asked = url.searchParams.get('uri');
    const [, owner] = /^at:\/\/(did:[^/]+)\//.exec(asked) ?? [];
    const person = SKY.find(([letter]) => did(letter) === owner) ?? SKY[0];
    const by = (letter, handle, displayName) => ({ did: did(letter), handle, displayName, avatar: image(`sky-${letter}`) });
    const say = (author, key, text, extra = {}) => ({ uri: `at://${author.did}/app.bsky.feed.post/${key}`, author, record: { text, createdAt: hours(extra.age ?? 2), ...(extra.reply ? { reply: {} } : {}) },
      replyCount: extra.replies ?? 0, repostCount: 1, likeCount: 4, quoteCount: 0, ...(extra.labels ? { labels: extra.labels } : {}) });
    const wrap = (value, more = {}) => ({ $type: 'app.bsky.feed.defs#threadViewPost', post: value, ...more });
    const kai = by('k', 'kai.example.org', 'Kai Sato');
    const theo = by('b', 'theo.example.com', 'Theo Marsh');
    const ada = by('d', 'ada.example.net', 'Ada Brook');
    const root = wrap(say(kai, 'start', 'What is one small thing in your town that makes you glad you live there?', { age: 30, reply: true, replies: 5 }));
    const parent = wrap({ ...say(theo, 'b1', SKY[1][3], { age: 5, reply: true, replies: 2 }) }, { parent: root });
    const deeper = wrap(say(kai, 'deep', 'This is the best answer so far. I want the sign.', { age: 1, replies: 4 }));
    const replies = [
      wrap(say(ada, 'r1', 'Ours has a bench outside the bakery that everyone just shares. Strangers talk there.', { age: 2, replies: 1 }), { replies: [deeper] }),
      wrap({ ...say(ada, 'r2', 'A photo from the walk.', { age: 1, labels: [{ val: 'graphic-media' }] }), embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb: image('walk'), alt: 'A street at dusk' }] } }),
      { $type: 'app.bsky.feed.defs#notFoundPost', uri: `at://${did('n')}/app.bsky.feed.post/gone`, notFound: true },
    ];
    const self = by(person[0], person[1], person[2]);
    return { thread: wrap({ ...say(self, asked.split('/').pop(), person[3], { age: 3, reply: true, replies: 3 }), uri: asked }, { parent, replies }) };
  }
  if (url.hostname === 'itunes.apple.com') {
    // Apple answers 400 for a country it doesn't cover. Set DEMO_UNCOVERED_COUNTRY to see that.
    if (uncoveredCountry && (url.searchParams.get('country') === uncoveredCountry || url.pathname.startsWith(`/${uncoveredCountry.toLowerCase()}/`))) throw new ProviderRefusedError('Provider returned HTTP 400.', 400);
    if (url.searchParams.get('term') === 'nothing here') return { resultCount: 0, results: [] };
    if (url.searchParams.get('term') === 'not answering') throw new Error('The demo is not answering.');
    if (url.pathname.includes('/rss/toppodcasts/')) {
      if (url.pathname.includes('genre=1488')) throw new Error('The demo is not answering.');
      return { feed: { entry: [7002, 7000, 7003, 7001, 7100].map(id => ({ id: { attributes: { 'im:id': String(id) } } })) } };
    }
    const rows = [['Slow Rivers', 'Mara Quill', 'Science', 212], ['The Long Field', 'Ansel Reyes', 'History', 48], ['Small Machines', 'Ida Brandt', 'Technology', 1012], ['Quiet Hours', 'Theo Marsh', 'Society & Culture', 7]];
    return { resultCount: rows.length + 1, results: [...rows.map(([collectionName, artistName, primaryGenreName, trackCount], index) => ({ kind: 'podcast', collectionId: 7000 + index, collectionName, artistName, primaryGenreName, trackCount, feedUrl: `https://shows.demo.fninternet.app/${7000 + index}.xml` })),
      { kind: 'podcast', collectionId: 7100, collectionName: 'Only On One App', artistName: 'Rae Holt', primaryGenreName: 'Comedy', trackCount: 30 }] };
  }
  if (url.hostname === 'www.googleapis.com' && ['/youtube/v3/search', '/youtube/v3/channels'].includes(url.pathname)) {
    const found = [['Small Repairs', 'Fixing what we own, slowly.'], ['The Patient Workshop', 'Tools, wood, and time.'], ['Field Notes on Video', 'Walks with a camera.']]
      .map(([title, description], index) => ({ id: `UCdemo${String(index).padStart(18, '0')}`, title, description }));
    if (url.pathname === '/youtube/v3/channels') return { items: found.filter(channel => channel.id === url.searchParams.get('id')).map(({ id, title }) => ({ id, snippet: { title } })) };
    if (url.searchParams.get('q') === 'nothing here') return { items: [] };
    return { items: found.map(({ id, title, description }) => ({ id: { kind: 'youtube#channel', channelId: id }, snippet: { channelId: id, title, description, channelTitle: title } })) };
  }
  throw new Error(`The demo has no provider for ${url.pathname}`);
};

// --keep-in leaves the synthetic library behind, for opening it in the packaged app.
const dir = values['keep-in'] ?? mkdtempSync(join(tmpdir(), 'fn-internet-demo-'));
// --keys shows what the app says about saved keys, using the real core on this synthetic library: none (with --empty),
// no-store (with --empty), encrypted, waiting, locked, missing, moving, going-back, or unreadable. It stands in for the store, and it's held in memory.
const standIn = {
  backend: 'keychain', entries: new Map(), answer: 'yes',
  async get(name) {
    if (standIn.answer === 'locked') throw new KeyStoreUnavailable();
    if (standIn.answer === 'no-store') throw new KeyStoreUnavailable('no-store');
    if (standIn.answer === 'waiting') return new Promise(() => {});
    return standIn.answer === 'missing' ? null : standIn.entries.get(name) ?? null;
  },
  async set(name, value) { standIn.entries.set(name, value); },
  async remove(name) { return standIn.entries.delete(name); },
};
const open = keyStore => new InternetService(dir, [rss, podcast, youtube, createXConnector(api), createBlueskyConnector(api), createMastodonConnector(api)], {
  apiFetcher: api,
  keyStore,
  builtInApps: { x: { clientId: 'demo-built-in-client', owners: ['123'] } },
  tokenFetcher: async provider => ({ token_type: 'bearer', access_token: `demo-${provider}-access`, refresh_token: `demo-${provider}-refresh`, expires_in: 360000, scope: 'tweet.read users.read follows.read offline.access' }),
}, async url => ({ body: png(url), contentType: 'image/png' }));

// A synthetic library must never reach this computer's real credential store, with or without --empty.
let service = open(values.keys ? standIn : osKeyStore(() => { throw new Error('The demo has no credential store.'); }));

if (values.keys === 'no-store') {
  if (!values.empty) throw new Error('--keys no-store needs --empty, because a library that collected something has already saved a key.');
  standIn.answer = 'no-store';
  await service.prepareCredentials(undefined, { thisComputer: true }).catch(() => {});
} else if (values.keys && values.keys !== 'none') await service.prepareCredentials();
if (!values.keys && service.credentialMode() === 'new') await service.credentialUsePrivateFiles();

if (!values.empty) {
  for (const name of Object.keys(WEBSITES)) service.sourceAdd({ connectorId: 'rss', name, config: { url: `https://example.com/${encodeURIComponent(name)}/feed` }, weight: 3 });
  Object.keys(CHANNELS).forEach((name, index) => service.sourceAdd({ connectorId: 'youtube', name, config: { channelId: `UC${String(index).padStart(22, '0')}` }, weight: 2 }));
  for (const name of Object.keys(SHOWS)) service.sourceAdd({ connectorId: 'podcast', name, config: { url: `https://example.com/${encodeURIComponent(name)}/show` }, weight: 2 });
  const callback = 'http://127.0.0.1:4399/api/v1/accounts/x/callback';
  service.accountConfigure('x', { clientId: 'demo-client-id', clientSecret: 'demo-client-secret' });
  const auth = service.accountAuthorize('x', callback);
  await service.accountCallback('x', { state: auth.state, code: 'demo' }, callback);
  await service.accountImport('x');
  service.xFeedConfigure({ ...service.xFeed().settings, enabled: true, dailyBudgetCents: 100, activateFollows: true, interests: ['tools', 'websites'] });
  await service.blueskyConnect('fninternet.example.com');
  await service.blueskyReconcile({ force: true });
  service.credentialSet('mastodon.accessToken', 'demo-mastodon-token');
  // So Connections offers YouTube's channel search, which the stand-in above answers.
  service.credentialSet('youtube.apiKey', 'demo-youtube-key');
  // So a provider's sheet shows Test key, which the stand-in below answers.
  service.credentialSet('firecrawl.apiKey', 'demo-firecrawl-key');
  service.credentialSet('elevenlabs.apiKey', 'demo-elevenlabs-key');
  await service.sendingConnectMastodon({ instance: 'mastodon.example.com' });
  await service.mastodonReconcile({ force: true });
  // A website on hours of its own and a rule that keeps less, so the Automations page lists those schedules too. Podcast
  // downloads are left off, because the demo has no stand-in for fetching audio.
  service.sourceScheduleSet(service.sourceList({ limit: 100 }).items.find(source => source.connectorId === 'rss').id, [9]);
  await service.retentionSet({ scope: 'section', section: 'rss', keep: 3650 });
  // Enough weight that every kind of place appears in the finite daily selection.
  for (const source of service.sourceList({ limit: 100 }).items) {
    const weights = { rss: 2, youtube: 1.6, podcast: 1.6, x: 2.4, bluesky: 2.4, mastodon: 2.4 };
    service.sourceUpdate(source.id, { weight: weights[source.connectorId] });
  }
  // As the schedule would, so the log and the Runs panel have something it started.
  await service.sync(undefined, 'schedule');
  // Home on a schedule: a newspaper in the morning, cards at lunch, the evening news, and a long list before bed.
  service.homeUse({ starter: 'newspaper' });
  service.homeDesignRename({ design: 'home', name: 'Morning paper' });
  const lunch = service.homeDesignAdd({ name: 'Lunch', starter: 'cards' });
  const evening = service.homeDesignAdd({ name: 'Evening news', starter: 'front' });
  const night = service.homeDesignAdd({ name: 'Before bed', starter: 'reading-list' });
  service.homeScheduleSet({ times: [{ at: '07:00', design: 'home' }, { at: '12:00', design: lunch.id }, { at: '18:00', design: evening.id }, { at: '21:00', design: night.id }] });
  // YouTube goes down for one refresh and comes back for the next, so the log has both, and no channel is left failing.
  youtubeDown = true;
  await service.syncSection('youtube', 'schedule');
  youtubeDown = false;
  await service.syncSection('youtube');
  youtubeDown = Boolean(values['youtube-down']);
  slowWebsites = Number(values['slow-refresh'] ?? 0);
}

if (values.keys && !['none', 'no-store', 'encrypted'].includes(values.keys)) {
  const folder = join(dir, 'credentials');
  const file = join(folder, 'storage.json');
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const record = value => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  if (values.keys === 'moving') record({ ...settings, mode: 'migrating' });
  if (values.keys === 'unreadable') record({ ...settings, v: 2 });
  if (values.keys === 'going-back') {
    record({ ...settings, mode: 'private-file' });
    writeFileSync(join(folder, 'going-back.enc'), '{}', { mode: 0o600 });
  }
  standIn.answer = values.keys;
  // A new process, which is the one that finds the key isn't there.
  service.close();
  service = open(standIn);
  await service.credentialsReady(100);
}

const port = Number(values.port);
const tool = (id, name, loginCommand, installUrl, state) => ({ id, name, installed: false, path: null, pathSource: null, version: null, signedIn: null, method: null, plan: null, problem: null, loginCommand, installUrl, ...state });
const agentReport = () => ({ available: true, checkedAt: new Date().toISOString(), items: [
  tool('claude', 'Claude Code', 'claude auth login', 'https://code.claude.com/docs/en/setup', { installed: true, path: '/Users/demo/.local/share/claude/versions/2.1.305', pathSource: 'found', version: '2.1.305', signedIn: true, method: 'subscription', plan: 'max' }),
  tool('codex', 'Codex', 'codex login', 'https://developers.openai.com/codex/cli', values.empty ? { problem: 'not_found' } : { installed: true, path: '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js', pathSource: 'found', version: '0.162.1', signedIn: false }),
  tool('grok', 'Grok Build', 'grok login', 'https://docs.x.ai/build/overview', values.empty ? { problem: 'not_found' } : { installed: true, path: '/Users/demo/.grok/downloads/grok-1.0.93-macos-aarch64', pathSource: 'found', version: '1.0.93', signedIn: true, method: 'subscription' }),
] });
// Synthetic releases, so the CLI's sheet shows what a check finds without asking npm. Each one is so many days old.
const DEMO_RELEASES = {
  '@anthropic-ai/claude-code': [['2.1.305', 40], ['2.1.322', 16], ['2.1.332', 2]],
  '@openai/codex': [['0.162.1', 47], ['0.167.2', 15], ['0.172.0', 3]],
  '@xai-official/grok': [['1.0.83', 15], ['1.0.92', 6], ['1.0.94', 1]],
};
const agentCliReleases = new AgentCliReleases({
  fetchPackage: async name => ({ unchanged: false, etag: null, releases: DEMO_RELEASES[name].map(([version, days]) => ({ version, publishedAt: new Date(Date.now() - days * 86_400_000).toISOString() })) }),
});
await agentCliReleases.check(['claude', 'codex', 'grok']);
// Stands in for a CLI, so the Ask field can be looked at with no login and no model.
const demoRuntime = {
  id: 'demo', name: 'Claude',
  models: async () => [
    { id: 'default', name: 'Default (recommended)', description: 'A synthetic default.', isDefault: true },
    { id: 'demo-large', name: 'Synthetic Large', description: 'A synthetic model.', isDefault: false },
    { id: 'demo-small', name: 'Synthetic Small', description: 'A synthetic model.', isDefault: false },
  ],
  status: async () => ({ id: 'demo', name: 'Claude', provider: 'Anthropic', dataUrl: 'https://code.claude.com/docs/en/data-usage', ready: true, version: '2.1.305', method: 'subscription', plan: 'max', versionChecked: false, problem: null }),
  // Stands in for the CLI's own search session. Nothing is searched, and a feed it returns reads from the stand-in fetcher.
  search: async request => ({ cost: 'No charge per search. It uses some of your Claude plan.', results: [
    { title: `${request.query} weekly`, url: 'https://feeds.example.org/lamps.xml', snippet: 'A synthetic feed for the preview.' },
    { title: 'Small Machines', url: 'https://example.org/small-machines/feed/', snippet: 'Another synthetic feed.' },
    { title: 'A page about lamps', url: 'https://example.org/lamps', snippet: 'A synthetic page that is not a feed.' },
  ] }),
  async *turn(input, signal) {
    const id = /with ID "([^"]+)"/.exec(input.prompt)?.[1];
    const asked = input.prompt.split('Their question:\n').at(-1).toLowerCase();
    // Type "slowly" to watch each step of an answer: it waits, thinks, is turned away once and tries again, then writes.
    const slowly = asked.includes('slowly');
    const pause = ms => new Promise(resolve => setTimeout(resolve, slowly && !signal.aborted ? ms : 0));
    if (slowly) {
      await pause(1_500);
      yield { type: 'thinking' };
      await pause(3_500);
      yield { type: 'retrying', attempt: 1, of: 10 };
      await pause(2_000);
    }
    if (input.tools.length === 3 && input.tools.some(tool => tool.name === 'podcast_transcript')) {
      const list = await input.callTool('items_list', {});
      for (const episode of list.data.items) {
        const transcript = await input.callTool('podcast_transcript', { id: episode.id });
        const passage = transcript.data.passages[0];
        const summary = passage?.text ?? `From the episode description: ${episode.summary}`;
        yield { type: 'text', text: `${episode.sourceName} — ${episode.title}\n${summary} item:${episode.id}${passage?.start == null ? '' : `@${passage.start}`}\n\n` };
      }
      return;
    }
    const passageQuery = /^find the podcast passage about (.+?)[.?!]*$/.exec(asked)?.[1];
    if (passageQuery) {
      const result = await input.callTool('library_research', { kinds: ['transcripts'], query: passageQuery });
      const passage = result.data?.passages?.[0];
      yield { type: 'text', text: passage ? `${passage.text} item:${passage.itemId}${passage.matchStart == null ? '' : `@${passage.matchStart}`}.` : 'No matching transcript.' };
      return;
    }
    // A chat that has read library text can't propose these, so they come first. Type "collect" or "refresh" in a new chat.
    if (asked.includes('collect')) await input.callTool('x_feed_refresh', {});
    if (asked.includes('refresh')) await input.callTool('sync', {});
    if (asked.includes('dark')) await input.callTool('app_settings', { theme: 'dark' });
    // "Search for lamp feeds" runs the CLI's own search, which here is the synthetic one below.
    const words = /\bsearch (?:the web )?for (.+?)[.?!]*$/.exec(asked)?.[1];
    if (words) await input.callTool('web_search', { query: words });
    // Type "page" in a preview to see Home change at once. It doesn't touch any item, so it stays a clean chat.
    if (asked.includes('page')) {
      const shapes = await input.callTool('home_shapes', {});
      const change = await input.callTool('home_patch', { basedOn: shapes.data.version, addCss: 'h1,h2,h3{color:var(--accent)}' });
      for (const word of 'A synthetic change, in red. '.split(/(?<= )/)) yield { type: 'text', text: word };
      if (change.status === 'ok') return;
    }
    // Type "similar" to see what the agent names, with an add button each. One show has its exact name in the stand-in
    // directory, one doesn't, so it offers a choice, one is a YouTube channel, one a website, and one a Bluesky person.
    if (asked.includes('similar')) {
      for (const word of 'If you like that, try Small Machines, Slow River, the Small Repairs channel, the Lamp Notes blog, and Ada on Bluesky. '.split(/(?<= )/)) yield { type: 'text', text: word };
      await input.callTool('suggest_sources', { shows: [{ name: 'Small Machines', kind: 'podcast' }, { name: 'Slow River', kind: 'podcast' }, { name: 'Small Repairs', kind: 'youtube' }, { name: 'Lamp Notes', kind: 'website', address: 'lampnotes.example.org' }, { name: 'Ada Example', kind: 'bluesky', address: 'fninternet.example.com' }] });
      return;
    }
    // "How often do my podcasts update?" shows when podcasts refresh, beside scheduled work and the default hours.
    if (/\bhow often\b/.test(asked)) {
      await input.callTool('schedule_read', {});
      for (const word of 'Podcasts follow the default hours, 7:00, 12:00, and 19:00, while scheduled work is on. You can change either right here. '.split(/(?<= )/)) yield { type: 'text', text: word };
      await input.callTool('suggest_settings', { groups: [{ section: 'podcast', show: 'refresh' }], settings: ['scheduled-work'] });
      return;
    }
    // "Can this show download by itself?" shows the first show's own podcast settings and when it refreshes.
    if (/\bdownload\b.*\bby itself\b/.test(asked)) {
      const show = (await input.callTool('sources_list', { connectorId: 'podcast', limit: 1 })).data?.items?.[0];
      for (const word of `Yes. ${show?.name ?? 'A show'} can download new episodes when a refresh finds them, and add them to Up Next. It's off for now. `.split(/(?<= )/)) yield { type: 'text', text: word };
      if (show) await input.callTool('suggest_settings', { sources: [{ id: show.id, show: 'podcast' }, { id: show.id, show: 'refresh' }] });
      return;
    }
    // Type a question about a setting, such as "can I make the text serif?", or "how do I read on my phone?", to see the
    // agent find settings and user guide sections and show them beneath its answer. It never changes one.
    if (/\b(can i|could i|setting|settings|how do i|stop asking)\b/.test(asked)) {
      const settings = (await input.callTool('settings_search', { query: asked })).data?.settings ?? [];
      const sections = /\bhow do i\b/.test(asked) ? (await input.callTool('guide_search', { query: asked })).data?.sections ?? [] : [];
      const first = settings[0];
      const answer = first
        ? `Yes. ${first.name} is in ${first.where}: ${first.does.replace(/\.?$/, '.')} You can change it right here, or open it in Settings.`
        : sections[0] ? `The user guide covers this under ${sections[0].heading}.` : 'The app has no setting for that.';
      for (const word of answer.split(/(?<= )/)) { yield { type: 'text', text: word }; await new Promise(resolve => setTimeout(resolve, 20)); }
      if (settings.length || sections.length) {
        await input.callTool('suggest_settings', { ...(settings.length ? { settings: settings.slice(0, 2).map(setting => setting.id) } : {}), ...(sections.length ? { guides: sections.slice(0, 1).map(section => section.id) } : {}) });
      }
      return;
    }
    // "Search card" asks for a search in words the agent chose, so it's a card, which offers to stop asking. "Search card after
    // reading" reads the library first, so the card says it was suggested after reading, and the offer names that risk.
    if (asked.includes('search card')) {
      if (asked.includes('after reading')) await input.callTool('items_list', { limit: 3 });
      await input.callTool('web_search', { query: 'standing desk reviews' });
      for (const word of 'The search is waiting on the card above. '.split(/(?<= )/)) yield { type: 'text', text: word };
      return;
    }
    // "Open wikipedia" asks to open a page, which is a card while browser open confirmations are on.
    if (asked.includes('open wikipedia')) {
      await input.callTool('browser_open', { address: 'https://en.wikipedia.org/wiki/Standing_desk' });
      for (const word of 'It opens once you say yes on the card. '.split(/(?<= )/)) yield { type: 'text', text: word };
      return;
    }
    // Type "briefing" for a long answer, with headings, labelled lines, several sources each, and a nested list. It arrives
    // in uneven bursts, as a real agent's does.
    if (asked.includes('briefing')) {
      const { items } = (await input.callTool('items_list', { limit: 12 })).data;
      const cite = (...at) => at.map(index => `item:${items[index % items.length].id}`).join(', ');
      const answer = [
        'Three things stood out this week: repair is getting easier to find, small tools keep beating big ones, and two of your sources disagree about lamps.',
        '## The stories',
        '### 1. Repair shops are opening faster than they close',
        '- **What happened:** A count of independent shops rose for the third year running, with most of the growth in towns of under fifty thousand people. The authors say parts are easier to get than they were.',
        '- **Why it matters:** It is the first sign that the new rules on spare parts reach people who never read them.',
        `- **Sources:** ${cite(0, 1, 2, 3)}`,
        '### 2. A tool that does one thing outsold one that does twenty',
        '- **What happened:** The simpler of two hand planes sold out twice. Its maker had cut every setting that owners said they never touched.',
        '- **Why it matters:** People paid more for less to think about.',
        `- **Source:** ${cite(4)}`,
        '### 3. Nobody agrees about lamps',
        `One of your sources says warm light helps people read for longer. (${cite(5)}) Another ran the same test and found no difference. (${cite(6)})`,
        '## Worth your time',
        `1. **For a quiet hour:** a long walk through a small workshop. ${cite(7)}\n   - It starts slowly.\n   - The last third is the best part.`,
        `2. **For the drive:** a conversation about tools worth keeping. ${cite(8)}`,
        `If you only open one, start with ${cite(0)}.`,
      ].join('\n\n').replaceAll('\n\n- ', '\n- ').replaceAll('\n\n2. ', '\n2. ');
      const wordsLeft = answer.split(/(?<=\s)/);
      for (let burst = 0; wordsLeft.length; burst += 1) {
        if (signal.aborted) return;
        await new Promise(resolve => setTimeout(resolve, burst % 5 === 4 ? 620 : 160));
        yield { type: 'text', text: wordsLeft.splice(0, 4 + (burst * 7) % 13).join('') };
      }
      yield { type: 'usage', inputTokens: 18_400, outputTokens: answer.split(' ').length * 2 };
      return;
    }
    // Type "quiet" and someone's whole name to see a change made at once, with Undo. Without a name it's a card that lists who.
    if (asked.includes('quiet')) {
      const everyone = await input.callTool('people_list', { limit: 20 });
      const people = everyone.data?.people ?? [];
      const named = people.filter(person => asked.includes(person.name.toLowerCase()) || (person.handle && asked.includes(`@${person.handle.toLowerCase()}`)));
      const change = await input.callTool('people_set', { ids: (named.length ? named : people.slice(0, 2)).map(person => person.id), quiet: true });
      for (const word of (change.status === 'ok' ? 'Done. They are quieted, and Undo is below. ' : 'Here is a card with who I picked. ').split(/(?<= )/)) yield { type: 'text', text: word };
      return;
    }
    const post = /^post: (.+)$/m.exec(input.prompt.split('Their question:\n').at(-1))?.[1];
    if (post) await input.callTool('channel_post', { channel: 'bluesky', text: post });
    const read = id ? await input.callTool('item_read', { id }) : await input.callTool('items_list', { limit: 3 });
    // Type "save", "pause", or "add" in the preview to see each kind of card.
    const question = input.prompt.split('Their question:\n').at(-1).toLowerCase();
    if (question.includes('save') && id) await input.callTool('items_update', { id, saved: true });
    if (question.includes('pause')) await input.callTool('sources_update', { id: (id ? read.data : read.data.items[0]).sourceId, enabled: false });
    if (question.includes('add')) await input.callTool('catalog_add', { catalogId: 'bbc-news' });
    if (question.includes('note')) await input.callTool('note_save', { title: 'A synthetic digest', body: 'Written by the demo server, so no model was involved.' });
    const cited = id ? [id] : read.data.items.map(item => item.id);
    const attached = input.images?.length
      ? ` Attached image (${input.images[0].slot}, ${input.images[0].contentType}, ${Math.round(Buffer.from(input.images[0].data, 'base64').length / 1024)} KB) was received inline.`
      : '';
    const answer = `This is a synthetic answer from the demo server, so no model was involved.${attached} It would read what the tools return and cite it, like this: ${cited.map(entry => `item:${entry}`).join(' and ')}.`;
    if (slowly) {
      yield { type: 'thinking' };
      await pause(2_500);
    }
    for (const word of answer.split(/(?<= )/)) {
      if (signal.aborted) return;
      await new Promise(resolve => setTimeout(resolve, slowly ? 90 : 25));
      yield { type: 'text', text: word };
    }
    // Counted the way a runtime counts, so the line under the answer has tokens to show.
    yield { type: 'usage', inputTokens: 5_120, outputTokens: answer.split(' ').length * 2 };
    // Every answer ends with replies to click, as a real agent's would after a question.
    await input.callTool('suggest_replies', { replies: ['Tell me more', 'Save the first one', 'That\'s all for now'] });
  },
};
const demoCodex = { ...demoRuntime, id: 'demo-codex', name: 'Codex', status: async () => ({ ...await demoRuntime.status(), id: 'demo-codex', name: 'Codex', provider: 'OpenAI', dataUrl: 'https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance', version: '0.162.1', plan: null }) };
// Nothing leaves a synthetic library, whatever is clicked in the preview.
// A preview never fetches anything real.
service.feedFetcher = async url => url === harborVoices ? { status: 200, url, body: '<rss version="2.0"><channel><title>Harbor Voices</title><item><title>Shipyard sounds</title><enclosure type="audio/mpeg" url="https://demo.example.com/shipyard.mp3"/></item></channel></rss>' } : url.endsWith('7003.xml') ? Promise.reject(feedSizeError(32 * 1024 * 1024)) : ({ status: 200, url, body: `<rss version="2.0"><channel><title>${{ 7000: 'Slow Rivers', 7001: 'The Long Field', 7002: 'Small Machines', 7003: 'Quiet Hours' }[/(\d+)\.xml$/.exec(url)?.[1]] ?? 'A demo feed'}</title></channel></rss>` });
// The preview never downloads a real model or changes the computer's models folder.
service.podcasts.modelDownloads.download = async () => { throw new WhisperModelError('Open Settings in the desktop app to download a Whisper model.'); };
// Synthetic audio and transcripts keep every podcast control safe to exercise in a preview.
service.podcasts.fetcher = async (url, path, options) => {
  options.signal.throwIfAborted();
  let body;
  let mime;
  if (options.audio) {
    const samples = 16000 * 8;
    body = Buffer.alloc(44 + samples * 2);
    body.write('RIFF'); body.writeUInt32LE(body.length - 8, 4); body.write('WAVEfmt ', 8);
    body.writeUInt32LE(16, 16); body.writeUInt16LE(1, 20); body.writeUInt16LE(1, 22);
    body.writeUInt32LE(16000, 24); body.writeUInt32LE(32000, 28); body.writeUInt16LE(2, 32); body.writeUInt16LE(16, 34);
    body.write('data', 36); body.writeUInt32LE(samples * 2, 40);
    // A three-second pause lets the preview exercise silence shortening and timestamped links into that pause.
    for (let n = 0; n < samples; n++) {
      if (n < 32000 || n >= 80000) body.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 220 / 16000) * 1500), 44 + n * 2);
    }
    mime = 'audio/wav';
  } else if (url.endsWith('.json')) { body = Buffer.from(JSON.stringify({ chapters: [{ startTime: 0, title: 'Getting started' }, { startTime: 2, title: 'Sponsor: Example Workshop' }, { startTime: 4, title: 'Tools worth keeping' }] })); mime = 'application/json'; }
  else { body = Buffer.from('WEBVTT\n\n00:00:00.000 --> 00:00:04.000\nRepair begins with paying attention to what is already here.\n\n00:00:04.000 --> 00:00:08.000\nA useful tool earns its place by helping someone do something well.\n'); mime = 'text/vtt'; }
  writeFileSync(path, body, { mode: 0o600 });
  return { bytes: body.length, mime };
};
service.pageFetcher = async url => ({ url, contentType: 'text/html', body: '<title>Synthetic page</title><p>A synthetic page for the preview.</p>' });
// Brave, Firecrawl, and Perplexity answer with synthetic results, and a key test with a synthetic account, so nothing a
// preview asks for reaches them.
service.keyedFetcher = async (provider, url) => url.endsWith('/credit-usage') ? { success: true, data: { remainingCredits: 1640, planCredits: 3000 } }
  : url.endsWith('/user/subscription') ? { character_count: 1800, character_limit: 10000 }
  : url.endsWith('/scrape')
  ? { success: true, data: { markdown: '# Synthetic page\n\nA synthetic page for the preview.', metadata: { title: 'Synthetic page', statusCode: 200 } } }
  : provider === 'brave' ? { web: { results: [{ title: 'Synthetic result', url: 'https://example.org/synthetic', description: 'A synthetic search result for the preview.' }] } }
    : provider === 'firecrawl' ? { success: true, data: { web: [{ title: 'Synthetic result', url: 'https://example.org/synthetic', description: 'A synthetic search result for the preview.' }] } }
      : { results: [{ title: 'Synthetic result', url: 'https://example.org/synthetic', snippet: 'A synthetic search result for the preview.' }] };
service.providerWrite = async url => url.endsWith('createSession') ? { did: service.blueskyStatus().account?.id ?? 'did:plc:demo', accessJwt: 'demo', active: true } : { uri: 'at://did:plc:demo/app.bsky.feed.post/demo' };
const agent = new Agent(service, { runtimes: [demoRuntime, demoCodex] });
// One queued episode gives the contract check a row and the listening bar a playable transcript in the preview.
if (!values.empty) {
  const episodes = service.itemList({ connectorId: 'podcast', limit: 2 }).items;
  const episode = episodes[0];
  if (episode) {
    service.podcasts.changeUpNext({ id: episode.id, action: 'add' });
    service.podcasts.queue(episode.id, 'transcript');
    await service.podcasts.start();
  }
  const previous = episodes[1];
  if (previous) {
    service.podcasts.progress(previous.id, { position: 3, duration: 8, completed: false, at: new Date(Date.now() - 1800_000).toISOString() });
  }
}
// Two synthetic automations, one already run with a card waiting, so the Automations section has something to show.
// The demo runtime answers, so nothing reaches a model.
if (!values.empty) {
  const digest = agent.createAutomation({ name: 'Morning digest', instruction: 'Sum up what came in overnight, newest first, and keep it as a note.', hours: [7], days: [1, 2, 3, 4, 5] });
  agent.createAutomation({ name: 'Evening Home', instruction: 'Make the page feel like the evening news.', target: 'home', hours: [19] });
  await (await agent.startAutomation(digest.id, new AbortController().signal)).finished;
}

const server = createWebServer(service, { agent: { service: agent, token: 'demo-agent-token' }, appOrigins: [`http://localhost:${values['ui-port']}`], tailscaleOrigin: values['tailscale-origin'], refreshHours: [7, 12, 19], version: '0.1.0', agentClis: { status: async () => agentReport(), refresh: async () => agentReport() }, agentCliReleases });
server.listen(port, '127.0.0.1', () => process.stdout.write(`Synthetic library at http://127.0.0.1:${port}/api/v1\n`));

// Home's frame for a browser preview, on the next port, with the same document and headers the shell gives it. The real
// server never serves this, which is what keeps "there is no website" true.
const stageFile = name => readFileSync(new URL(`../src-tauri/stage/${name}`, import.meta.url));
const stageScript = stageFile('stage.js').toString();
const stageFonts = [['Newsreader', 'newsreader'], ['Fraunces', 'fraunces'], ['Source Serif 4', 'source-serif-4'], ['Archivo', 'archivo'], ['Instrument Sans', 'instrument-sans'], ['JetBrains Mono', 'jetbrains-mono']]
  .map(([family, file]) => `@font-face{font-family:"${family}";src:url(data:font/woff2;base64,${stageFile(`fonts/${file}.woff2`).toString('base64')}) format("woff2");font-weight:100 900;font-display:block}`).join('');
const stageDocument = stageFile('index.html').toString().replace('/*STAGE_FONTS*/', () => stageFonts).replace('/*STAGE_SCRIPT*/', () => stageScript);
const stagePolicy = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(stageScript).digest('base64')}'; style-src 'unsafe-inline'; img-src blob:; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src 'none'; connect-src 'none'; media-src 'none'; manifest-src 'none'; worker-src 'none'; sandbox allow-scripts`;
const stageServer = createServer((request, response) => {
  if (new URL(request.url, 'http://x').pathname !== '/') { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': stagePolicy, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }).end(stageDocument);
}).listen(port + 1, '127.0.0.1');
// The iPhone Simulator has this Mac's network, so the reader in it listens on this Mac's own tailnet address. Tell it
// where the library is, as the desktop app tells a phone. Nothing is sent to any other device.
const announcer = values['tailscale-origin'] ? createSocket('udp4') : null;
const announcing = announcer && setInterval(() => {
  const here = Object.values(networkInterfaces()).flat().filter(entry => entry.family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(entry.address));
  for (const { address } of here) announcer.send(`fn-internet/1 ${new URL(values['tailscale-origin']).origin}`, 4318, address, () => {});
}, 5000);
const stop = () => { clearInterval(announcing); announcer?.close(); stageServer.close(); return closeWebServer(server).finally(() => { service.close(); if (!values['keep-in']) rmSync(dir, { recursive: true, force: true }); process.exit(0); }); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
