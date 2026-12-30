// Reading mode. The shell runs this inside the page pane, in the page itself, after Readability.js and
// Readability-readerable.js, all in one function of their own, so nothing is left on the page's globals. It finds the
// article in the page as the person sees it, then puts the page aside and shows the article in a frame that runs no
// scripts, in the app's font, colors, and text size. Nothing from the page leaves the pane: the shell gets back one of
// the numbers below, and the app's window never sees the article.
//
// The page's own scripts run beside this and can change anything here, but all they can spoil is their own page, which
// they could anyway. They never reach the app.

/* exported fnReader */
/* global Readability, isProbablyReaderable */

// Every answer is one of these, returned as a literal and never as a value the page could have made, because the shell
// reads it as JSON and some values would not turn into JSON.
var READER_NONE = 0;
var READER_SHOWN = 1;
var READER_WAIT = 2;
var READER_HIDDEN = 3;

var READER_STATE = typeof Symbol === "function" ? Symbol.for("fn-internet.reader") : "__fnInternetReader";

// The same stacks as the window's fonts in ui/src/lib/palettes.ts and --sans and --mono in app.css. A test keeps them so.
var READER_FONTS = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Inter, Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif',
  serif: 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, Cambria, "Times New Roman", serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif',
  mono: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
};
var READER_MONO = READER_FONTS.mono;

// The frame may load pictures and nothing else, and has no scripts, forms, or plug-ins of its own.
var READER_POLICY = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
// A click on a link may take the whole pane to it, as a link on the page would. Nothing else.
var READER_SANDBOX = "allow-top-navigation-by-user-activation";

var READER_MAX_NODES = 40000;
var READER_MAX_WALK = 50000;
var READER_MAX_DEPTH = 80;
var READER_MIN_AUTO_CHARS = 500;
var READER_MIN_CHARS = 200;

// Dropped with everything inside them.
var READER_DROP = toSet("script style noscript iframe frame frameset object embed applet video audio source track canvas svg math form input button select option optgroup textarea template link meta base title head dialog portal slot nav aside footer menu map area");
// Kept as they are, with only the attributes allowed below. Anything else is unwrapped, keeping its words.
var READER_KEEP = toSet("p h1 h2 h3 h4 h5 h6 blockquote ul ol li pre code hr br figure figcaption img table thead tbody tfoot tr td th caption colgroup col dl dt dd a em i strong b u s del ins mark small sub sup abbr cite q time kbd var samp dfn div");
// Containers that still mean a block, so their words don't run together.
var READER_AS_DIV = toSet("section article main header details summary center address hgroup");
// Never shown on any page, yet they still mean something to Readability: the page's own data about the article, and
// the pictures behind a lazy or responsive one.
var READER_HIDDEN_ANYWAY = toSet("script style noscript template link meta title base source track param area map datalist rp head");

function toSet(words) {
  var set = Object.create(null);
  words.split(" ").forEach(function (word) { set[word] = true; });
  return set;
}

function fnReader(args) {
  try {
    if (!args || typeof args !== "object") return READER_NONE;
    if (args.action === "check") return showing() ? READER_SHOWN : READER_HIDDEN;
    if (args.action === "hide") {
      hide();
      return READER_HIDDEN;
    }
    if (args.action !== "show") return READER_NONE;
    if (!samePage(String(location.href), String(args.expected || ""))) return READER_WAIT;
    if (document.readyState === "loading") return READER_WAIT;
    var current = showing();
    var lookKey = JSON.stringify(args.look || {});
    if (current && current.lookKey === lookKey) return READER_SHOWN;
    // A new look draws the article found before, because the page is put aside and no longer shows what it hides.
    var article = current ? current.article : find(document.documentElement, args);
    if (!article) return READER_NONE;
    var built = readerDocument(article, args.look || {}, String(location.href));
    if (current) {
      current.frame.setAttribute("srcdoc", built);
      current.lookKey = lookKey;
      paintShell(current.ours, args.look);
      return READER_SHOWN;
    }
    show(built, article, args.look, lookKey);
    return READER_SHOWN;
  } catch (error) {
    return READER_NONE;
  }
}

/** The page without its fragment, so a page that moves to an anchor while it loads is still the same page. */
function samePage(a, b) {
  return a.split("#")[0] === b.split("#")[0];
}

