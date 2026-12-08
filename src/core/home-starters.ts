// The themes: hand-written pages, so Home works with no agent, no CLI, and no model. A person picks one in Settings or on
// Home, and can then have the agent remix it. They follow Appearance through the
// data-theme the frame's script sets, and they hold no item's words, only where they go.

const THEME = `
:root{--bg:#fff;--text:#111;--muted:#6b6b6b;--faint:#9a9a9a;--line:rgba(0,0,0,.12);--accent:#b3261e;--chip:rgba(0,0,0,.05);color-scheme:light}
:root[data-theme=dark]{--bg:#161616;--text:#f0f0f0;--muted:#a6a6a6;--faint:#7c7c7c;--line:rgba(255,255,255,.14);--accent:#ff8a7a;--chip:rgba(255,255,255,.08);color-scheme:dark}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
body{margin:0}
h1,h2,h3,p{margin:0}
img{display:block;width:100%;object-fit:cover;background:var(--chip)}
[data-open]{cursor:pointer;outline-offset:3px}
button{font:500 12px/1 'Instrument Sans',sans-serif;color:var(--muted);background:none;border:1px solid var(--line);border-radius:999px;padding:6px 11px;cursor:pointer}
button:hover{color:var(--text);border-color:var(--text)}
button[aria-pressed=true]{color:var(--bg);background:var(--text);border-color:var(--text)}
[data-read=true] [data-field=title]{color:var(--muted)}
[data-sensitive]{display:grid;place-items:center;min-height:90px;font:500 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);background:var(--chip)}
`;

const FRONT = `<main class="page">
  <article class="lead" data-slot="lead" data-open>
    <img data-field="image" alt="">
    <div class="lead-words">
      <p class="meta"><span data-field="source"></span><span data-field="age"></span></p>
      <h1 data-field="title"></h1>
      <p class="dek" data-field="summary"></p>
      <button data-action="save">Save</button>
    </div>
  </article>
  <section class="second">
    <article data-slot="second-a" data-open><img data-field="image" alt=""><p class="meta"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p></article>
    <article data-slot="second-b" data-open><img data-field="image" alt=""><p class="meta"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p></article>
    <article data-slot="second-c" data-open><img data-field="image" alt=""><p class="meta"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p></article>
  </section>
  <section class="rest" data-list="today" data-limit="16" data-more><template>
    <article data-open><p class="meta"><span data-field="source"></span><span data-field="age"></span></p><h3 data-field="title"></h3></article>
  </template></section>
</main>
<style>${THEME}
.page{max-width:1240px;margin:0 auto;padding:30px clamp(18px,4vw,44px) 56px;font-family:'Instrument Sans',sans-serif}
.meta{display:flex;gap:9px;font:500 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);margin-bottom:9px}
.meta [data-field=source]{color:var(--accent);font-weight:600}
.lead{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:clamp(20px,3vw,40px);align-items:start;padding-bottom:30px;border-bottom:2px solid var(--text)}
.lead[data-has-image=false]{grid-template-columns:minmax(0,1fr)}
.lead img{aspect-ratio:4/3;border-radius:4px}
.lead [data-sensitive]{aspect-ratio:4/3}
.lead h1{font:600 clamp(32px,4.6vw,62px)/1.04 Newsreader,serif;letter-spacing:-.018em;text-wrap:balance}
.lead h1[data-long=true]{font-size:clamp(22px,2.7vw,34px);line-height:1.2;letter-spacing:-.006em}
.lead[data-has-image=false] h1{max-width:21ch}
.lead[data-has-image=false] h1[data-long=true]{max-width:52ch}
.lead .dek{font:400 clamp(15px,1.3vw,18px)/1.5 'Source Serif 4',serif;color:var(--muted);margin:14px 0 18px;max-width:62ch;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden}
.lead button{margin-top:4px}
.second{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(18px,2.4vw,32px);padding:26px 0;border-bottom:1px solid var(--line)}
.second img{aspect-ratio:16/9;border-radius:3px;margin-bottom:12px}
.second [data-sensitive]{aspect-ratio:16/9;margin-bottom:12px}
.second h2{font:600 clamp(18px,1.7vw,23px)/1.2 Newsreader,serif;letter-spacing:-.006em}
.second h2[data-long=true]{font-size:16px;line-height:1.35;font-weight:500}
.second .dek{font:400 14px/1.45 'Source Serif 4',serif;color:var(--muted);margin-top:8px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.rest{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px clamp(18px,2.4vw,32px);padding-top:26px}
.rest h3{font:500 15px/1.32 'Instrument Sans',sans-serif;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:5;overflow:hidden}
.rest [data-kind=post] h3{font:400 14px/1.42 'Source Serif 4',serif}
@media (max-width:980px){.rest{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:760px){.lead{grid-template-columns:minmax(0,1fr)}.second{grid-template-columns:minmax(0,1fr)}}
@media (max-width:480px){.rest{grid-template-columns:minmax(0,1fr)}}
</style>`;

