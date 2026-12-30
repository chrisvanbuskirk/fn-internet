// The theme, shared with the guides: the same key, so a choice made here holds in /docs/ and back.
// It loads in the head so the page never shows in the wrong colors first, and never shows a phone the
// downloads or a computer the share button.
(() => {
  const KEY = 'fn-internet-docs-theme';
  const root = document.documentElement;

  // A phone or tablet can't run the app, so it is offered a link to send to a computer instead. iPadOS asks for
  // desktop pages as a Mac, so a Mac that takes touch is counted as an iPad.
  const agent = navigator.userAgent;
  const handheld = /iPhone|iPod|iPad|Android/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  root.dataset.device = handheld ? 'phone' : 'computer';
  if (!handheld) {
    const os = /Windows/.test(agent) ? 'windows' : /Macintosh|Mac OS X/.test(agent) ? 'mac' : /Linux|X11/.test(agent) && !/CrOS/.test(agent) ? 'linux' : '';
    if (os) root.dataset.os = os;
  }

  const system = matchMedia('(prefers-color-scheme: dark)');
  const read = () => {
    try {
      const value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : 'auto';
    } catch { return 'auto' }
  };
  const darkMedia = value => value === 'dark' ? 'all' : value === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
  // A dark source can also carry a width of its own in data-dark, such as (min-width: 900px), which stays.
  const setMedia = (source, media) => {
    const own = source.dataset.dark;
    source.media = !own || media === 'not all' ? media : media === 'all' ? own : `${own} and ${media}`;
  };
  const syncSource = (node, media) => {
    if (node.nodeType !== 1) return;
    if (node.matches('source[data-dark]')) setMedia(node, media);
    else if (node.querySelectorAll) {
      for (const source of node.querySelectorAll('source[data-dark]')) setMedia(source, media);
    }
  };

  function apply(value) {
    if (value === 'auto') delete root.dataset.theme;
    else root.dataset.theme = value;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      const scheme = meta.dataset.themeColor;
      if (!scheme) continue;
      meta.media = value === 'auto'
        ? `(prefers-color-scheme: ${scheme})`
        : value === scheme ? 'all' : 'not all';
    }
    // Each screenshot is one <picture> whose dark sources follow the system. A choice made here overrides that.
    const media = darkMedia(value);
    for (const source of document.querySelectorAll('source[data-dark]')) setMedia(source, media);
    const shown = value === 'auto' ? (system.matches ? 'dark' : 'light') : value;
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.setAttribute('aria-pressed', String(shown === 'dark'));
    }
    for (const button of document.querySelectorAll('[data-theme-set]')) {
      const group = button.closest('[data-theme-group]');
      const pressed = group && group.dataset.themeGroup === 'shown' ? button.dataset.themeSet === shown : button.dataset.themeSet === value;
      button.setAttribute('aria-pressed', String(pressed));
    }
  }

  const initial = read();
  apply(initial);

  // Update <source data-dark> as the parser inserts each <picture>, so an eager hero image never
  // downloads the OS theme first when a visitor saved the opposite preference.
  let observer = null;
  if (document.readyState === 'loading' && initial !== 'auto' && typeof MutationObserver === 'function') {
    const media = darkMedia(initial);
    observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) syncSource(node, media);
      }
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (observer) { observer.disconnect(); observer = null; }
    apply(read());
    const choose = value => {
      try { value === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, value) } catch { /* It just won't be remembered. */ }
      apply(value);
    };
    for (const button of document.querySelectorAll('[data-theme-set]')) {
      button.addEventListener('click', () => choose(button.dataset.themeSet));
    }
    // The moon in the top bar switches to the other one of light and dark; Auto is in the footer.
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.addEventListener('click', () => {
        const value = read();
        const shown = value === 'auto' ? (system.matches ? 'dark' : 'light') : value;
        choose(shown === 'dark' ? 'light' : 'dark');
      });
    }

    // Larger text, or a narrow screen, can leave no room for Guides beside the name. Then the bar goes without it.
    const bar = document.querySelector('.top-in');
    const name = bar?.querySelector('.mark .name');
    if (name) {
      const fit = () => { bar.classList.remove('tight'); if (name.scrollWidth > name.clientWidth + 1) bar.classList.add('tight'); };
      fit();
      document.fonts?.ready.then(fit);
      if ('ResizeObserver' in window) { const watch = new ResizeObserver(fit); watch.observe(bar); watch.observe(name); }
    }

    // The video's two cuts swap at 900 px, and only the one shown gets its poster, once it's near. One that stops being
    // shown, when a tablet turns, stops playing too. Neither loads any video until someone presses play.
    const cuts = document.querySelectorAll('.film video');
    const dress = (video) => { if (video.dataset.poster && !video.poster) video.poster = video.dataset.poster; };
    if ('IntersectionObserver' in window) {
      const near = new IntersectionObserver((entries) => {
        for (const entry of entries) if (entry.isIntersecting) { dress(entry.target); near.unobserve(entry.target); }
      }, { rootMargin: '400px 0px' });
      for (const video of cuts) near.observe(video);
    } else {
      for (const video of cuts) dress(video);
    }
    if (cuts.length > 1) matchMedia('(min-width: 900px)').addEventListener('change', () => { for (const video of cuts) video.pause(); });

    // Send to my computer: the phone's own share sheet, or the link copied where there is none.
    for (const button of document.querySelectorAll('[data-share]')) {
      const label = button.querySelector('[data-label]') ?? button;
      const said = label.textContent;
      let timer = null;
      button.addEventListener('click', async () => {
        const url = 'https://fninter.net/';
        if (navigator.share) {
          try { await navigator.share({ title: 'fn internet', text: 'fn internet, for my computer', url }); } catch { /* Closed without sharing. */ }
          return;
        }
        let message;
        try { await navigator.clipboard.writeText(url); message = 'Link copied'; } catch { message = 'fninter.net'; }
        label.textContent = message;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { label.textContent = said; timer = null; }, 2000);
      });
    }

    // A link to a closed <details>, such as What's new, opens it.
    const openTarget = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      const target = id && document.getElementById(id);
      if (target && target.tagName === 'DETAILS') target.open = true;
    };
    openTarget();
    addEventListener('hashchange', openTarget);
    for (const button of document.querySelectorAll('[data-copy]')) {
      let timer = null;
      const status = button.parentElement?.querySelector('[data-copy-status]');
      button.addEventListener('click', async () => {
        const text = button.parentElement.querySelector('code').textContent;
        let message;
        try {
          await navigator.clipboard.writeText(text);
          message = 'Copied';
        } catch { message = 'Select and copy' }
        button.textContent = message;
        if (status) status.textContent = message === 'Copied' ? 'Copied to clipboard' : message;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          button.textContent = 'Copy';
          if (status) status.textContent = '';
          timer = null;
        }, 1600);
      });
    }
  });
  system.addEventListener('change', () => apply(read()));
})();
