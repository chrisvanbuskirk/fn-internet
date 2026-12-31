/**
 * The requests a new chat, and a new automation, offer to send with one click, and which few of them show.
 *
 * A click sends the words at once, as the person's own, so every request here only reads, writes a note, or ends in a
 * card the person decides: none spends money, posts, sends, or removes anything. Words that ask for a web search
 * (search, find, look up, web, online) appear only in the `web` requests, which show only where the agent answering
 * searches on its own plan, so nothing is charged. Each one names the tool it's for, and a test checks that tool is in
 * the table and that a local model is offered it for those words.
 *
 * Each new chat shows a different handful: the ones shown least recently come first, ties are broken by a seed the
 * window picks when the chat opens, and two of one kind, or two about one section, never show together. The same seed,
 * library and history always give the same handful, so it doesn't change while someone is looking at it.
 */

/** What a new chat knows about the library and the agent that will answer. */
export interface SampleContext {
  /** Connector ids of the library's sources. */
  kinds: ReadonlySet<string>;
  /** Connector ids shared with the agent. */
  readable: readonly string[];
  /** Whether the agent answering searches the web on its own plan, with nothing charged for a search. */
  freeSearch: boolean;
  /** Whether the window is dark already. */
  dark?: boolean;
}

/** About the person's own library, or about what the app can do. A chat's handful has some of each where it can. */
export type SampleFamily = 'library' | 'app';
export type SampleSection = 'websites' | 'people' | 'podcasts' | 'videos' | 'saved';

export interface SampleRequest {
  /** Stable, because the window remembers which were shown by id. */
  id: string;
  text: string;
  family: SampleFamily;
  /** Two of one kind never show together. */
  kind: string;
  /** Two about one section never show together, whatever their kinds. */
  about?: SampleSection;
  /** The tool the words are for. */
  uses: string;
  /** Whether it can work in this library with this agent. Missing means always. */
  when?: (context: SampleContext) => boolean;
  /**
   * Only the desktop window can do what it's for: show a setting's control or its row beneath the answer, or show Home,
   * or make an automation, which only this computer can. Another device isn't offered it.
   */
  needsWindow?: true;
  /**
   * Its words have to be the person's: they go to a directory or a search, or save a note at once. A device that can't
   * approve counts as a program, whose words can't, so it isn't offered it.
   */
  needsPerson?: true;
}

const PEOPLE = ['x', 'bluesky', 'mastodon'];
/** A section the library has and shares with the agent. */
const follows = (kind: string) => (context: SampleContext) => context.kinds.has(kind) && context.readable.includes(kind);
const followsPeople = (context: SampleContext) => PEOPLE.some(kind => follows(kind)(context));
/** Some source the agent can read. */
const sharesAny = (context: SampleContext) => [...context.kinds].some(kind => context.readable.includes(kind));
const hasSources = (context: SampleContext) => context.kinds.size > 0;
const hasPodcasts = (context: SampleContext) => context.kinds.has('podcast');
/** Saved links can come without a source, but a library with none has seldom saved anything. */
const sharesSaved = (context: SampleContext) => hasSources(context) && context.readable.includes('saved-page');