const SCHEDULE = `<main class="board">
  <section class="rows" data-list="today" data-limit="20" data-more><template>
    <article class="row" data-open>
      <span class="age" data-field="age"></span>
      <span class="kind" data-field="kind"></span>
      <div class="words"><h2 data-field="title"></h2><p class="source" data-field="source"></p></div>
      <button data-action="save">Save</button>
    </article>
  </template></section>
</main>
<style>${THEME}
.board{max-width:1100px;margin:0 auto;padding:26px clamp(16px,4vw,44px) 56px}
.row{display:grid;grid-template-columns:58px 72px minmax(0,1fr) auto;gap:clamp(10px,2vw,22px);align-items:baseline;padding:14px 0;border-bottom:1px solid var(--line)}
.row:first-child{border-top:2px solid var(--text)}
.row:last-child{border-bottom:2px solid var(--text)}
.age{font:500 13px/1.3 'JetBrains Mono',monospace;color:var(--accent);text-align:right}
.kind{font:500 11px/1.3 'JetBrains Mono',monospace;letter-spacing:.04em;text-transform:uppercase;color:var(--faint)}
.row h2{font:600 clamp(16px,1.6vw,19px)/1.28 Archivo,sans-serif;letter-spacing:-.005em;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.row[data-kind=post] h2{font:400 15px/1.42 'Source Serif 4',serif;letter-spacing:0}
.source{font:400 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);margin-top:4px}
.row button{opacity:0}
.row:hover button,.row button:focus,.row button[aria-pressed=true]{opacity:1}
@media (max-width:620px){.row{grid-template-columns:44px minmax(0,1fr) auto}.kind{display:none}.row button{opacity:1}}
</style>`;

const section = (title: string, list: string, limit: number) => `<section class="section" data-list="${list}" data-limit="${limit}" data-live><h2>${title}</h2><template>
    <article data-open><img data-field="image" alt=""><div><h3 data-field="title"></h3><p class="meta"><span data-field="source"></span><span data-field="age"></span></p></div></article>
  </template></section>`;

const SECTIONS_NAMES: readonly (readonly [string, string, number])[] = [['Websites', 'latest:rss', 10], ['Video', 'latest:youtube', 6], ['Podcasts', 'latest:podcast', 6], ['X', 'latest:x', 6], ['Bluesky', 'latest:bluesky', 6], ['Mastodon', 'latest:mastodon', 6]];

