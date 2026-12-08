import './lib/freeze.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App.tsx';
import { native } from './lib/native.ts';
import { safeLink } from './lib/links.ts';
import { applyTheme, storedTheme } from './lib/theme.ts';
import { applyTextSize, onTextSize, storedTextSize } from './lib/text-size.ts';

applyTheme(storedTheme());
onTextSize(size => native.setZoom(size / 100));
applyTextSize(storedTextSize());
document.documentElement.dataset.platform = /Mac/.test(navigator.userAgent) ? 'mac' : 'other';

// Nothing navigates this window away from the app: web links open in the person's browser.
document.addEventListener('click', event => {
  const link = (event.target as Element | null)?.closest?.('a[href]');
  const href = link?.getAttribute('href');
  if (!href || href.startsWith('#')) return;
  event.preventDefault();
  const target = safeLink(href);
  if (target) void native.openExternal(target);
});

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
