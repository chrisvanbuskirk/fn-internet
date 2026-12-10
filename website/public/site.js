// The theme, shared with the guides: the same key, so a choice made here holds in /docs/ and back.
// It loads in the head so the page never shows in the wrong colors first.
(() => {
  const KEY = 'fn-internet-docs-theme';
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const read = () => {
    try {
      const value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : 'auto';
    } catch { return 'auto' }
  };
  const darkMedia = value => value === 'dark' ? 'all' : value === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
  const syncSource = (node, media) => {
    if (node.nodeType !== 1) return;
    if (node.matches('source[data-dark]')) node.media = media;
    else if (node.querySelectorAll) {
      for (const source of node.querySelectorAll('source[data-dark]')) source.media = media;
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
    for (const source of document.querySelectorAll('source[data-dark]')) source.media = media;
    const shown = value === 'auto' ? (system.matches ? 'dark' : 'light') : value;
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
    for (const button of document.querySelectorAll('[data-theme-set]')) {
      button.addEventListener('click', () => {
        const value = button.dataset.themeSet;
        try { value === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, value) } catch { /* It just won't be remembered. */ }
        apply(value);
      });
    }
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