const SECTIONS = `<main class="sections">
  ${SECTIONS_NAMES.map(([title, list, limit]) => section(title, list, limit)).join('\n  ')}
</main>
<style>${THEME}
.sections{max-width:1400px;margin:0 auto;padding:26px clamp(16px,3vw,36px) 56px;columns:3 300px;column-gap:clamp(20px,3vw,40px)}
.section{break-inside:avoid;margin-bottom:34px}
.section h2{font:700 12px/1 Archivo,sans-serif;letter-spacing:.07em;text-transform:uppercase;padding-bottom:9px;border-bottom:2px solid var(--text)}
.section article{display:grid;grid-template-columns:minmax(0,1fr);gap:0;padding:12px 0;border-bottom:1px solid var(--line)}
.section article[data-has-image=true]{grid-template-columns:64px minmax(0,1fr);gap:12px}
.section img,.section [data-sensitive]{width:64px;height:64px;min-height:0;border-radius:3px;font-size:9px;text-align:center}
.section h3{font:600 15px/1.3 'Source Serif 4',serif;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.section [data-kind=post] h3{font-weight:400}
.meta{display:flex;gap:8px;font:400 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);margin-top:5px}
</style>`;

// Each theme below has its own colors, for light and dark, and shares the rest of the base.
const palette = (light: string, dark: string) => `
:root{${light};color-scheme:light}
:root[data-theme=dark]{${dark};color-scheme:dark}`;

const BASE = `
*{box-sizing:border-box}
html{background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
body{margin:0}
h1,h2,h3,p,ol{margin:0;padding:0}
img{display:block;width:100%;object-fit:cover;background:var(--chip)}
[data-open]{cursor:pointer;outline-offset:3px}
button{font:500 12px/1 'Instrument Sans',sans-serif;color:var(--muted);background:none;border:1px solid var(--line);border-radius:999px;padding:6px 11px;cursor:pointer}
button:hover{color:var(--text);border-color:var(--text)}
button[aria-pressed=true]{color:var(--bg);background:var(--text);border-color:var(--text)}
[data-read=true] [data-field=title]{color:var(--muted)}
[data-sensitive]{display:grid;place-items:center;min-height:90px;font:500 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);background:var(--chip)}
`;

const NEWSPAPER = `<main class="paper">
  <div class="fold">
    <article class="lead" data-slot="lead" data-open>
      <p class="byline"><span data-field="source"></span><span data-field="age"></span></p>
      <h1 data-field="title"></h1>
      <img data-field="image" alt="">
      <p class="dek" data-field="summary"></p>
    </article>
    <aside class="briefs" data-list="today" data-limit="6"><h2>In brief</h2><template>
      <article data-open><h3 data-field="title"></h3><p class="byline"><span data-field="source"></span><span data-field="age"></span></p></article>
    </template></aside>
  </div>
  <section class="columns" data-list="today" data-limit="12"><template>
    <article data-open><p class="byline"><span data-field="source"></span><span data-field="age"></span></p><h3 data-field="title"></h3><p class="dek" data-field="summary"></p></article>
  </template></section>
  <section class="columns further" data-list="today" data-limit="8" data-more><template>
    <article data-open><p class="byline"><span data-field="source"></span><span data-field="age"></span></p><h3 data-field="title"></h3><p class="dek" data-field="summary"></p></article>
  </template></section>
</main>
<style>${palette(
  '--bg:#f4efe4;--text:#1b1914;--muted:#5f584c;--faint:#8b8374;--line:rgba(27,25,20,.2);--accent:#9b2416;--chip:rgba(27,25,20,.06)',
  '--bg:#191714;--text:#ece5d6;--muted:#aaa291;--faint:#7f7868;--line:rgba(236,229,214,.17);--accent:#e48b77;--chip:rgba(236,229,214,.07)',
)}${BASE}
.paper{max-width:1280px;margin:0 auto;padding:28px clamp(18px,4vw,48px) 64px;font-family:'Source Serif 4',serif}
.byline{display:flex;flex-wrap:wrap;gap:8px;font:600 10.5px/1.3 Archivo,sans-serif;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:8px}
.byline [data-field=source]{color:var(--accent)}
.fold{display:grid;grid-template-columns:minmax(0,2.3fr) minmax(0,1fr);border-top:5px double var(--text);border-bottom:1px solid var(--text)}
.lead{padding:24px 30px 28px 0;border-right:1px solid var(--line)}
.lead h1{font:800 clamp(34px,5.2vw,72px)/.97 Fraunces,serif;letter-spacing:-.025em;text-wrap:balance}
.lead h1[data-long=true]{font-size:clamp(24px,2.8vw,38px);line-height:1.12;letter-spacing:-.01em}
.lead img{aspect-ratio:3/2;margin:20px 0 16px;filter:saturate(.8) contrast(1.04)}
.lead [data-sensitive]{aspect-ratio:3/2;margin:20px 0 16px}
.lead .dek{columns:2 220px;column-gap:26px;font:400 16px/1.58 'Source Serif 4',serif;text-align:justify;hyphens:auto;margin-top:16px}
.briefs{padding:24px 0 24px 26px}
.briefs h2{font:700 11px/1 Archivo,sans-serif;letter-spacing:.16em;text-transform:uppercase;padding-bottom:9px;border-bottom:1px solid var(--text);margin-bottom:4px}
.briefs article{padding:14px 0;border-bottom:1px solid var(--line)}
.briefs article:last-child{border-bottom:0}
.briefs h3{font:600 17px/1.24 Newsreader,serif;margin-bottom:6px}
.briefs .byline{margin:0}
.columns{columns:4 230px;column-gap:30px;column-rule:1px solid var(--line);padding-top:26px}
.columns article{break-inside:avoid;padding-bottom:18px;margin-bottom:18px;border-bottom:1px solid var(--line)}
.columns h3{font:700 21px/1.12 Fraunces,serif;letter-spacing:-.01em}
.columns h3[data-long=true]{font:600 17px/1.25 Newsreader,serif;letter-spacing:0}
.columns [data-kind=post] h3{font:400 16px/1.42 'Source Serif 4',serif}
.columns .dek{font:400 14px/1.5 'Source Serif 4',serif;color:var(--muted);margin-top:8px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.further{columns:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:0 30px;align-items:start;padding-top:0}
@media (max-width:860px){.fold{grid-template-columns:minmax(0,1fr)}.lead{border-right:0;padding-right:0;border-bottom:1px solid var(--line)}.briefs{padding-left:0}}
</style>`;