/** Offered in a new chat. */
export const CHAT_SAMPLES: readonly SampleRequest[] = [
  // The person's library.
  { id: 'today-brief', family: 'library', kind: 'today', uses: 'today_read', when: sharesAny, text: 'Brief me on Today’s top stories' },
  { id: 'today-one', family: 'library', kind: 'today', uses: 'today_read', when: sharesAny, text: 'What’s the one story in Today I shouldn’t miss?' },
  { id: 'websites-unread', family: 'library', kind: 'catch-up', about: 'websites', uses: 'items_list', when: follows('rss'), text: 'What unread articles from my websites are worth reading?' },
  { id: 'websites-week', family: 'library', kind: 'summary', about: 'websites', uses: 'items_list', when: follows('rss'), text: 'Sum up this week’s articles from my websites in five points' },
  { id: 'people-today', family: 'library', kind: 'catch-up', about: 'people', uses: 'items_list', when: followsPeople, text: 'What are the people I follow talking about today?' },
  { id: 'people-links', family: 'library', kind: 'summary', about: 'people', uses: 'items_list', when: followsPeople, text: 'Which links are the people I follow sharing this week?' },
  { id: 'podcast-ideas', family: 'library', kind: 'summary', about: 'podcasts', uses: 'podcast_transcript', when: follows('podcast'), text: 'Summarize key ideas from my recent podcast transcripts' },
  { id: 'podcast-up-next', family: 'library', kind: 'catch-up', about: 'podcasts', uses: 'podcast_queue', when: follows('podcast'), text: 'What’s in Up Next, and what should I play first?' },
  { id: 'videos-new', family: 'library', kind: 'catch-up', about: 'videos', uses: 'items_list', when: follows('youtube'), text: 'Which new videos from my channels are worth watching?' },
  { id: 'saved-topics', family: 'library', kind: 'tidy', about: 'saved', uses: 'items_list', when: sharesSaved, text: 'Review my Saved links and group them by topic' },
  { id: 'sources-quiet', family: 'library', kind: 'tidy', uses: 'sources_audit', when: sharesAny, text: 'Which of my sources have been quiet or noisy lately?' },
  // What the app can do. Settings questions show the setting itself under the answer.
  { id: 'text-size', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', text: 'Can I make the text bigger?' },
  { id: 'dark-mode', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', when: context => !context.dark, text: 'Can I switch to dark mode?' },
  { id: 'font', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', text: 'Can I change the reading font?' },
  { id: 'colors', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', text: 'Can I change the app’s colors?' },
  { id: 'reading-mode', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', text: 'Where do I turn on reading mode?' },
  { id: 'read-aloud-voice', family: 'app', kind: 'setting', needsWindow: true, uses: 'settings_search', text: 'Can I change the read-aloud voice?' },
  { id: 'playback-speed', family: 'app', kind: 'setting', needsWindow: true, about: 'podcasts', uses: 'settings_search', when: hasPodcasts, text: 'How do I change podcast playback speed?' },
  { id: 'podcast-downloads', family: 'app', kind: 'setting', needsWindow: true, about: 'podcasts', uses: 'settings_search', when: hasPodcasts, text: 'Can I have my podcasts download on their own?' },
  { id: 'refresh-times', family: 'app', kind: 'schedule', uses: 'schedule_read', when: hasSources, text: 'How often does my library refresh?' },
  { id: 'podcast-refresh', family: 'app', kind: 'schedule', about: 'podcasts', uses: 'schedule_read', when: hasPodcasts, text: 'How often do my podcasts refresh?' },
  { id: 'linked-sites', family: 'app', kind: 'discover', uses: 'blogroll_discover', when: context => follows('rss')(context) || followsPeople(context), text: 'Which sites do the sources I follow link to most?' },
  { id: 'directory-sites', family: 'app', kind: 'discover', uses: 'catalog_search', text: 'Suggest some websites to follow from the app’s directory' },
  { id: 'podcast-suggest', family: 'app', needsPerson: true, kind: 'discover', about: 'podcasts', uses: 'podcast_search', text: 'Suggest a podcast about cooking' },
  { id: 'podcast-top', family: 'app', needsPerson: true, kind: 'discover', about: 'podcasts', uses: 'podcast_top', text: 'Show me Apple’s top history podcasts' },
  { id: 'note-today', family: 'app', needsPerson: true, kind: 'note', uses: 'note_save', when: sharesAny, text: 'Turn Today’s top stories into a note I can read later' },
  { id: 'home-themes', family: 'app', needsWindow: true, kind: 'home', uses: 'home_designs', text: 'What themes can my Home page use?' },
  { id: 'help', family: 'app', kind: 'help', uses: 'guide_search', text: 'What can you help me with in this app?' },
  { id: 'what-you-see', family: 'app', kind: 'help', uses: 'library_status', text: 'What can you see in my library?' },
  { id: 'morning-brief', family: 'app', needsWindow: true, kind: 'automation', uses: 'automation_propose', when: sharesAny, text: 'Can you brief me every morning?' },
  { id: 'web-top-story', family: 'app', needsPerson: true, kind: 'web', uses: 'web_search', when: context => context.freeSearch && sharesAny(context), text: 'Search the web for the latest on Today’s top story' },
  { id: 'web-science', family: 'app', needsPerson: true, kind: 'web', uses: 'web_search', when: context => context.freeSearch, text: 'Search the web for this week’s biggest science news' },
];

/** Offered when making an automation in a clean chat. Each ends in a card with the schedule and the instruction. */
export const AUTOMATION_SAMPLES: readonly SampleRequest[] = [
  { id: 'auto-morning', family: 'library', kind: 'briefing', uses: 'automation_propose', when: sharesAny, text: 'Create an automation: Every morning at 7am, brief me on the last 24 hours across my library in a note' },
  { id: 'auto-week-review', family: 'library', kind: 'review', uses: 'automation_propose', when: sharesAny, text: 'Create an automation: Every Sunday at 6pm, write a review of the week’s best stories in a note' },
  { id: 'auto-quiet-sources', family: 'library', kind: 'tidy', uses: 'automation_propose', when: sharesAny, text: 'Create an automation: Every Saturday at 10am, tell me which sources went quiet this week in a chat' },
  { id: 'auto-websites', family: 'library', kind: 'digest', about: 'websites', uses: 'automation_propose', when: follows('rss'), text: 'Create an automation: Every weekday at 8am, summarize new articles from my websites into a note' },
  { id: 'auto-long-reads', family: 'library', kind: 'picks', about: 'websites', uses: 'automation_propose', when: follows('rss'), text: 'Create an automation: Every Friday at 5pm, pick three long reads from my websites for the weekend in a note' },
  { id: 'auto-people', family: 'library', kind: 'digest', about: 'people', uses: 'automation_propose', when: followsPeople, text: 'Create an automation: Every evening at 6pm, gather the best links from People into a note' },
  { id: 'auto-podcasts', family: 'library', kind: 'digest', about: 'podcasts', uses: 'automation_propose', when: follows('podcast'), text: 'Create an automation: Every morning at 8am, summarize yesterday’s new podcast episodes in a note' },
  { id: 'auto-videos', family: 'library', kind: 'picks', about: 'videos', uses: 'automation_propose', when: follows('youtube'), text: 'Create an automation: Every evening at 8pm, list new videos from my channels worth watching in a note' },
  { id: 'auto-saved', family: 'library', kind: 'tidy', about: 'saved', uses: 'automation_propose', when: sharesSaved, text: 'Create an automation: Every Sunday at 9am, triage my Saved links in a chat' },
];

/**
 * What a new chat on another device may offer, through `GET /agent/samples`: nothing that needs the desktop window, and
 * for a device that can't approve, nothing whose words have to be the person's. Automations are made only on this
 * computer, so none of theirs.
 */
export function deviceSamples(person: boolean): SampleRequest[] {
  return CHAT_SAMPLES.filter(sample => !sample.needsWindow && (person || !sample.needsPerson));
}

/** How many a new chat shows, and a new automation, whose requests are longer. */
export const CHAT_SAMPLE_COUNT = 4;
export const AUTOMATION_SAMPLE_COUNT = 3;
/** How many ids of shown requests the window keeps, newest first. More than either list holds, so each has its turn. */
export const SHOWN_KEPT = 60;

const FAMILIES: readonly SampleFamily[] = ['library', 'app'];

/**
 * Up to `count` requests that fit the library and the agent. Least recently shown first (`recent` is newest first, and
 * an id not in it was never shown), then in the order `seed` shuffles them. Two of one kind or about one section never
 * show together, and while both families have some that fit, each gets its share. Library requests come first.
 */
export function sampleRequests(pool: readonly SampleRequest[], context: SampleContext, options: { count: number; seed: number; recent?: readonly string[] }): SampleRequest[] {
  const recent = options.recent ?? [];
  const fitting = shuffled(pool.filter(sample => !sample.when || sample.when(context)), options.seed);
  const lastShown = (sample: SampleRequest) => { const at = recent.indexOf(sample.id); return at === -1 ? recent.length : at; };
  const order = fitting.map((sample, at) => ({ sample, at, last: lastShown(sample) }))
    .sort((a, b) => b.last - a.last || a.at - b.at)
    .map(entry => entry.sample);
  const share = Math.ceil(options.count / Math.max(1, new Set(order.map(sample => sample.family)).size));
  const picked: SampleRequest[] = [];
  const fits = (sample: SampleRequest, shared: boolean) => !picked.includes(sample)
    && !picked.some(chosen => chosen.kind === sample.kind || (sample.about !== undefined && chosen.about === sample.about))
    && (!shared || picked.filter(chosen => chosen.family === sample.family).length < share);
  for (const shared of [true, false]) {
    for (const sample of order) if (picked.length < options.count && fits(sample, shared)) picked.push(sample);
  }
  return FAMILIES.flatMap(family => picked.filter(sample => sample.family === family));
}

/** The ids to keep after these were shown: theirs first, then the rest of what was kept. */
export function rememberShown(recent: readonly string[], shown: readonly SampleRequest[], keep = SHOWN_KEPT): string[] {
  const ids = shown.map(sample => sample.id);
  return [...ids, ...recent.filter(id => !ids.includes(id))].slice(0, keep);
}

/**
 * Whether the agent answering searches the web in a session of its own that its plan pays for, so a request to search
 * charges nothing. Claude Code and Codex do, signed in with a subscription. With an API key each search is billed, and
 * the other agents search only through a company that charges for it, or not at all.
 */
export function searchCostsNothing(runtime: { id: string; ready: boolean; method: string | null } | null | undefined): boolean {
  return Boolean(runtime?.ready && runtime.method === 'subscription' && (runtime.id === 'claude-code' || runtime.id === 'codex'));
}

/** The same order for the same seed: Fisher–Yates with mulberry32. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items];
  for (let at = copy.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [copy[at], copy[other]] = [copy[other]!, copy[at]!];
  }
  return copy;
}
