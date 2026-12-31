// Reading mode. The shell runs this inside the page pane, in the page itself, after Readability.js and
// Readability-readerable.js, all in one function of their own, so nothing is left on the page's globals. It finds the
// article in a copy of the page as the person sees it and answers with a document of its own for the article, in the
// app's font, colors, and text size. The page itself is never changed: a site that watches its own page, such as one
// that looks for missing ads, finds it as it was. The shell shows the document in a view of its own beside the page,
// which runs no scripts and is never handed to the app's window, the core, or a model.
//
// It answers with the article's words too, as plain text, which the shell keeps beside the document and reads aloud
// itself with the computer's own voices when the person presses Listen. That text never leaves the shell either.
//
// The page's own scripts run beside this and can change anything here, but all they can spoil is what reading mode
// shows, or says, of their own page, which they could anyway. The view the shell puts it in runs no scripts whatever it
// holds.

/* exported fnReader */
/* global Readability, isProbablyReaderable */

// The answer is one of these, returned as a literal, or the article as one string: its words to read aloud, a NUL, and
// its document. The shell reads it as JSON, and some values the page could make would not turn into JSON.
var READER_NONE = 0;
var READER_WAIT = 2;
// The page puts something in front of its article, such as a request to allow ads or accept cookies, or a sign-in.
// Reading mode never gets around that: the page stays as it is, and the person can answer it there.
var READER_ASKS = 4;

// The same stacks as the window's fonts in ui/src/lib/palettes.ts and --sans and --mono in app.css. A test keeps them so.
var READER_FONTS = {
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Inter, Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif',
  serif: 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, Cambria, "Times New Roman", serif',
  rounded: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif',
  mono: 'ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace',
};
var READER_MONO = READER_FONTS.mono;

// The view may load pictures and nothing else, and has no scripts, forms, or plug-ins. The shell sends the same policy
// as a header, which nothing here can change; this copy is for the document on its own.
var READER_POLICY = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

var READER_MAX_NODES = 40000;
var READER_MAX_DEPTH = 80;
var READER_MAX_WALK = 50000;
var READER_MAX_CHARS = 8000000;
var READER_MIN_AUTO_CHARS = 500;
var READER_MIN_CHARS = 200;
// The most of an article's words that reading mode reads aloud: a long one, around fifty thousand words.
var READER_MAX_SPOKEN = 300000;

// Dropped with everything inside them.
var READER_DROP = toSet("script style noscript iframe frame frameset object embed applet video audio source track canvas svg math form input button select option optgroup textarea template link meta base title head dialog portal slot nav aside footer menu map area");
// Kept as they are, with only the attributes allowed below. Anything else is unwrapped, keeping its words.
var READER_KEEP = toSet("p h1 h2 h3 h4 h5 h6 blockquote ul ol li pre code hr br figure figcaption img table thead tbody tfoot tr td th caption colgroup col dl dt dd a em i strong b u s del ins mark small sub sup abbr cite q time kbd var samp dfn div");
// Containers that still mean a block, so their words don't run together.
var READER_AS_DIV = toSet("section article main header details summary center address hgroup");
// Never shown on any page, yet they still mean something to Readability: the page's own data about the article, and
// the pictures behind a lazy or responsive one.
var READER_HIDDEN_ANYWAY = toSet("script style noscript template link meta title base source track param area map datalist rp head");
// Read aloud as part of the line around them. Anything else starts a line of its own.
var READER_INLINE = toSet("a em i strong b u s del ins mark small sub sup abbr cite q time kbd var samp dfn code span");
// Never read aloud: code, pictures, and what's said under them.
var READER_UNSPOKEN = toSet("pre img figcaption");

function toSet(words) {
  var set = Object.create(null);
  words.split(" ").forEach(function (word) { set[word] = true; });
  return set;
}

function fnReader(args) {
  try {
    if (!args || typeof args !== "object" || args.action !== "read") return READER_NONE;
    if (!samePage(String(location.href), String(args.expected || ""))) return READER_WAIT;
    if (document.readyState === "loading") return READER_WAIT;
    if (somethingInFront()) return READER_ASKS;
    var article = find(document.documentElement, args);
    if (!article) return asksForAds() ? READER_ASKS : READER_NONE;
    var built = readerDocument(article, args.look || {}, String(location.href));
    if (!built || typeof built.document !== "string" || built.document.length > READER_MAX_CHARS) return READER_NONE;
    return wellFormed(built.spoken, READER_MAX_SPOKEN) + "\u0000" + wellFormed(built.document, READER_MAX_CHARS);
  } catch (error) {
    return READER_NONE;
  }
}