const MAGAZINE = `<main class="mag">
  <article class="cover" data-slot="cover" data-needs-picture data-open>
    <img data-field="image" alt="">
    <div class="cover-words"><p class="kicker"><span data-field="source"></span><span data-field="age"></span></p><h1 data-field="title"></h1><p class="dek" data-field="summary"></p><button data-action="save">Save</button></div>
  </article>
  <section class="features">
    <article data-slot="feature-a" data-needs-picture data-open><img data-field="image" alt=""><p class="kicker"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p></article>
    <article data-slot="feature-b" data-needs-picture data-open><img data-field="image" alt=""><p class="kicker"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p></article>
  </section>
  <section class="more" data-list="today" data-limit="12" data-more><template>
    <article data-open><img data-field="image" alt=""><div><p class="kicker"><span data-field="source"></span><span data-field="age"></span></p><h3 data-field="title"></h3></div></article>
  </template></section>
</main>
<style>${palette(
  '--bg:#fbfaf7;--panel:#f1ede6;--text:#151413;--muted:#67625b;--faint:#9a948a;--line:rgba(21,20,19,.12);--accent:#c2410c;--chip:rgba(21,20,19,.06);--cover:#c2410c;--on-cover:#fff;--on-cover-soft:rgba(255,255,255,.84)',
  '--bg:#0f0f10;--panel:#1c1b1a;--text:#f3efe8;--muted:#a39d94;--faint:#77726a;--line:rgba(243,239,232,.13);--accent:#fb923c;--chip:rgba(243,239,232,.07);--cover:#9a3412;--on-cover:#fff5ec;--on-cover-soft:rgba(255,245,236,.82)',
)}${BASE}
.mag{max-width:1300px;margin:0 auto;padding:28px clamp(18px,4vw,48px) 64px;font-family:'Instrument Sans',sans-serif}
.kicker{display:flex;flex-wrap:wrap;gap:10px;font:700 11px/1.3 'Instrument Sans',sans-serif;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:10px}
.kicker [data-field=source]{color:var(--accent)}
.cover{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);background:var(--cover);color:var(--on-cover);border-radius:22px;overflow:hidden;min-height:480px}
.cover img,.cover [data-sensitive]{height:100%;min-height:320px}
.cover-words{order:-1;padding:clamp(26px,3.6vw,52px);display:flex;flex-direction:column;justify-content:space-between;gap:28px}
.cover .kicker,.cover .kicker [data-field=source]{color:var(--on-cover-soft)}
.cover h1{font:italic 600 clamp(36px,4.8vw,68px)/1 Fraunces,serif;letter-spacing:-.02em;text-wrap:balance;margin-top:auto}
.cover h1[data-long=true]{font-size:clamp(25px,2.8vw,38px);line-height:1.12}
.cover[data-read=true] [data-field=title]{color:var(--on-cover-soft)}
.cover .dek{font:400 16px/1.55 'Source Serif 4',serif;color:var(--on-cover-soft);margin:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.cover button{align-self:flex-start;color:var(--on-cover);border-color:var(--on-cover-soft)}
.cover button:hover{color:var(--on-cover);border-color:var(--on-cover)}
.cover button[aria-pressed=true]{color:var(--cover);background:var(--on-cover);border-color:var(--on-cover)}
.features{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:clamp(20px,3vw,40px);padding:clamp(28px,4vw,48px) 0;border-bottom:1px solid var(--line)}
.features img,.features [data-sensitive]{aspect-ratio:3/2;border-radius:14px;margin-bottom:16px}
.features h2{font:600 clamp(22px,2.3vw,30px)/1.1 Fraunces,serif;letter-spacing:-.012em;text-wrap:balance}
.features .dek{font:400 15px/1.5 'Source Serif 4',serif;color:var(--muted);margin-top:10px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.more{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px clamp(20px,3vw,36px);padding-top:30px}
.more article{display:grid;grid-template-columns:92px minmax(0,1fr);gap:14px;align-items:start}
.more article[data-has-image=false]{grid-template-columns:minmax(0,1fr)}
.more img,.more [data-sensitive]{width:92px;height:92px;min-height:0;border-radius:12px;font-size:9px;text-align:center}
.more h3{font:600 16px/1.28 'Instrument Sans',sans-serif;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.more [data-kind=post] h3{font:400 15px/1.42 'Source Serif 4',serif}
@media (max-width:900px){.cover{grid-template-columns:minmax(0,1fr)}.cover img{min-height:260px;aspect-ratio:16/10}.more{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.features,.more{grid-template-columns:minmax(0,1fr)}}
</style>`;

