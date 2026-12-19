// The one script that runs in Home's frame. The frame's policy names this file's hash, so nothing a page holds can run.
// A page arrives as a tree and is built with createElement, because a browser that never parses a page's HTML can't be
// tricked by how it parses it. In testing, a <link> in a page caused a DNS lookup under the strictest policy, so this
// list is part of the boundary, and the core's check comes before it. The window takes messages from here: open,
// save, read, ask, open_note, rendered, key, and more.
(() => {
  'use strict';
  const MAX_NODES = 20000;
  // Everything a page and what it adds as it's scrolled can build, together.
  const MAX_ALL_NODES = MAX_NODES * 2;
  const MAX_DEPTH = 64;
  const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
  const HTML_TAGS = new Set(['article', 'aside', 'b', 'blockquote', 'br', 'button', 'caption', 'code', 'col', 'colgroup', 'dd', 'details', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 's', 'section', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul']);
  // Nothing here can name an address or change an attribute later, so no image, use, a, foreignObject, animate, or set.
  const SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask']);
  // Nothing here holds an address, a script, or a style of its own, so a page's whole look is in the one stylesheet the core checks.
  const ATTRIBUTES = new Set(['alt', 'class', 'colspan', 'datetime', 'dir', 'height', 'hidden', 'id', 'lang', 'open', 'role', 'rowspan', 'scope', 'tabindex', 'title', 'width',
    'clip-path', 'clipPathUnits', 'cx', 'cy', 'd', 'fill', 'fill-opacity', 'fill-rule', 'font-family', 'font-size', 'font-weight', 'fx', 'fy', 'gradientTransform', 'gradientUnits', 'mask', 'maskUnits', 'offset', 'opacity', 'points', 'preserveAspectRatio', 'r', 'rx', 'ry', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'stroke-width', 'text-anchor', 'transform', 'viewBox', 'x', 'x1', 'x2', 'y', 'y1', 'y2']);
  const NAMED_ATTRIBUTE = /^(?:aria|data)-[a-z0-9-]{1,64}$/;
  // A browser reads these as CSS, where mask="image-set('...' 1x)" names an address and u\72l() spells one.
  const CSS_ATTRIBUTES = new Set(['clip-path', 'fill', 'fill-opacity', 'fill-rule', 'font-family', 'font-size', 'font-weight', 'mask', 'opacity', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'stroke-width', 'text-anchor', 'transform']);
  const CSS_ATTRIBUTE_FUNCTIONS = new Set(['url', 'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'var', 'calc', 'min', 'max', 'clamp', 'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'rotate', 'skewx', 'skewy', 'matrix']);
  // A paint can only point inside the page, as in fill="url(#shade)".
  const OUTSIDE_ADDRESS = /url\((?![\s'"]*#)/i;
  // The shortcuts the window does something with on Home, because a key pressed in a frame never reaches it. Anything
  // else, like the arrows, stays here and scrolls the page.
  const KEYS = new Set(['m', 's', 'o', 'Escape']);
  const COMMAND_KEYS = /^[kKr[\]0-9,]$/;
  const THEMES = new Set(['light', 'dark']);

  const tell = message => parent.postMessage(message, '*');

  // Nothing goes in a <style> element, so no text of a stylesheet is in the document where a page could show it with
  // head,style{display:block}. Words in a stylesheet would get past what counts as new wording that way. This script
  // and the fonts leave the document too, so there's nothing there of ours to show either.
  const canHoldStyles = 'adoptedStyleSheets' in Document.prototype;
  const pageStyle = canHoldStyles ? new CSSStyleSheet() : null;
  if (canHoldStyles) {
    const fonts = new CSSStyleSheet();
    for (const style of document.querySelectorAll('style')) {
      fonts.replaceSync(style.textContent);
      style.remove();
    }
    document.adoptedStyleSheets = [fonts, pageStyle];
  }
  document.currentScript?.remove();

  const namesAddress = (name, value) => {
    if (OUTSIDE_ADDRESS.test(value)) return true;
    if (!CSS_ATTRIBUTES.has(name)) return false;
    if (value.includes('\\') || value.includes('/*')) return true;
    return value.split('(').slice(0, -1).some(before => !CSS_ATTRIBUTE_FUNCTIONS.has((before.split(/[\s,)'"]/).at(-1) ?? '').toLowerCase()));
  };
  const allowedAttribute = (name, value) => typeof value === 'string' && (ATTRIBUTES.has(name) || NAMED_ATTRIBUTE.test(name)) && !namesAddress(name, value);

  const createFor = (tag, parentIsSvg) => {
    if (typeof tag !== 'string') return null;
    if (tag === 'svg' || (parentIsSvg && SVG_TAGS.has(tag))) return document.createElementNS(SVG_NAMESPACE, tag);
    return !parentIsSvg && HTML_TAGS.has(tag) ? document.createElement(tag) : null;
  };

  // Each picture's address is made here from bytes the window handed over, and dropped when the page is replaced.
  let addresses = [];
  const addressOf = bytes => {
    const address = URL.createObjectURL(bytes);
    addresses.push(address);
    return address;
  };
  const isPicture = bytes => bytes instanceof Blob && bytes.type.startsWith('image/');

  // Walks with its own stack, because a page nested ten thousand deep overflows a recursive one.
  const build = (nodes, images, limit = MAX_NODES) => {
    const root = document.createDocumentFragment();
    const pending = [];
    const pictures = [];
    let refused = 0;
    let built = 0;
    const queue = (list, into, depth, isSvg) => {
      if (!Array.isArray(list)) return;
      for (let index = list.length - 1; index >= 0; index -= 1) pending.push({ node: list[index], into, depth, isSvg });
    };
    queue(nodes, root, 0, false);
    while (pending.length) {
      const { node, into, depth, isSvg } = pending.pop();
      if (built >= limit || depth > MAX_DEPTH) {
        refused += 1;
        continue;
      }
      built += 1;
      if (typeof node === 'string') {
        into.append(document.createTextNode(node));
        continue;
      }
      const element = node && typeof node === 'object' ? createFor(node.t, isSvg) : null;
      if (!element) {
        refused += 1;
        continue;
      }
      if (node.a && typeof node.a === 'object') {
        for (const [name, value] of Object.entries(node.a)) {
          if (!allowedAttribute(name, value)) {
            refused += 1;
            continue;
          }
          try {
            element.setAttribute(name, value);
          } catch {
            refused += 1;
          }
        }
      }
      if (element.localName === 'img' && typeof node.image === 'string') {
        const bytes = Object.prototype.hasOwnProperty.call(images, node.image) ? images[node.image] : null;
        if (isPicture(bytes)) {
          element.src = addressOf(bytes);
          pictures.push(element);
        }
      }
      into.append(element);
      queue(node.c, element, depth + 1, element.namespaceURI === SVG_NAMESPACE);
    }
    return { root, pictures, refused, built };
  };

  /** How see-through a color is, from how a browser writes it out. rgb(0, 0, 0) is black, and it also ends in a zero. */
  const alphaOf = color => {
    if (color === undefined) return 1;
    if (color === 'transparent') return 0;
    const old = /^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.e-]+)\s*\)$/.exec(color);
    if (old) return parseFloat(old[1]);
    const modern = /\/\s*([0-9.e-]+)\s*\)$/.exec(color);
    return modern ? parseFloat(modern[1]) : 1;
  };
  const FAINT = 0.2;
  const FAR = 100000;

  // A stranger's words in the biggest type still have to say who said them. This can only look at what's drawn when the
  // page opens, and a page can still fool it: text the color of its background, something drawn on top, an animation
  // that hides it later. It raises the bar, and isn't a boundary. A page that scrolls sideways is fine, so only
  // something that cuts off what's outside it counts as hiding.
  const hidesElement = (scope, selector) => {
    const label = scope.querySelector(selector);
    if (!label) return true;
    const box = label.getBoundingClientRect();
    if (box.width < 1 || box.height < 1 || box.right + scrollX <= 0 || box.bottom + scrollY <= 0) return true;
    if (box.left + scrollX > FAR || box.top + scrollY > FAR) return true;
    const own = getComputedStyle(label);
    if (parseFloat(own.fontSize) < 8 || own.clipPath !== 'none' || alphaOf(own.color) < FAINT || alphaOf(own.webkitTextFillColor) < FAINT || Math.abs(parseFloat(own.textIndent)) > 200) return true;
    let [left, top, right, bottom] = [box.left, box.top, box.right, box.bottom];
    for (let at = label; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (style.visibility !== 'visible' || style.display === 'none' || parseFloat(style.opacity) < FAINT || style.contentVisibility === 'hidden') return true;
      const faded = /opacity\(([0-9.]+)(%?)\)/.exec(style.filter);
      if (faded && parseFloat(faded[1]) / (faded[2] ? 100 : 1) < FAINT) return true;
      if (at === label) continue;
      if (at.localName === 'details' && !at.open && !label.closest('summary')) return true;
      if (/hidden|clip/.test(style.overflowX + style.overflowY) && at !== document.documentElement && at !== document.body) {
        const edge = at.getBoundingClientRect();
        left = Math.max(left, edge.left);
        top = Math.max(top, edge.top);
        right = Math.min(right, edge.right);
        bottom = Math.min(bottom, edge.bottom);
        if (right - left < 1 || bottom - top < 1) return true;
      }
    }
    return false;
  };
  const hidesSource = scope => hidesElement(scope, '[data-field="source"]');
  const hidesNoteBadge = widget => hidesElement(widget, '.fn-note-badge');

  const setTheme = theme => {
    if (THEMES.has(theme)) document.documentElement.setAttribute('data-theme', theme);
  };

  // The one list the core marked to keep going, which this adds to when the window hands over more. It asks once, when
  // the end of that list comes within a screen, and again only after the window answers. A page can't run anything, so
  // all it can do is be short and get asked for more at once. The window limits how much and how often.
  let continuing = null;
  let asking = false;
  let drawn = 0;
  let windowTurn = null;
  const nearEnd = () => {
    if (!continuing || asking || !continuing.isConnected) return;
    const edge = continuing.getBoundingClientRect();
    if (edge.bottom > innerHeight * 2 || edge.right > innerWidth * 2) return;
    asking = true;
    tell({ type: 'more', turn: windowTurn });
  };
  // A timer and not a frame callback, which a webview that isn't showing may never run.
  let checking = false;
  const checkSoon = () => {
    if (checking) return;
    checking = true;
    setTimeout(() => {
      checking = false;
      nearEnd();
    }, 100);
  };
  // Capture, so a page that scrolls inside a box of its own still counts.
  document.addEventListener('scroll', checkSoon, { capture: true, passive: true });
  window.addEventListener('resize', checkSoon, { passive: true });

  let showing = 0;
  const show = async ({ tree, css, images, theme, turn: given }) => {
    showing += 1;
    const turn = showing;
    windowTurn = typeof given === 'number' ? given : null;
    for (const address of addresses) URL.revokeObjectURL(address);
    addresses = [];
    setTheme(theme);
    const { root, pictures, refused, built } = build(tree, images && typeof images === 'object' ? images : {});
    pageStyle?.replaceSync(typeof css === 'string' ? css : '');
    document.body.replaceChildren(root);
    scrollTo(0, 0);
    drawn = built;
    asking = false;
    continuing = windowTurn === null ? null : document.querySelector('[data-continues]');
    const results = await Promise.allSettled(pictures.map(picture => picture.decode()));
    if (turn !== showing) return;
    const page = document.documentElement;
    tell({
      type: 'rendered',
      turn: windowTurn,
      noStyles: !canHoldStyles,
      elements: document.body.querySelectorAll('*').length,
      refused,
      pictures: results.filter(result => result.status === 'fulfilled').length,
      missingPictures: results.filter(result => result.status === 'rejected').length,
      hiddenSources: [...document.querySelectorAll('[data-item]')].filter(hidesSource).length
        + [...document.querySelectorAll('[data-note-widget]')].filter(hidesNoteBadge).length,
      scrollWidth: page.scrollWidth,
      clientWidth: page.clientWidth,
      scrollHeight: page.scrollHeight,
    });
    checkSoon();
  };

  /** More items for the list that keeps going, from the window, for the draw it was asked from and no other. */
  const append = ({ tree, turn, last }) => {
    if (windowTurn === null || turn !== windowTurn || !continuing?.isConnected) return;
    const { root, refused, built } = build(tree, {}, Math.max(0, MAX_ALL_NODES - drawn));
    drawn += built;
    const added = [...root.querySelectorAll('[data-item]')];
    continuing.append(root);
    if (last === true) continuing = null;
    tell({
      type: 'rendered',
      turn: windowTurn,
      added: true,
      noStyles: !canHoldStyles,
      elements: document.body.querySelectorAll('*').length,
      refused,
      hiddenSources: added.filter(hidesSource).length,
    });
    asking = false;
    checkSoon();
  };

  const scopesOf = item => [...document.querySelectorAll('[data-item]')].filter(scope => scope.getAttribute('data-item') === item);

  /** A picture that arrives after the page is up, or that couldn't be had. The page's layout gets told which. */
  const picture = ({ item, bytes }) => {
    for (const scope of scopesOf(item)) {
      for (const image of scope.querySelectorAll('img[data-picture]')) {
        if (isPicture(bytes)) {
          image.src = addressOf(bytes);
          image.addEventListener('error', () => {
            image.remove();
            scope.setAttribute('data-has-image', 'false');
          }, { once: true });
        } else {
          image.remove();
          scope.setAttribute('data-has-image', 'false');
        }
      }
    }
  };

  /** Read and saved marks change what a page can style, and move nothing. */
  const mark = ({ item, read, saved }) => {
    for (const scope of scopesOf(item)) {
      if (typeof read === 'boolean') {
        scope.setAttribute('data-read', String(read));
        for (const button of scope.querySelectorAll('button[data-action="read"]')) {
          button.setAttribute('aria-pressed', String(read));
          if (button.textContent === 'Mark read' || button.textContent === 'Read') button.textContent = read ? 'Read' : 'Mark read';
        }
      }
      if (typeof saved === 'boolean') {
        scope.setAttribute('data-saved', String(saved));
        for (const button of scope.querySelectorAll('button[data-action="save"]')) {
          button.setAttribute('aria-pressed', String(saved));
          if (button.textContent === 'Save' || button.textContent === 'Saved') button.textContent = saved ? 'Saved' : 'Save';
        }
      }
    }
  };

  window.addEventListener('message', event => {
    if (event.source !== parent || !event.data) return;
    const message = event.data;
    if (message.type === 'show') void show(message);
    else if (message.type === 'append') append(message);
    else if (message.type === 'picture') picture(message);
    else if (message.type === 'mark') mark(message);
    else if (message.type === 'theme') setTheme(message.theme);
  });

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const openNote = target.closest('[data-note-open]');
    if (openNote) {
      tell({ type: 'open_note', note: openNote.getAttribute('data-note-open') });
      return;
    }
    const openCited = target.closest('[data-open-item]');
    if (openCited) {
      tell({ type: 'open', item: openCited.getAttribute('data-open-item') });
      return;
    }
    const scope = target.closest('[data-item]');
    if (!scope) return;
    const item = scope.getAttribute('data-item');
    if (target.closest('[data-action="save"]')) tell({ type: 'save', item });
    else if (target.closest('[data-action="read"]')) tell({ type: 'read', item });
    else if (target.closest('[data-action="ask"]')) tell({ type: 'ask', item });
    else if (target.closest('[data-open]')) tell({ type: 'open', item });
  });

  document.addEventListener('keydown', event => {
    if (event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      if (COMMAND_KEYS.test(event.key)) {
        event.preventDefault();
        tell({ type: 'key', key: event.key, command: true });
      }
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Enter' && target?.matches('[data-open]')) {
      tell({ type: 'open', item: target.closest('[data-item]')?.getAttribute('data-item') });
      return;
    }
    if (KEYS.has(event.key)) {
      event.preventDefault();
      tell({ type: 'key', key: event.key, command: false });
    }
  });
})();
