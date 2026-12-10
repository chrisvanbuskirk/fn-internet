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

  function apply(value) {
    if (value === 'auto') delete root.dataset.theme;
    else root.dataset.theme = value;
    // Each screenshot is one <picture> whose dark sources follow the system. A choice made here overrides that.
    const media = value === 'dark' ? 'all' : value === 'light' ? 'not all' : '(prefers-color-scheme: dark)';
    for (const source of document.querySelectorAll('source[data-dark]')) source.media = media;
    const shown = value === 'auto' ? (system.matches ? 'dark' : 'light') : value;
    for (const button of document.querySelectorAll('[data-theme-set]')) {
      const group = button.closest('[data-theme-group]');
      const pressed = group && group.dataset.themeGroup === 'shown' ? button.dataset.themeSet === shown : button.dataset.themeSet === value;
      button.setAttribute('aria-pressed', String(pressed));
    }
  }

  apply(read());
  document.addEventListener('DOMContentLoaded', () => {
    apply(read());
    for (const button of document.querySelectorAll('[data-theme-set]')) {
      button.addEventListener('click', () => {
        const value = button.dataset.themeSet;
        try { value === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, value) } catch { /* It just won't be remembered. */ }
        apply(value);
      });
    }
    for (const button of document.querySelectorAll('[data-copy]')) {
      button.addEventListener('click', async () => {
        const text = button.parentElement.querySelector('code').textContent;
        try {
          await navigator.clipboard.writeText(text);
          button.textContent = 'Copied';
        } catch { button.textContent = 'Select and copy' }
        setTimeout(() => { button.textContent = 'Copy' }, 1600);
      });
    }
  });
  system.addEventListener('change', () => apply(read()));
})();