const PICTURES_TILE = '<article class="tile" data-open><img data-field="image" alt=""><div class="caption"><h3 data-field="title"></h3><p class="meta"><span data-field="source"></span><span data-field="age"></span></p></div></article>';
const PICTURES = `<main class="wall">
  <section class="tiles" data-list="latest" data-needs-picture data-limit="20" data-more><template>
    ${PICTURES_TILE}
  </template></section>
</main>
<style>${palette(
  '--bg:#f2f1ee;--text:#121212;--muted:#5f5f5f;--faint:#9a9a9a;--line:rgba(0,0,0,.1);--accent:#111;--chip:#dedcd7',
  '--bg:#0a0a0b;--text:#f4f4f4;--muted:#a3a3a3;--faint:#6f6f6f;--line:rgba(255,255,255,.12);--accent:#fff;--chip:#1d1d1f',
)}${BASE}
.wall{max-width:1500px;margin:0 auto;padding:18px clamp(12px,2vw,24px) 48px}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));grid-auto-rows:170px;grid-auto-flow:dense;gap:8px}
.tile:nth-child(5n+1){grid-row:span 2}
.tile:nth-child(7n+3){grid-column:span 2}
.tile{position:relative;border-radius:12px;overflow:hidden;background:var(--chip)}
.tile img,.tile [data-sensitive]{position:absolute;inset:0;height:100%;transition:transform .5s ease}
.tile:hover img{transform:scale(1.035)}
.caption{position:absolute;left:0;right:0;bottom:0;padding:44px 12px 11px;background:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,.82));color:#fff}
.caption h3{font:600 13.5px/1.28 'Instrument Sans',sans-serif;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.tile[data-kind=post] h3{font:400 13px/1.38 'Source Serif 4',serif}
.caption .meta{display:flex;gap:8px;font:500 11.5px/1.3 'Instrument Sans',sans-serif;color:rgba(255,255,255,.78);margin-top:6px}
.tile[data-read=true] [data-field=title]{color:rgba(255,255,255,.62)}
@media (max-width:620px){.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.tile:nth-child(7n+3){grid-column:auto}}
</style>`;

