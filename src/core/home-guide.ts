// What a model is told about writing Home's page, which it gets from home_shapes. It holds nobody's words but ours.

export const HOME_FORMAT = `Reply to home_publish with one HTML fragment and then one <style> element. A page is at most 60 KB and can show at most 40 items, apart from what a list with data-more adds as it's scrolled.

It draws in a sandboxed frame with no network. These are refused: <script>, event attributes such as onclick, style attributes, <a>, any address or url(), @import, @font-face, <iframe>, <form>, <input>, <link>, <meta>, <video>, <audio>, and <img> without data-field="image".

Allowed: main header footer section article aside nav div span h1-h6 p ul ol li dl dt dd figure figcaption blockquote hr br small strong em b i u s mark time code pre sub sup q table caption colgroup col thead tbody tfoot tr th td details summary button img, and inline <svg> with g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask. Any CSS apart from what's refused, including grid, container queries, transforms, blend modes, animation, and :root variables. Text you write yourself is plain text inside the elements.

Content comes by reference. You never copy a title or summary. You point at it, and the app fills in the words, so the same page keeps working tomorrow with different items, longer titles, and missing pictures.
- A slot, which is what you should normally use: <article data-slot="lead" data-from="today">...</article>. It takes the next unused item from that list. Names are lower case letters, numbers, and hyphens, and each is used once.
- A list repeats its template for each item, up to 20, and can have a heading beside the template: <section data-list="latest:podcast" data-limit="6"><h2>Podcasts</h2><template><article>...</article></template></section>. A template holds one element, which is one item, and that element has to hold data-field="source". It's empty and leaves the page if there's nothing to show.
- Lists: today (the stored daily selection, usually mostly social posts), latest, saved, unread, up-next (the podcast Up Next queue), folder:<name> (items from one folder), and source:<id> (items from one source). Add :rss, :podcast, :youtube, :x, :bluesky, :mastodon, :people (all social networks together), or :saved-page to today, latest, saved, or unread. Websites are rss.
- data-min-minutes="N" and data-max-minutes="N" (1 to 600) on a slot or list filter podcasts by episode length in minutes (for example a 30-minute commute list with data-list="latest:podcast" data-max-minutes="35").
- Live notes and briefings: <section data-note="NOTE_ID"></section> embeds a kept note, and <section data-note="latest:AUTOMATION_ID"></section> always shows the latest briefing note written by that automation. The element must be empty (the app fills the title, Note badge, plain-text paragraphs, clickable item citations, and Open note button). Up to 4 notes per page.
- data-needs-picture on a slot or list takes only items that have a picture, for a page built around artwork.
- data-live on a list follows new items after each refresh. Without it a list holds still for the day. Don't use it on anything prominent.
- data-more on one list keeps it going as the page is scrolled: 20 more at a time from the same list, up to 100 more a day, and then it ends. For today, that's the rest of the daily selection, then the same ranking further on. Use it only when the person asks for a page that keeps going. Anything after that list moves down as it grows. It doesn't go with data-live, and only one list can have it.
- A pinned item, only when the person asked for that exact item: <article data-item="ID">...</article>.
- Inside any of those, these get filled, and an element with data-field must be empty: data-field="title", summary, source, author, age, kind, section, reason, duration (podcast length), progress (listening status), folder (source folder), has-text ("Full text" when whole text is stored), or has-transcript ("Transcript" when a podcast transcript is stored). <img data-field="image" alt=""> shows the item's picture if it has one, and goes away if not.
- data-if="image", or any other field's name, keeps an element only when the item has that field.
- data-open on an element makes a click open that item. Interactive buttons: <button data-action="save">Save</button> saves it, <button data-action="read">Mark read</button> marks it seen, <button data-action="queue">Queue</button> adds a podcast episode to Up Next (hidden on non-podcasts), and <button data-action="ask">Ask</button> opens the item ready to ask about it. Nothing else is interactive.
- The app sets these for you to style: data-kind (article, video, podcast, or post), data-read, data-saved, and data-has-image on each item, data-long="true" on a long title, and aria-pressed on the save button. Use them, because a post's words are often long and a title can be any length.
- Sensitive pictures and anything under a content warning are left out for you, with a short fixed line in their place.

Every item has to show its source with data-field="source", visibly. A page that hides it won't be shown.

Fonts: only Newsreader, Fraunces, Source Serif 4, Archivo, Instrument Sans, JetBrains Mono, and serif, sans-serif, or monospace. Others fall back to a system font.

Light and dark: the page's root has data-theme="light" or "dark". Follow it, unless the person asked for a look that's one or the other.

It has to work from 390 to 1600 pixels wide with no sideways scrolling, with any item in any place.`;

export const HOME_BRIEF = `You're this page's editor and its designer. Unless the person asked for something else, it's a front page, not a dashboard and not a feed.

1. Follow what the person asked for first. Their direction beats everything below.
2. One lead. It gets the most space and type several times larger than anything else, then two to four second-tier items, then something compact. If two things compete, choose.
3. Hierarchy comes from size, weight, position, space, and rules. No rounded boxes with shadows around each item, and no grid of equal tiles, unless they asked for that.
4. One type system, at most two families, chosen on purpose, with a real scale.
5. One dominant color and one sharp accent, as CSS variables. Left to yourself you'll reach for a cream background and a big serif, like every other page. Don't, unless that's what they asked for.
6. Every word is content or a plain label. No hero, tagline, welcome, decorative date, or poetic section names.
7. Each kind of thing looks like itself. A podcast is not a video, and an article is not a post. Posts read like quotations, with the person's name prominent. Set data-kind and data-long styles, because posts can be 300 characters of raw links and hashtags, and those shouldn't be set like headlines.
8. It ends. At most about 24 items, unless the person asks for a page that keeps going, and then one list with data-more.
9. Decide on a reference before writing, such as a broadsheet, an auction catalog, a field guide, or a record sleeve, and let it govern every choice.
10. Motion is optional. At most one quiet effect, and none under prefers-reduced-motion.`;
