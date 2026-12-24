// A stand-in for the app's browser, and a synthetic site for it to read. Nothing here opens Chrome or reaches a network:
// a "page" is an entry in a table, and going to one is a lookup. It behaves as the real engine does where the guard
// depends on it: before it loads anything, a redirect included, it asks whether it may.

/** A page of links, as the browser would read one. `links` are addresses, or `[address, region]`. */
export function sectionPage(links, extra = {}) {
  return { title: 'Section', links: links.map(link => Array.isArray(link) ? { href: link[0], region: link[1] } : { href: link, region: 'main' }), meta: { 'og:type': 'website' }, ...extra };
}

/** An article page. `paid` marks it as one a subscriber pays for, the way publishers mark them. */
export function articlePage({ title = 'A headline', text, paid, author = 'Ada Example', published = '2026-11-20T08:00:00Z', ...extra } = {}) {
  const body = text ?? Array.from({ length: 12 }, (_, n) => `Paragraph ${n + 1} of the synthetic article, which runs on for a while so that all of it together is plainly more than an opening.`).join('\n\n');
  return {
    title: `${title} - Synthetic Paper`,
    meta: { 'og:type': 'article', 'og:title': title, 'og:description': `About ${title.toLowerCase()}.` },
    structured: [JSON.stringify({ '@context': 'https://schema.org', '@type': 'NewsArticle', headline: title, datePublished: published, author: { '@type': 'Person', name: author }, ...(paid === undefined ? {} : { isAccessibleForFree: !paid }) })],
    text: body,
    ...extra,
  };
}

/**
 * `pages` maps an address to a page, to a function returning one, or to `{ redirect }`, `{ status }`, `{ throws }`, or
 * `{ hang: true }`. It can be changed between runs. `opened` lists every address the window loaded, in order, and
 * `asked` every one it was told to go to.
 */
export function standInSite(pages = {}) {
  const state = { installed: true, pages, opened: [], asked: [], windows: 0, closed: 0, atOnce: 0, most: 0, profiles: [], shown: [], waits: [], cleared: [], openFails: false, clearFails: false };
  const engine = {
    installed: () => state.installed,
    async open({ profile, allow, turnedAway }) {
      if (state.openFails) throw new Error('synthetic launch failure with words nobody should see');
      state.windows += 1;
      state.profiles.push(profile);
      let closed = false;
      return {
        async read(address) {
          state.atOnce += 1;
          state.most = Math.max(state.most, state.atOnce);
          try {
            state.asked.push(address);
            let at = address;
            for (let hops = 0; hops < 5; hops += 1) {
              // The real engine asks before every document its tab loads, and so does this one.
              if (!allow(at, 'GET')) { turnedAway(at); throw new Error(`net::ERR_BLOCKED_BY_CLIENT at ${at}`); }
              state.opened.push(at);
              const found = state.pages[at];
              const spec = typeof found === 'function' ? await found() : found ?? { status: 404 };
              if (spec.redirect) { at = spec.redirect; continue; }
              if (spec.post) { if (!allow(spec.post, 'POST')) turnedAway(spec.post); else state.opened.push(`POST ${spec.post}`); }
              if (spec.hang) await new Promise(() => {});
              if (spec.throws) throw new Error(spec.throws);
              if (closed) throw new Error('closed');
              return { address: at, status: 200, refused: false, title: '', links: [], meta: {}, structured: [], text: '', textCut: false, ...spec };
            }
            throw new Error('too many redirects');
          } finally { state.atOnce -= 1; }
        },
        async close() { closed = true; state.closed += 1; },
      };
    },
    async show({ profile, address }) {
      state.profiles.push(profile);
      let done;
      const closed = new Promise(resolve => { done = resolve; });
      const window = { address, close: () => done() };
      state.shown.push(window);
      return { closed, close: async () => done() };
    },
    async clear({ profile, hosts }) {
      if (state.clearFails) throw new Error('synthetic clear failure');
      state.profiles.push(profile);
      state.cleared.push({ profile, hosts: [...hosts] });
    },
  };
  return { engine, state, wait: async ms => { state.waits.push(ms); } };
}