const CARDS = `<main class="deck">
  <section class="cards" data-list="today" data-limit="20"><template>
    <article class="card" data-open>
      <p class="who"><span class="kind" data-field="kind"></span><span data-field="source"></span></p>
      <img data-field="image" alt="">
      <h3 data-field="title"></h3>
      <p class="dek" data-field="summary"></p>
      <p class="when"><span data-field="age"></span><button data-action="save">Save</button></p>
    </article>
  </template></section>
  <section class="cards further" data-list="today" data-limit="8" data-more><template>
    <article class="card" data-open>
      <p class="who"><span class="kind" data-field="kind"></span><span data-field="source"></span></p>
      <img data-field="image" alt="">
      <h3 data-field="title"></h3>
      <p class="dek" data-field="summary"></p>
      <p class="when"><span data-field="age"></span><button data-action="save">Save</button></p>
    </article>
  </template></section>
</main>
<style>${palette(
  '--bg:#eceef2;--card:#fff;--text:#16181d;--muted:#626875;--faint:#9aa0ab;--line:rgba(22,24,29,.1);--accent:#4f46e5;--chip:rgba(22,24,29,.06);--shadow:rgba(22,24,29,.16);--article:#e0e7ff;--article-ink:#3730a3;--post:#dcfce7;--post-ink:#166534;--video:#ffe4e6;--video-ink:#9f1239;--podcast:#fef3c7;--podcast-ink:#92400e',
  '--bg:#0e0f12;--card:#1a1c21;--text:#eceef3;--muted:#9aa1ae;--faint:#6b7280;--line:rgba(236,238,243,.1);--accent:#a5b4fc;--chip:rgba(236,238,243,.07);--shadow:rgba(0,0,0,.5);--article:#272b4d;--article-ink:#c7d2fe;--post:#173326;--post-ink:#bbf7d0;--video:#3b1820;--video-ink:#fecdd3;--podcast:#3a2c12;--podcast-ink:#fde68a',
)}${BASE}
.deck{max-width:1440px;margin:0 auto;padding:22px clamp(14px,3vw,32px) 56px;font-family:'Instrument Sans',sans-serif}
.cards{columns:4 270px;column-gap:16px}
.further{columns:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:0 16px;align-items:start}
.card{break-inside:avoid;margin-bottom:16px;background:var(--card);border-radius:18px;padding:16px 16px 14px;box-shadow:0 1px 2px var(--shadow),0 10px 28px -16px var(--shadow);transition:transform .2s ease,box-shadow .2s ease}
.card:hover{transform:translateY(-2px);box-shadow:0 1px 2px var(--shadow),0 16px 34px -14px var(--shadow)}
.who{display:flex;align-items:center;gap:8px;font:600 12.5px/1.3 'Instrument Sans',sans-serif;color:var(--text);margin-bottom:10px}
.kind{font:700 9.5px/1 Archivo,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:5px 7px 4px;border-radius:6px;background:var(--article);color:var(--article-ink)}
[data-kind=post] .kind{background:var(--post);color:var(--post-ink)}
[data-kind=video] .kind{background:var(--video);color:var(--video-ink)}
[data-kind=podcast] .kind{background:var(--podcast);color:var(--podcast-ink)}
.card img,.card [data-sensitive]{aspect-ratio:16/10;border-radius:12px;margin-bottom:12px}
.card h3{font:600 17px/1.3 'Instrument Sans',sans-serif;letter-spacing:-.005em}
.card[data-kind=post] h3{font:400 16px/1.48 'Source Serif 4',serif;letter-spacing:0}
.card .dek{font:400 14px/1.5 'Source Serif 4',serif;color:var(--muted);margin-top:8px;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:4;overflow:hidden}
.when{display:flex;align-items:center;justify-content:space-between;font:500 12px/1 'Instrument Sans',sans-serif;color:var(--faint);margin-top:14px}
.when button{padding:5px 10px;font-size:11px}
</style>`;

