// The guides' shared parts: the list of guides, each page's outline, the theme, and a few conveniences.
// A page reads fine without this file. To add a guide, add a row here. See development-workflow.html#editing-these-guides.
(() => {
  // The website's build turns this on in its own copy. Opened from a checkout, a guide lists every page.
  const ON_WEBSITE = false;

  // A group marked 'repository' is the project's own working files: what's planned, why, and what's left.
  // The website leaves those pages out, so a guide for someone using the app goes in a group without the mark.
  const GUIDES = [
    ['Start', [
      ['index.html', 'All guides'],
      ['overview.html', 'Getting started'],
      ['desktop.html', 'Using the desktop app'],
      ['audio.html', 'Read aloud & audio'],
      ['tailscale.html', 'Phone & iPad (Tailscale)'],
    ]],
    ['Accounts and sources', [
      ['account-setup.html', 'Connect X, YouTube & agents'],
      ['x-feed.html', 'Your X feed'],
      ['bluesky.html', 'Bluesky'],
      ['mastodon.html', 'Mastodon'],
      ['channels.html', 'Your accounts'],
      ['youtube-music.html', 'YouTube Music'],
    ]],
    ['For developers', [
      ['operations.html', 'Operations'],
      ['system-map.html', 'System map'],
      ['architecture.html', 'Architecture'],
      ['api.html', 'API'],
      ['connectors.html', 'Connectors'],
      ['mcp.html', 'MCP server'],
      ['agent-workflows.html', 'Agent workflows'],
      ['prompt-injection.html', 'Prompt injection'],
      ['development-workflow.html', 'Development workflow'],
    ], 'repository'],
    ['The project', [
      ['project-status.html', 'Project status'],
      ['todo.html', 'To-do'],
      ['roadmap.html', 'Roadmap'],
    ], 'repository'],
    ['Plans', [
      ['agent-plan.html', 'On-board agent'],
      ['cli-upkeep-plan.html', 'CLI upkeep'],
      ['computer-control-plan.html', 'Computer control'],
      ['subscription-reading-plan.html', 'Subscription reading'],
      ['subscription-signin-plan.html', 'Signed-in sites'],
      ['secret-storage-plan.html', 'Secret storage'],
      ['client-login-plan.html', 'Client login'],
      ['podcast-plan.html', 'Podcasts'],
      ['podcast-search-plan.html', 'Podcast search'],
      ['rss-search-plan.html', 'RSS search'],
      ['semantic-search-plan.html', 'Search by meaning'],
      ['threads-plan.html', 'Threads'],
      ['posting-plan.html', 'Posting'],
      ['home-view-plan.html', 'Home view'],
      ['social-gaps.html', 'Social gaps'],
    ], 'repository'],
  ];

  const THEME_KEY = 'fn-internet-docs-theme';
  const readTheme = () => { try { return localStorage.getItem(THEME_KEY) } catch { return null } };
  // A screenshot is a pair, and the page picks one by the system's theme. This makes a chosen theme pick too.
  const showPictures = () => {
    const chosen = document.documentElement.dataset.theme;
    for (const source of document.querySelectorAll('source[data-dark]')) {
      source.media = chosen === 'dark' ? 'all' : chosen === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
    }
  };
  const applyTheme = value => {
    if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value;
    else delete document.documentElement.dataset.theme;
    showPictures();
  };
  applyTheme(readTheme());

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  function buildNav(main) {
    // On the website a guide is also served without its ending, as /docs/overview.
    const last = location.pathname.split('/').pop() || 'index.html';
    const here = last.includes('.') ? last : `${last}.html`;
    const pageHref = file => {
      if (!ON_WEBSITE) return file;
      return file === 'index.html' ? '/docs/' : `/docs/${file.slice(0, -5)}`;
    };
    const headings = [...main.querySelectorAll('h2[id], h3[id]')].filter(h => !h.closest('figure'));
    const outline = el('ul', { className: 'outline' });
    const links = new Map();
    for (const heading of headings) {
      const link = el('a', { href: `#${heading.id}`, textContent: heading.textContent });
      const row = el('li', { className: heading.tagName === 'H3' ? 'sub' : '' }, link);
      links.set(heading, { link, row });
      outline.append(row);
    }

    const scroll = el('div', { className: 'side-scroll' });
    let title = document.title;
    for (const [group, pages, where] of GUIDES) {
      if (ON_WEBSITE && where === 'repository') continue;
      scroll.append(el('h2', { textContent: group }));
      const list = el('ul');
      for (const [file, label] of pages) {
        const link = el('a', { href: pageHref(file), textContent: label });
        const row = el('li', {}, link);
        if (file === here) {
          link.setAttribute('aria-current', 'page');
          title = label;
          if (headings.length) row.append(outline);
        }
        list.append(row);
      }
      scroll.append(list);
    }

    const top = el('div', { className: 'side-top' }, el('a', { href: pageHref('index.html'), textContent: 'fn internet guides' }));
    // On the website the guides sit under /docs/, beside the page about the app. A copy opened from a checkout has no such page.
    if (ON_WEBSITE) top.prepend(el('a', { className: 'site', href: '/', textContent: '← fninter.net' }));
    const side = el('nav', { className: 'side', ariaLabel: 'Guides', id: 'guides' },
      top, scroll, el('div', { className: 'side-foot' }, themeControl()));
    const menu = el('button', { type: 'button', textContent: 'Guides' });
    menu.setAttribute('aria-controls', 'guides');
    menu.setAttribute('aria-expanded', 'false');
    const setOpen = open => {
      document.body.classList.toggle('nav-open', open);
      menu.setAttribute('aria-expanded', String(open));
    };
    menu.addEventListener('click', () => setOpen(!document.body.classList.contains('nav-open')));
    const scrim = el('div', { className: 'scrim' });
    scrim.addEventListener('click', () => setOpen(false));
    side.addEventListener('click', event => { if (event.target.closest('a')) setOpen(false) });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') setOpen(false) });
    document.body.prepend(side, scrim, el('div', { className: 'topbar' }, menu, el('span', { textContent: title })));
    document.body.classList.add('has-nav');
    side.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'center' });
    followScroll(headings, links, scroll);
  }

  function followScroll(headings, links, scroll) {
    if (!headings.length) return;
    let current = null;
    const section = new Map();
    let h2 = null;
    for (const heading of headings) {
      if (heading.tagName === 'H2') h2 = heading;
      section.set(heading, h2);
    }
    const show = () => {
      let next = headings[0];
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= 96) next = heading;
        else break;
      }
      if (next === current) return;
      current = next;
      for (const { link } of links.values()) link.classList.remove('on');
      links.get(next).link.classList.add('on');
      // Only the section being read shows its subsections, so a long guide's list stays short.
      for (const heading of headings) links.get(heading).row.classList.toggle('open', section.get(heading) === section.get(next));
      const row = links.get(next).link.getBoundingClientRect();
      const box = scroll.getBoundingClientRect();
      if (row.top < box.top + 40 || row.bottom > box.bottom - 40) scroll.scrollTop += row.top - box.top - box.height / 2;
    };
    addEventListener('scroll', show, { passive: true });
    addEventListener('hashchange', show);
    show();
  }

  function themeControl() {
    const box = el('div', { className: 'theme', role: 'group', ariaLabel: 'Theme' });
    const options = [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']];
    const mark = value => {
      for (const button of box.children) button.setAttribute('aria-pressed', String(button.dataset.value === value));
    };
    for (const [value, label] of options) {
      const button = el('button', { type: 'button', textContent: label });
      button.dataset.value = value;
      button.addEventListener('click', () => {
        applyTheme(value);
        try { value === 'auto' ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, value) } catch { /* It just won't be remembered. */ }
        mark(value);
      });
      box.append(button);
    }
    const saved = readTheme();
    mark(saved === 'light' || saved === 'dark' ? saved : 'auto');
    return box;
  }

  function addAnchors(main) {
    for (const heading of main.querySelectorAll('h2[id], h3[id], h4[id]')) {
      if (heading.closest('figure')) continue;
      heading.prepend(el('a', { className: 'anchor', href: `#${heading.id}`, textContent: '#', ariaLabel: 'Link to this section' }));
    }
  }

  function wrapTables(main) {
    for (const table of main.querySelectorAll('table')) {
      if (table.parentElement.classList.contains('scroll')) continue;
      const wrap = el('div', { className: 'scroll' });
      table.replaceWith(wrap);
      wrap.append(table);
    }
  }

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
  const escapeHtml = text => text.replace(/[&<>]/g, c => ESCAPES[c]);
  const STRING = `"(?:[^"\\\\\\n]|\\\\.)*"|'[^'\\n]*'`;
  const TOKENS = {
    json: [new RegExp(`("(?:[^"\\\\\\n]|\\\\.)*")(\\s*:)|(${STRING})`, 'g'), m => m[1] ? `<span class="tok-key">${escapeHtml(m[1])}</span>${m[2]}` : `<span class="tok-string">${escapeHtml(m[3])}</span>`],
    shell: [new RegExp(`(${STRING})|(^\\s*#.*$|(?<=\\s)#\\s.*$)|((?<=\\s)--?[a-zA-Z][\\w-]*)`, 'gm'), m => m[1] ? `<span class="tok-string">${escapeHtml(m[1])}</span>` : m[2] ? `<span class="tok-comment">${escapeHtml(m[2])}</span>` : `<span class="tok-flag">${escapeHtml(m[3])}</span>`],
    ts: [new RegExp('(`[^`]*`|' + STRING + ')|(//.*$)', 'gm'), m => m[1] ? `<span class="tok-string">${escapeHtml(m[1])}</span>` : `<span class="tok-comment">${escapeHtml(m[2])}</span>`],
  };
  const LANGUAGE = { 'language-json': 'json', 'language-bash': 'shell', 'language-sh': 'shell', 'language-ts': 'ts' };

  function dressCode(main) {
    for (const pre of main.querySelectorAll('pre')) {
      const code = pre.querySelector('code');
      const tokens = code && TOKENS[LANGUAGE[code.className]];
      if (tokens) {
        const [pattern, paint] = tokens;
        const text = code.textContent;
        let html = '';
        let at = 0;
        for (const match of text.matchAll(pattern)) {
          html += escapeHtml(text.slice(at, match.index)) + paint(match);
          at = match.index + match[0].length;
        }
        code.innerHTML = html + escapeHtml(text.slice(at));
      }
      const wrap = el('div', { className: 'codewrap' });
      pre.replaceWith(wrap);
      const copy = el('button', { type: 'button', className: 'copy', textContent: 'Copy' });
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent);
          copy.textContent = 'Copied';
        } catch {
          getSelection()?.selectAllChildren(pre);
          copy.textContent = 'Selected';
        }
        setTimeout(() => { copy.textContent = 'Copy' }, 1400);
      });
      wrap.append(copy, pre);
    }
  }

  // A flow's arrows are drawn from --a and --b, so say who is talking for anyone who can't see them.
  function nameFlowLanes(main) {
    for (const flow of main.querySelectorAll('.flow')) {
      const names = [...flow.querySelectorAll('.flow-head span')].map(span => span.textContent);
      for (const row of flow.querySelectorAll('li:not(.group)')) {
        const from = names[Number(row.style.getPropertyValue('--a')) - 1];
        const to = names[Number(row.style.getPropertyValue('--b')) - 1];
        if (from && to) row.prepend(el('span', { className: 'vh', textContent: row.classList.contains('note') ? `Note, ${from} to ${to}: ` : `${from} to ${to}: ` }));
      }
    }
  }

  function routeFilter(main) {
    const tables = [...main.querySelectorAll('table.routes')];
    if (!tables.length) return;
    const rows = tables.flatMap(table => [...table.tBodies[0].rows]);
    const input = el('input', { type: 'search', id: 'route-filter', placeholder: 'Filter routes', ariaLabel: 'Filter routes' });
    const count = el('output', { htmlFor: 'route-filter' });
    const bar = el('div', { className: 'route-filter' }, input);
    const effects = new Set();
    for (const [effect, label] of [['spends', 'Spends'], ['removes', 'Removes'], ['leaves', 'Leaves']]) {
      const button = el('button', { type: 'button', textContent: label });
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        const on = !effects.has(effect);
        on ? effects.add(effect) : effects.delete(effect);
        button.setAttribute('aria-pressed', String(on));
        apply();
      });
      bar.append(button);
    }
    bar.append(count);
    const start = main.querySelector('#endpoints');
    start.nextElementSibling.after(bar);

    // Everything from a table's heading to the next heading goes when none of its rows match.
    const sections = tables.map(table => {
      const parts = [];
      let node = (table.closest('.scroll') ?? table);
      while (node.previousElementSibling && !/^H[23]$/.test(node.tagName)) {
        node = node.previousElementSibling;
        if (node === bar) break;
        parts.push(node);
        if (/^H[23]$/.test(node.tagName)) break;
      }
      node = table.closest('.scroll') ?? table;
      parts.push(node);
      while (node.nextElementSibling && !/^H[23]$/.test(node.nextElementSibling.tagName)) {
        node = node.nextElementSibling;
        parts.push(node);
      }
      return { table, parts };
    });

    function apply() {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      const total = rows.reduce((sum, row) => sum + row.querySelectorAll('.verb').length, 0);
      for (const row of rows) {
        const text = row.textContent.toLowerCase();
        const match = words.every(word => text.includes(word)) && [...effects].every(effect => row.querySelector(`.chip.${effect}`));
        row.hidden = !match;
        if (match) shown += row.querySelectorAll('.verb').length;
      }
      for (const { table, parts } of sections) {
        const any = [...table.tBodies[0].rows].some(row => !row.hidden);
        for (const part of parts) part.classList.toggle('filtered-out', !any);
      }
      count.textContent = shown === total ? `${total} routes` : `${shown} of ${total} routes`;
    }
    input.addEventListener('input', apply);
    apply();

    // The filter stays in view through the routes, and scrolls away with them.
    const details = main.querySelector('#details');
    const release = () => bar.classList.toggle('past', Boolean(details) && details.getBoundingClientRect().top < 120);
    addEventListener('scroll', release, { passive: true });
    release();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const main = document.querySelector('main');
    if (!main) return;
    showPictures();
    wrapTables(main);
    buildNav(main);
    addAnchors(main);
    dressCode(main);
    nameFlowLanes(main);
    routeFilter(main);
  });
})();