function showing() {
  var state = document[READER_STATE];
  if (!state) return null;
  if (document.documentElement !== state.ours) {
    // The page replaced the whole document itself, so there's nothing left to put back.
    forget(state);
    return null;
  }
  return state;
}

function forget(state) {
  try { if (state.observer) state.observer.disconnect(); } catch (error) { /* The page may have broken it. */ }
  try { delete document[READER_STATE]; } catch (error) { /* As above. */ }
}

/** Finds the article in a copy of the page, so the page itself is left as it was. */
function find(root, args) {
  var auto = args.auto === true;
  var copy = document.implementation.createHTMLDocument("");
  copy.replaceChild(copy.importNode(root, true), copy.documentElement);
  try {
    leaveOutHidden(document.body, copy.body);
  } catch (error) {
    // Only a refinement. A page that broke it still gets its article, with what it hides.
  }
  // Readability resolves links and pictures against the copy's address, so give it the page's.
  var base = copy.createElement("base");
  base.setAttribute("href", String(document.baseURI || location.href));
  if (copy.head) copy.head.insertBefore(base, copy.head.firstChild);
  if (auto && !isProbablyReaderable(copy, { minContentLength: 140, minScore: 20 })) return null;
  var article = new Readability(copy, {
    charThreshold: auto ? READER_MIN_AUTO_CHARS : READER_MIN_CHARS,
    // Past this a page is too big to read here, and gets no reading mode rather than a long wait.
    maxElemsToParse: 100000,
    serializer: function (element) { return element; },
  }).parse();
  if (!article || !article.content) return null;
  var words = String(article.textContent || "").replace(/\s+/g, " ").trim();
  if (words.length < (auto ? READER_MIN_AUTO_CHARS : READER_MIN_CHARS)) return null;
  return article;
}

/**
 * Takes out of the copy what the page itself keeps out of sight, such as a closed author card, a sign-up box, or a
 * pop-up, as a reader that works on the page as it's seen would. Readability can't tell by itself, because the copy has
 * no styles. The copy is the same tree as the page, so the two are walked side by side.
 */
function leaveOutHidden(live, copied) {
  if (!live || !copied || typeof window.getComputedStyle !== "function") return;
  // A page that hides itself until a script shows it would have nothing left.
  if (hiddenNow(document.documentElement) || hiddenNow(live)) return;
  var out = [];
  var pairs = [[live, copied]];
  var seen = 0;
  while (pairs.length && seen < READER_MAX_WALK) {
    var pair = pairs.pop();
    var from = pair[0].children;
    var to = pair[1].children;
    if (!from || !to || from.length !== to.length) continue;
    for (var i = 0; i < from.length && seen < READER_MAX_WALK; i++, seen++) {
      var name = String(from[i].localName || "").toLowerCase();
      if (READER_HIDDEN_ANYWAY[name]) continue;
      if (hiddenNow(from[i])) out.push(to[i]);
      else pairs.push([from[i], to[i]]);
    }
  }
  out.forEach(function (element) {
    if (element.parentNode) element.parentNode.removeChild(element);
  });
}

function hiddenNow(element) {
  var style = window.getComputedStyle(element);
  return Boolean(style) && style.display === "none";
}

/** The frame's whole document, as markup the frame is given and never runs. */
function readerDocument(article, look, pageUrl) {
  var out = document.implementation.createHTMLDocument("");
  var html = out.documentElement;
  var lang = cleanLang(article.lang);
  if (lang) html.setAttribute("lang", lang);
  if (article.dir === "rtl" || article.dir === "ltr") html.setAttribute("dir", article.dir);
  var head = out.head;
  var charset = out.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  head.appendChild(charset);
  var policy = out.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", READER_POLICY);
  head.appendChild(policy);
  var style = out.createElement("style");
  style.textContent = readerStyle(look);
  head.appendChild(style);
  var site = text(article.siteName, 120) || hostOf(pageUrl);
  var title = withoutSite(text(article.title, 300), site) || hostOf(pageUrl);
  var titleElement = out.createElement("title");
  titleElement.textContent = title;
  head.appendChild(titleElement);

  var main = out.createElement("main");
  var header = out.createElement("header");
  if (site) header.appendChild(paragraph(out, "site", site));
  var heading = out.createElement("h1");
  heading.textContent = title;
  header.appendChild(heading);
  var details = [text(article.byline, 200), dateText(article.publishedTime)].filter(Boolean);
  if (details.length) header.appendChild(paragraph(out, "byline", details.join(" · ")));
  main.appendChild(header);

  var body = out.createElement("div");
  body.className = "article";
  var budget = { nodes: READER_MAX_NODES, images: 0 };
  copyChildren(article.content, body, out, pageUrl, budget, 0);
  main.appendChild(body);
  out.body.appendChild(main);
  return "<!DOCTYPE html>" + html.outerHTML;
}