const BIG_TYPE = `<main class="big">
  <ol class="ranked" data-list="today" data-limit="12" data-more><template>
    <li data-open><div><h2 data-field="title"></h2><p class="meta"><span data-field="source"></span><span data-field="kind"></span><span data-field="age"></span></p></div></li>
  </template></ol>
</main>
<style>${palette(
  '--bg:#f4f3ee;--text:#0b0b0b;--muted:#5c5c58;--faint:#a3a29c;--line:rgba(11,11,11,.14);--accent:#ff4d00;--chip:rgba(11,11,11,.06)',
  '--bg:#0b0b0b;--text:#f4f3ee;--muted:#a2a19b;--faint:#5e5d59;--line:rgba(244,243,238,.14);--accent:#ff6a2b;--chip:rgba(244,243,238,.07)',
)}${BASE}
.big{max-width:1320px;margin:0 auto;padding:22px clamp(18px,4vw,56px) 72px}
.ranked{list-style:none;counter-reset:rank}
.ranked li{counter-increment:rank;display:grid;grid-template-columns:clamp(56px,9vw,128px) minmax(0,1fr);align-items:start;padding:clamp(18px,2.4vw,30px) 0;border-bottom:2px solid var(--text)}
.ranked li::before{content:counter(rank,decimal-leading-zero);font:500 clamp(14px,1.4vw,18px)/1.6 'JetBrains Mono',monospace;color:var(--accent)}
.ranked h2{font:800 clamp(28px,4.6vw,64px)/.98 Archivo,sans-serif;letter-spacing:-.035em;text-wrap:balance;transition:color .15s}
.ranked h2[data-long=true]{font-size:clamp(20px,2.4vw,32px);line-height:1.12;letter-spacing:-.015em}
.ranked [data-kind=post] h2{font:400 clamp(20px,2.3vw,31px)/1.32 'Source Serif 4',serif;letter-spacing:-.005em}
.ranked li:hover h2{color:var(--accent)}
.meta{display:flex;flex-wrap:wrap;gap:16px;font:500 12px/1.3 'JetBrains Mono',monospace;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-top:14px}
.meta [data-field=source]{color:var(--text)}
</style>`;

const READING_LIST = `<main class="quiet">
  <section data-list="today" data-limit="20" data-more><template>
    <article class="entry" data-open><p class="meta"><span data-field="source"></span><span data-field="age"></span></p><h2 data-field="title"></h2><p class="dek" data-field="summary"></p><button data-action="save">Save</button></article>
  </template></section>
</main>
<style>${palette(
  '--bg:#fffdf8;--text:#22201b;--muted:#6d685e;--faint:#a39d90;--line:rgba(34,32,27,.12);--accent:#7c5a2c;--chip:rgba(34,32,27,.05)',
  '--bg:#141311;--text:#e9e4d9;--muted:#a59e8f;--faint:#6f695d;--line:rgba(233,228,217,.12);--accent:#d6b27c;--chip:rgba(233,228,217,.06)',
)}${BASE}
.quiet{max-width:700px;margin:0 auto;padding:40px clamp(20px,5vw,40px) 80px}
.entry{padding:30px 0 28px;border-bottom:1px solid var(--line)}
.entry:first-child{padding-top:6px}
.meta{display:flex;gap:10px;font:500 12px/1.3 'Instrument Sans',sans-serif;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-bottom:10px}
.meta [data-field=source]{color:var(--accent)}
.entry h2{font:500 clamp(23px,2.6vw,30px)/1.18 Newsreader,serif;letter-spacing:-.01em;text-wrap:balance}
.entry[data-kind=post] h2{font:400 19px/1.5 Newsreader,serif;letter-spacing:0}
.entry .dek{font:400 17px/1.62 'Source Serif 4',serif;color:var(--muted);margin:12px 0 0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:6;overflow:hidden}
.entry button{opacity:.75;margin-top:16px}
.entry:hover button{opacity:1}
</style>`;