/**
 * Text that can always be written as JSON, which text with half of a surrogate pair can't be, and that holds no NUL,
 * which marks where the words end and the document starts. Made with nothing but the language itself, because the page
 * may have replaced any function this could call, and its answer reaches the shell.
 */
function wellFormed(value, limit) {
  if (typeof value !== "string") return "";
  var most = typeof limit === "number" ? limit : value.length;
  var out = "";
  for (var index = 0; index < value.length && index < most; index += 1) {
    var unit = value[index];
    if (unit === "\u0000") {
      continue;
    } else if (unit < "\uD800" || unit > "\uDFFF") {
      out += unit;
    } else if (unit <= "\uDBFF" && index + 1 < value.length && value[index + 1] >= "\uDC00" && value[index + 1] <= "\uDFFF") {
      out += unit + value[index + 1];
      index += 1;
    } else {
      out += "\uFFFD";
    }
  }
  return out;
}

/**
 * Whether the page covers the middle of the window with a box of its own that stays put, as a request to allow ads,
 * a cookie question, or a paywall does. A page laid out in such a box with the article in it holds far more words.
 */
function somethingInFront() {
  var width = window.innerWidth;
  var height = window.innerHeight;
  if (!width || !height || typeof document.elementFromPoint !== "function") return false;
  var points = [[0.5, 0.5], [0.5, 0.3], [0.5, 0.7]];
  for (var index = 0; index < points.length; index += 1) {
    var node = document.elementFromPoint(width * points[index][0], height * points[index][1]);
    for (var depth = 0; node && node !== document.body && node !== document.documentElement && depth < 40; depth += 1) {
      var style = window.getComputedStyle(node);
      if (style && style.position === "fixed") {
        var box = node.getBoundingClientRect();
        var words = String(node.innerText || "").length;
        if (box.width >= width * 0.4 && box.height >= height * 0.4 && style.visibility !== "hidden" && Number(style.opacity) > 0.1 && words < 2000) return true;
        break;
      }
      node = node.parentElement;
    }
  }
  return false;
}

/** A page that has put a request to allow ads in place of its article. */
function asksForAds() {
  var words = document.body ? String(document.body.innerText || "") : "";
  if (words.length > 3000) return false;
  return /\b(?:allow(?:ing)?|enabl(?:e|ing)|whitelist(?:ing)?|turn(?:ing)? off|disabl(?:e|ing)|paus(?:e|ing))\b[^.]{0,40}\bad(?:s\b|vert|.?block)|\bad.?block(?:er|ing)?s?\b[^.]{0,30}\b(?:detected|on|enabled|in use)\b|\busing an? ad.?block/i.test(words);
}

/** The page without its fragment, so a page that moves to an anchor while it loads is still the same page. */
function samePage(a, b) {
  return a.split("#")[0] === b.split("#")[0];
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

/** Reading mode's whole document, as markup for a view that runs no scripts, and its words to read aloud. */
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
  return { document: "<!DOCTYPE html>" + html.outerHTML, spoken: spokenText(title, body) };
}

/**
 * The article's words as it's read aloud: its title, then one line for each paragraph, heading, list item, or cell, from
 * reading mode's own copy. The shell splits long lines and reads them one by one.
 */
function spokenText(title, body) {
  var lines = [];
  var line = { words: "", total: 0 };
  if (title) lines.push(title);
  spokenLines(body, lines, line, 0);
  endLine(lines, line);
  return lines.join("\n");
}

function spokenLines(from, lines, line, depth) {
  for (var node = from.firstChild; node; node = node.nextSibling) {
    if (line.total > READER_MAX_SPOKEN) return;
    if (node.nodeType === 3) {
      line.words += node.nodeValue || "";
      continue;
    }
    if (node.nodeType !== 1) continue;
    var name = String(node.localName || "").toLowerCase();
    if (READER_UNSPOKEN[name] || name === "br" || name === "hr") {
      endLine(lines, line);
      continue;
    }
    var inline = READER_INLINE[name] === true;
    if (!inline) endLine(lines, line);
    if (depth < READER_MAX_DEPTH) spokenLines(node, lines, line, depth + 1);
    if (!inline) endLine(lines, line);
  }
}

function endLine(lines, line) {
  var words = String(line.words).replace(/\s+/g, " ").trim();
  line.words = "";
  if (!words) return;
  lines.push(words);
  line.total += words.length + 1;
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
      // A footnote or a heading on the same page moves within reading mode.
      to.setAttribute("href", "#" + link.split("#").slice(1).join("#"));
    } else if (link) {
      // The shell takes the page itself there, as a click on the page would.
      to.setAttribute("href", link);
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