function paragraph(out, className, words) {
  var element = out.createElement("p");
  element.className = className;
  element.textContent = words;
  return element;
}

function text(value, limit) {
  if (typeof value !== "string") return "";
  var cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned.length > limit ? cleaned.slice(0, limit).trim() + "…" : cleaned;
}

/** A page's title often ends with the site's name, which reading mode already shows above it. */
function withoutSite(title, site) {
  if (!site || title.length <= site.length + 3) return title;
  var lowerTitle = title.toLowerCase();
  var lowerSite = site.toLowerCase();
  var marks = [" | ", " - ", " – ", " — ", " · ", " : "];
  for (var index = 0; index < marks.length; index += 1) {
    var tail = marks[index] + lowerSite;
    if (lowerTitle.slice(-tail.length) === tail) return title.slice(0, title.length - tail.length).trim();
  }
  return title;
}

function cleanLang(value) {
  return typeof value === "string" && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8}){0,3}$/.test(value) ? value : "";
}

function hostOf(address) {
  try { return new URL(address).hostname.replace(/^www\./, ""); } catch (error) { return ""; }
}

function dateText(value) {
  if (typeof value !== "string" || !value) return "";
  var when = new Date(value);
  if (isNaN(when.getTime())) return "";
  try {
    return when.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  } catch (error) {
    return "";
  }
}

/** Copies only what reading needs: words, the elements above, links, and pictures. */
function copyChildren(from, to, out, pageUrl, budget, depth) {
  for (var node = from.firstChild; node; node = node.nextSibling) {
    if (budget.nodes <= 0) return;
    budget.nodes -= 1;
    if (node.nodeType === 3) {
      to.appendChild(out.createTextNode(node.nodeValue || ""));
      continue;
    }
    if (node.nodeType !== 1) continue;
    var name = String(node.localName || "").toLowerCase();
    if (READER_DROP[name]) continue;
    if (depth >= READER_MAX_DEPTH) {
      to.appendChild(out.createTextNode(node.textContent || ""));
      continue;
    }
    if (name === "img") {
      var picture = image(node, out, pageUrl, budget);
      if (picture) to.appendChild(picture);
      continue;
    }
    if (name === "picture") {
      var inner = node.querySelector("img");
      var chosen = inner ? image(inner, out, pageUrl, budget) : null;
      if (chosen) to.appendChild(chosen);
      continue;
    }
    var tag = READER_KEEP[name] ? name : READER_AS_DIV[name] ? "div" : null;
    if (!tag) {
      copyChildren(node, to, out, pageUrl, budget, depth + 1);
      continue;
    }
    // The article's own headings sit under its title.
    if (tag === "h1") tag = "h2";
    var element = out.createElement(tag);
    attributes(node, element, tag, pageUrl);
    copyChildren(node, element, out, pageUrl, budget, depth + 1);
    if (tag === "div" && !element.firstChild) continue;
    to.appendChild(element);
  }
}

function attributes(from, to, tag, pageUrl) {
  var id = from.getAttribute("id");
  // Readability names its own wrappers; footnotes need the page's.
  if (id && /^[A-Za-z0-9_:.\-]{1,100}$/.test(id) && !/^readability-/.test(id)) to.setAttribute("id", id);
  var dir = from.getAttribute("dir");
  if (dir === "rtl" || dir === "ltr") to.setAttribute("dir", dir);
  var lang = cleanLang(from.getAttribute("lang"));
  if (lang) to.setAttribute("lang", lang);
  if (tag === "a") {
    var link = address(from.getAttribute("href"), pageUrl);
    if (link && samePage(link, pageUrl) && link.indexOf("#") >= 0) {
      // A footnote or a heading on the same page moves within the frame.
      to.setAttribute("href", "#" + link.split("#").slice(1).join("#"));
    } else if (link) {
      to.setAttribute("href", link);
      to.setAttribute("target", "_top");
    }
  } else if (tag === "td" || tag === "th") {
    number(from, to, "colspan");
    number(from, to, "rowspan");
  } else if (tag === "ol") {
    number(from, to, "start");
  } else if (tag === "abbr") {
    var title = text(from.getAttribute("title"), 200);
    if (title) to.setAttribute("title", title);
  }
}