// The one theme that keeps going: today first, then more of the same ranking as it's scrolled, until the day's run out.
const LONG_LIST = `<main class="long">
  <section data-list="today" data-limit="20" data-more><template>
    <article class="item" data-open><p class="meta"><span data-field="source"></span><span data-field="age"></span><span data-field="kind"></span></p><h2 data-field="title"></h2><img data-field="image" alt=""><button data-action="save">Save</button></article>
  </template></section>
</main>
<style>${THEME}
.long{max-width:760px;margin:0 auto;padding:28px clamp(16px,4vw,40px) 72px}
.item{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:20px;align-content:start;padding:18px 0;border-bottom:1px solid var(--line)}
.item:first-child{border-top:2px solid var(--text)}
.meta{grid-column:1;display:flex;flex-wrap:wrap;gap:4px 10px;font:500 12px/1.3 'Instrument Sans',sans-serif;color:var(--muted);margin-bottom:6px}
.meta [data-field=source]{color:var(--accent);font-weight:600}
.meta [data-field=kind]{color:var(--faint);text-transform:uppercase;letter-spacing:.05em;font-size:11px}
.item h2{grid-column:1;font:600 clamp(17px,1.8vw,20px)/1.3 Archivo,sans-serif;letter-spacing:-.005em;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.item h2[data-long]{font-size:16px}
.item[data-kind=post] h2{font:400 16px/1.48 'Source Serif 4',serif;letter-spacing:0;-webkit-line-clamp:5}
.item img{grid-column:2;grid-row:1/span 3;width:112px;height:84px;object-fit:cover;background:var(--chip)}
.item button{grid-column:1;justify-self:start;margin-top:10px;opacity:0}
.item:hover button,.item button:focus,.item button[aria-pressed=true]{opacity:1}
@media (max-width:520px){.item img{width:76px;height:58px}.item button{opacity:1}}
</style>`;

export interface HomeStarter { id: string; name: string; description: string; source: string }

export const HOME_STARTERS: readonly HomeStarter[] = [
  { id: 'front', name: 'Front page', description: 'One lead story, three more below it, and the rest of today in a grid.', source: FRONT },
  { id: 'schedule', name: 'Schedule', description: 'Today as a list you read down, newest words on one line each.', source: SCHEDULE },
  { id: 'sections', name: 'Sections', description: 'The latest from each kind of source, side by side.', source: SECTIONS },
  { id: 'newspaper', name: 'Newspaper', description: 'A broadsheet on newsprint: one lead with briefs beside it, and columns below.', source: NEWSPAPER },
  { id: 'magazine', name: 'Magazine', description: 'A cover story on a block of color, two features, and the rest with small pictures.', source: MAGAZINE },
  { id: 'pictures', name: 'Pictures', description: 'A mosaic of the newest things with a picture and no lead story, captions over the pictures. It keeps going as you scroll.', source: PICTURES },
  { id: 'cards', name: 'Cards', description: 'Each item on a card of its own, marked by kind, in columns.', source: CARDS },
  { id: 'big-type', name: 'Big type', description: 'Today numbered, one headline to a line, in very large type.', source: BIG_TYPE },
  { id: 'reading-list', name: 'Reading list', description: 'One quiet column with summaries, for reading down.', source: READING_LIST },
  { id: 'long-list', name: 'Long list', description: 'Today in one plain column, the simplest to read down.', source: LONG_LIST },
];