function number(from, to, name) {
  var value = from.getAttribute(name);
  if (value && /^\d{1,4}$/.test(value)) to.setAttribute(name, value);
}

/** A web address for a link or a picture, or nothing. */
function address(value, base) {
  if (typeof value !== "string") return "";
  var trimmed = value.trim();
  if (!trimmed || trimmed.length > 4000) return "";
  try {
    var url = new URL(trimmed, base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch (error) {
    return "";
  }
}

function pictureAddress(value, base) {
  if (typeof value === "string" && /^data:image\/(?:png|gif|jpeg|webp|avif);base64,[A-Za-z0-9+\/=\s]+$/.test(value) && value.length < 400000) return value;
  return address(value, base);
}

function image(from, out, pageUrl, budget) {
  var src = pictureAddress(from.getAttribute("src"), pageUrl);
  var candidates = [];
  var srcset = from.getAttribute("srcset");
  if (srcset && srcset.length < 8000) {
    srcset.split(/,\s+/).forEach(function (candidate) {
      var parts = candidate.trim().split(/\s+/);
      var url = address(parts[0], pageUrl);
      var size = parts[1] && /^\d{1,5}(?:\.\d+)?[wx]$/.test(parts[1]) ? parts[1] : "";
      if (url && candidates.length < 12) candidates.push(size ? url + " " + size : url);
    });
  }
  if (!src && !candidates.length) return null;
  var element = out.createElement("img");
  if (src) element.setAttribute("src", src);
  if (candidates.length) element.setAttribute("srcset", candidates.join(", "));
  var alt = text(from.getAttribute("alt"), 500);
  element.setAttribute("alt", alt);
  var width = from.getAttribute("width");
  var height = from.getAttribute("height");
  if (width && height && /^\d{1,5}$/.test(width) && /^\d{1,5}$/.test(height)) {
    element.setAttribute("width", width);
    element.setAttribute("height", height);
  }
  budget.images += 1;
  if (budget.images > 2) element.setAttribute("loading", "lazy");
  element.setAttribute("decoding", "async");
  return element;
}

function color(value, fallback) {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

function readerStyle(look) {
  var dark = look.dark === true;
  var background = color(look.background, dark ? "#1a1a1a" : "#ffffff");
  var ink = color(look.text, dark ? "#ececec" : "#0d0d0d");
  var muted = color(look.muted, dark ? "#a3a3a3" : "#5d5d5d");
  var link = color(look.link, dark ? "#6aa6ff" : "#1a6ce0");
  var sunk = color(look.sunk, dark ? "#101010" : "#f2f2f2");
  var font = READER_FONTS[look.font] || READER_FONTS.system;
  var size = typeof look.size === "number" && look.size >= 50 && look.size <= 300 ? look.size : 100;
  var px = Math.round(1.8 * size) / 10;
  return [
    ":root{color-scheme:" + (dark ? "dark" : "light") + ";background:" + background + "}",
    "html{-webkit-text-size-adjust:100%;text-size-adjust:100%}",
    "body{margin:0;padding:48px 28px 96px;background:" + background + ";color:" + ink + ";font-family:" + font + ";font-size:" + px + "px;line-height:1.65;overflow-wrap:break-word}",
    "main{max-width:38em;margin:0 auto}",
    "header{margin-bottom:2em}",
    ".site{margin:0 0 .6em;color:" + muted + ";font-size:.8em;letter-spacing:.02em}",
    "h1{margin:0;font-size:1.85em;line-height:1.2;font-weight:700}",
    ".byline{margin:.8em 0 0;color:" + muted + ";font-size:.85em}",
    "h2,h3,h4,h5,h6{line-height:1.3;margin:1.6em 0 .5em}",
    "h2{font-size:1.35em}h3{font-size:1.15em}h4,h5,h6{font-size:1em}",
    "p,ul,ol,dl,blockquote,pre,table,figure{margin:0 0 1.1em}",
    "a{color:" + link + ";text-decoration-thickness:1px;text-underline-offset:.15em}",
    "img{display:block;max-width:100%;height:auto;margin:1.4em auto;border-radius:6px}",
    "figure{margin:1.6em 0}figure img{margin:0 auto .5em}",
    "figcaption{color:" + muted + ";font-size:.82em;line-height:1.45}",
    "blockquote{margin-left:0;padding-left:1em;border-left:3px solid " + muted + ";color:" + muted + "}",
    "pre{overflow:auto;padding:.8em 1em;border-radius:6px;background:" + sunk + ";font-size:.82em;line-height:1.5}",
    "code,kbd,samp{font-family:" + READER_MONO + ";font-size:.88em}pre code{font-size:1em}",
    "hr{border:0;border-top:1px solid " + muted + ";opacity:.4;margin:2em 0}",
    "table{display:block;overflow:auto;border-collapse:collapse;font-size:.9em}",
    "td,th{padding:.35em .6em;border:1px solid " + muted + ";text-align:left;vertical-align:top}",
    "li{margin:.25em 0}",
    "::selection{background:" + link + ";color:" + background + "}",
    "@media (max-width:520px){body{padding:28px 18px 72px}}",
  ].join("\n");
}

/** What shows around the frame, so nothing flashes between the page and the article. */
function paintShell(root, look) {
  var dark = look && look.dark === true;
  var background = color(look && look.background, dark ? "#1a1a1a" : "#ffffff");
  root.setAttribute("style", "margin:0;padding:0;overflow:hidden;background:" + background + ";color-scheme:" + (dark ? "dark" : "light"));
}

/** Puts the page aside, whole, and shows the article in its place. */
function show(built, article, look, lookKey) {
  var original = document.documentElement;
  var ours = document.createElement("html");
  var head = document.createElement("head");
  var title = document.createElement("title");
  // The pane's bar keeps showing the page's own title.
  title.textContent = document.title;
  head.appendChild(title);
  var body = document.createElement("body");
  body.setAttribute("style", "margin:0;padding:0;overflow:hidden");
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", READER_SANDBOX);
  frame.setAttribute("title", "Reading mode");
  // Inline and important, so no style the page manages to add can move it or hide it.
  frame.setAttribute("style", ["position:fixed", "top:0", "left:0", "width:100%", "height:100%", "margin:0", "padding:0", "border:0", "display:block", "visibility:visible", "opacity:1", "transform:none", "z-index:2147483647", "background:transparent"].join(" !important;") + " !important");
  frame.setAttribute("srcdoc", built);
  body.appendChild(frame);
  ours.appendChild(head);
  ours.appendChild(body);
  paintShell(ours, look);
  var state = { original: original, ours: ours, frame: frame, article: article, lookKey: lookKey, x: window.scrollX, y: window.scrollY, observer: null };
  document.replaceChild(ours, original);
  Object.defineProperty(document, READER_STATE, { value: state, configurable: true, enumerable: false, writable: true });
  // Whatever the page's scripts add after this stays out of sight. A page that broke MutationObserver still gets the
  // article, without that.
  try {
    state.observer = new MutationObserver(function () {
      [ours, head, body].forEach(function (parent) {
        for (var child = parent.firstChild; child; ) {
          var next = child.nextSibling;
          if (child !== head && child !== body && child !== frame && child !== title) parent.removeChild(child);
          child = next;
        }
      });
    });
    [ours, head, body].forEach(function (parent) { state.observer.observe(parent, { childList: true }); });
  } catch (error) {
    state.observer = null;
  }
  frame.addEventListener("load", function () {
    try { frame.focus(); } catch (error) { /* Only a convenience. */ }
  });
}

/** Puts the page back as it was, where it was. */
function hide() {
  var state = showing();
  if (!state) return;
  forget(state);
  document.replaceChild(state.original, state.ours);
  try { window.scrollTo(state.x, state.y); } catch (error) { /* Only a convenience. */ }
}
