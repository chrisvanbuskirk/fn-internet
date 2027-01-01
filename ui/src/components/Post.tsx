import { useState, type ReactNode } from 'react';
import { CornerDownRight, EyeOff, Heart, Maximize2, MessageCircle, Play, Quote, Repeat2, Volume2 } from 'lucide-react';
import { postImage } from '../lib/api.ts';
import { ago, dateText, monogram, tone } from '../lib/format.ts';
import { collectPostLightboxImages, type LightboxImage } from '../lib/image-viewer.ts';
import { linkHost, safeLink } from '../lib/links.ts';
import { isNetwork, NETWORK_NAMES, peopleHash } from '../lib/people.ts';
import type { Item, PostDetails, PostLink, PostMedia, PostPerson } from '../lib/types.ts';
import { NetworkGlyph } from './NetworkStrip.tsx';

/** Subtle inline network glyph + plain label (X, Bluesky, or Mastodon) shown on social posts across every feed. */
export function PostNetwork({ connectorId }: { connectorId: string }) {
  if (!isNetwork(connectorId)) return null;
  const label = NETWORK_NAMES[connectorId];
  return (
    <span className="post-network" title={label} aria-label={label}>
      <NetworkGlyph network={connectorId} size={10} />
      <span>{label}</span>
    </span>
  );
}

/** Where a post's pictures come from, by slot name. The server decides each address. */
export type Pictures = (slot: string) => string;
export type InspectImageHandler = (images: LightboxImage[], startIndex: number) => void;

const IMAGE_PROPS = { loading: 'lazy', decoding: 'async', crossOrigin: 'anonymous', referrerPolicy: 'no-referrer' } as const;
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** Someone's picture, or their initials if they have none or it won't load. */
export function Face({ src, name, small }: { src?: string | null; name: string; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  const shown = src && !broken;
  return (
    <span className={`avatar tone-${tone(name)}${small ? ' avatar-small' : ''}${shown ? ' has-photo' : ''}`} aria-hidden="true">
      {shown ? <img src={src} alt="" {...IMAGE_PROPS} onError={() => setBroken(true)} /> : monogram(name)}
    </span>
  );
}

function pieces(text: string, links: PostLink[]) {
  const parts: { text: string; link?: PostLink }[] = [];
  let at = 0;
  for (const link of links) {
    if (link.start < at || link.end > text.length) continue;
    if (link.start > at) parts.push({ text: text.slice(at, link.start) });
    parts.push({ text: text.slice(link.start, link.end), link });
    at = link.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** Words and the links in them. Text only, never markup. In a list it can't be a real link, because the whole row is a button. */
function Words({ text, links, onLink }: { text: string; links: PostLink[]; onLink?(href: string): void }) {
  return <>{pieces(text, links).map((part, index) => {
    const href = part.link ? safeLink(part.link.href) : null;
    if (!href) return <span key={index}>{part.text}</span>;
    if (!onLink) return <span key={index} className="post-link">{part.text}</span>;
    return <a key={index} className="post-link" href={href} title={href} onClick={event => { event.preventDefault(); onLink(href); }}>{part.text}</a>;
  })}</>;
}

function Media({ pictures, media, slot, large, context, attachable = false, onInspectImage }: { pictures: Pictures; media: PostMedia[]; slot: 'media' | 'quote-media'; large?: boolean; context?: string | undefined; attachable?: boolean; onInspectImage?: InspectImageHandler | undefined }) {
  const [broken, setBroken] = useState<number[]>([]);
  const shown = media.map((entry, index) => ({ entry, index })).filter(({ entry, index }) => entry.preview && !broken.includes(index));
  // A server doesn't always have a picture of a video or a sound, and the post should still say it has one.
  const bare = media.filter(entry => !entry.preview && entry.kind !== 'image');
  if (!shown.length) return bare.length ? <span className="post-warning">{bare[0]!.kind === 'audio' ? <Volume2 size={12} /> : <Play size={12} />}{bare[0]!.kind === 'audio' ? 'Audio' : 'Video'} on the post's page</span> : null;
  const single = shown.length === 1 ? shown[0]!.entry : null;
  const many = large && shown.length > 4;
  const visible = !large && shown.length > 4 ? shown.slice(0, 4) : shown;
  const extra = shown.length - visible.length;
  const gallery = onInspectImage ? collectPostLightboxImages(media, pictures, slot, broken, context, attachable) : null;
  return (
    <span className={`post-media ${many ? 'post-media-many' : `post-media-${Math.min(visible.length, 4)}`}${large ? ' is-large' : ''}`} style={large && single?.width && single.height ? { aspectRatio: `${single.width} / ${single.height}` } : undefined}>
      {visible.map(({ entry, index }, position) => {
        const inner = (
          <>
            <img src={pictures(`${slot}-${index}`)} alt={entry.alt ?? ''} {...IMAGE_PROPS} onError={() => setBroken(values => [...values, index])} />
            {(entry.kind === 'video' || entry.kind === 'gif') && <span className="post-media-badge"><Play size={13} fill="currentColor" strokeWidth={0} /></span>}
            {entry.kind === 'audio' && <span className="post-media-badge"><Volume2 size={13} /></span>}
            {entry.alt && large && <span className="post-media-alt">ALT</span>}
            {onInspectImage && <span className="post-media-expand" aria-hidden="true"><Maximize2 size={12} /></span>}
            {extra > 0 && position === visible.length - 1 && <span className="post-media-more" aria-label={`${extra} more`}>+{extra}</span>}
          </>
        );
        if (gallery && onInspectImage) {
          const targetIdx = gallery.indexMap.get(index) ?? 0;
          const label = shown.length > 1
            ? `Inspect image ${targetIdx + 1} of ${shown.length}${entry.alt ? `: ${entry.alt}` : ''}`
            : `Inspect image${entry.alt ? `: ${entry.alt}` : ''}`;
          return (
            <button
              key={index}
              type="button"
              className="post-media-cell is-inspectable"
              title={entry.alt || 'Click to inspect image'}
              aria-label={label}
              onClick={event => {
                event.stopPropagation();
                onInspectImage(gallery.items, targetIdx);
              }}
            >
              {inner}
            </button>
          );
        }
        return (
          <span key={index} className="post-media-cell" title={entry.alt}>
            {inner}
          </span>
        );
      })}
    </span>
  );
}

function Card({ pictures, card, large, hideImage, onLink }: { pictures: Pictures; card: NonNullable<PostDetails['card']>; large?: boolean; hideImage?: boolean; onLink?(href: string): void }) {
  const [broken, setBroken] = useState(false);
  const href = safeLink(card.url);
  const body = <>
    {card.image && !broken && !hideImage && <span className="post-card-image"><img src={pictures('card')} alt="" {...IMAGE_PROPS} onError={() => setBroken(true)} /></span>}
    <span className="post-card-text">
      <span className="post-card-site">{card.site ?? linkHost(card.url)}</span>
      <span className="post-card-title">{card.title}</span>
      {card.description && <span className="post-card-description">{card.description}</span>}
    </span>
  </>;
  if (onLink && href) return <a className={`post-card${large ? ' is-large' : ''}`} href={href} title={href} onClick={event => { event.preventDefault(); onLink(href); }}>{body}</a>;
  return <span className="post-card">{body}</span>;
}

function QuotedPost({ pictures, post, large, revealed, attachable = false, onLink, onInspectImage }: { pictures: Pictures; post: PostDetails; large?: boolean; revealed?: boolean; attachable?: boolean; onLink?(href: string): void; onInspectImage?: InspectImageHandler | undefined }) {
  const quote = post.quote!;
  const wordsHidden = Boolean(quote.warning) && !revealed;
  const mediaHidden = Boolean(post.warning || post.sensitive || quote.warning || quote.sensitive) && !revealed;
  const href = safeLink(quote.url);
  const body = <>
    <span className="post-quote-head">
      <Face src={quote.author.avatar ? pictures('quote-avatar') : null} name={quote.author.name} small />
      <span className="post-name">{quote.author.name}</span>
      <span className="post-handle">@{quote.author.handle}</span>
      {quote.at && <time dateTime={quote.at}>{ago(quote.at)}</time>}
    </span>
    {quote.warning && <span className="post-warning"><EyeOff size={12} />Content warning: {quote.warning}</span>}
    {!wordsHidden && quote.text && <span className={large ? 'post-quote-text is-full' : 'post-quote-text'}><Words text={quote.text} links={quote.links} onLink={onLink} /></span>}
    {mediaHidden
      ? !wordsHidden && quote.media.length > 0 && <span className="post-warning"><EyeOff size={12} />Sensitive media</span>
      : <Media pictures={pictures} media={quote.media} slot="quote-media" large={large} context={`Quoted post by ${quote.author.name}`} attachable={attachable} onInspectImage={onInspectImage} />}
    {onLink && href && <a className="post-quote-open" href={href} onClick={event => { event.preventDefault(); onLink(href); }}>Open quoted post</a>}
  </>;
  return large ? <div className="post-quote">{body}</div> : <span className="post-quote">{body}</span>;
}

/** Who a quoted post on X is by, from its address, when the address says. */
const quotedHandle = (url: string | undefined) => {
  const handle = url ? /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/[0-9]{1,19}/i.exec(url)?.[1] : undefined;
  return handle && handle.toLowerCase() !== 'i' ? handle : undefined;
};

/** What stands in for a quoted post that isn't here: why, when its network said, or who it's by. Null when there's none. */
export function quoteNote(post: PostDetails): string | null {
  if (post.quote) return null;
  if (post.quoteUnavailable === 'deleted') return 'The quoted post was deleted';
  if (post.quoteUnavailable === 'private') return 'The quoted post is from a private account';
  if (post.quoteUnavailable === 'withheld') return "The quoted post isn't available";
  if (!post.quotesUrl) return null;
  const handle = quotedHandle(post.quotesUrl);
  return handle ? `Quotes a post by @${handle}` : 'Quotes a post';
}

/** A quoted post that can't be shown, as one quiet line, which opens it where there's somewhere to go. */
function QuoteNote({ post, onLink }: { post: PostDetails; onLink?(href: string): void }) {
  const note = quoteNote(post);
  if (!note) return null;
  const href = post.quoteUnavailable === 'deleted' ? null : safeLink(post.quotesUrl);
  if (onLink && href) return <a className="post-quote-note" href={href} title={href} onClick={event => { event.preventDefault(); onLink(href); }}><Quote size={12} />{note}<span className="post-quote-note-open">Open on X</span></a>;
  return <span className="post-quote-note"><Quote size={12} />{note}</span>;
}

function Counts({ counts }: { counts: NonNullable<PostDetails['counts']> }) {
  const rows: [ReactNode, number | undefined, string][] = [[<MessageCircle size={12} />, counts.replies, 'replies'], [<Repeat2 size={13} />, counts.reposts, 'reposts'], [<Heart size={12} />, counts.likes, 'likes'], [<Quote size={11} />, counts.quotes, 'quotes']];
  const shown = rows.filter(([, value, label]) => value !== undefined && (label !== 'quotes' || value > 0));
  if (!shown.length) return null;
  return <span className="post-counts">{shown.map(([icon, value, label]) => <span key={label} title={`${value!.toLocaleString()} ${label}`} aria-label={`${value!.toLocaleString()} ${label}`}>{icon}{compact.format(value!)}</span>)}</span>;
}

function Context({ item, post }: { item: Item; post: PostDetails }) {
  return <>
    {post.repostedBy && <span className="post-context"><Repeat2 size={12} />{post.repostedBy.name} {item.connectorId === 'mastodon' ? 'boosted' : 'reposted'}</span>}
    {post.replyTo && <span className="post-context"><CornerDownRight size={12} />Replying to {post.replyTo.name ?? `@${post.replyTo.handle}`}</span>}
  </>;
}

export const postFace = (item: Item, post: PostDetails) => post.author?.avatar ? postImage(item.id, 'avatar') : null;
const whoWrote = (item: Item, post: PostDetails): PostPerson => post.author ?? { name: item.sourceName, handle: item.author?.replace(/^@/, '') ?? '' };

/** A post in a list: everything is shown, and the whole row opens it. */
export function PostInList({ item, post, saved }: { item: Item; post: PostDetails; saved?: ReactNode }) {
  const when = item.publishedAt ?? item.fetchedAt;
  const author = whoWrote(item, post);
  const pictures: Pictures = slot => postImage(item.id, slot);
  return (
    <span className="row-text post">
      <Context item={item} post={post} />
      <span className="row-meta">
        <span className="row-source">{author.name}</span>
        {author.handle && <span className="post-handle">@{author.handle}</span>}
        <PostNetwork connectorId={item.connectorId} />
        <time dateTime={when}>{ago(when)}</time>
        {saved}
      </span>
      {post.warning
        ? <span className="post-warning"><EyeOff size={12} />Content warning: {post.warning}</span>
        : <>
          {post.text && <span className="row-body post-words"><Words text={post.text} links={post.links} /></span>}
          {post.sensitive && post.media.length > 0
            ? <span className="post-warning"><EyeOff size={12} />Sensitive media</span>
            : <Media pictures={pictures} media={post.media} slot="media" />}
          {post.quote && <QuotedPost pictures={pictures} post={post} />}
          <QuoteNote post={post} />
          {post.card && <Card pictures={pictures} card={post.card} hideImage={post.sensitive} />}
        </>}
      {post.counts && <Counts counts={post.counts} />}
    </span>
  );
}

/** A post read on its own, with links that work and anything marked sensitive behind a click. */
export function PostInDetail({ item, post, onLink, onInspectImage }: { item: Item; post: PostDetails; onLink(href: string): void; onInspectImage?: InspectImageHandler | undefined }) {
  const [revealed, setRevealed] = useState(false);
  const when = item.publishedAt ?? item.fetchedAt;
  const author = whoWrote(item, post);
  const hidden = !revealed && Boolean(post.warning);
  const mediaHidden = !revealed && (Boolean(post.warning) || Boolean(post.sensitive));
  const hasPictures = post.media.length > 0 || Boolean(post.card?.image);
  const quoteHidden = !revealed && Boolean(post.quote && (post.quote.warning || post.quote.sensitive || (post.sensitive && post.quote.media.length)));
  const pictures: Pictures = slot => postImage(item.id, slot);
  return (
    <>
      <header>
        <Context item={item} post={post} />
        <p className="detail-meta post-byline">
          <Face src={postFace(item, post)} name={author.name} />
          <span className="post-byline-name">
            {/* Whoever the post was collected from has a page in People. A repost was written by someone else, who may not. */}
            {post.repostedBy
              ? <span className="detail-source">{author.name}</span>
              : <a className="detail-source" href={peopleHash({ network: null, everyone: true, personId: item.sourceId })} title={`Everything from ${author.name}`}>{author.name}</a>}
            <span className="post-byline-sub">
              {author.handle && <span className="post-handle">@{author.handle}</span>}
              <PostNetwork connectorId={item.connectorId} />
            </span>
          </span>
        </p>
      </header>
      {post.warning && <p className="post-warning is-large"><EyeOff size={14} />Content warning: {post.warning}</p>}
      {!hidden && post.text && <p className="detail-post"><Words text={post.text} links={post.links} onLink={onLink} /></p>}
      {mediaHidden && hasPictures && !hidden && <p className="post-warning is-large"><EyeOff size={14} />This post's pictures are marked sensitive.</p>}
      {(hidden || (mediaHidden && hasPictures) || quoteHidden) && <p className="post-reveal"><button type="button" className="btn btn-small" onClick={() => setRevealed(true)}>{hidden ? 'Show post' : 'Show what is hidden'}</button></p>}
      {!hidden && <div className="post-parts">
        {!mediaHidden && <Media pictures={pictures} media={post.media} slot="media" large context={author.name} attachable onInspectImage={onInspectImage} />}
        {post.quote && <QuotedPost pictures={pictures} post={post} large revealed={revealed} attachable onLink={onLink} onInspectImage={onInspectImage} />}
        <QuoteNote post={post} onLink={onLink} />
        {post.card && <Card pictures={pictures} card={post.card} large hideImage={mediaHidden} onLink={onLink} />}
      </div>}
      <p className="post-when">{post.postedAt && <>Posted {dateText(post.postedAt, { dateStyle: 'medium', timeStyle: 'short' })} · {item.connectorId === 'mastodon' ? 'Boosted' : 'Reposted'} </>}{dateText(when, { dateStyle: 'medium', timeStyle: 'short' })}</p>
      {post.counts && <Counts counts={post.counts} />}
    </>
  );
}

/**
 * A post in a conversation, read on its own terms: links work, and anything marked sensitive waits for a click. Its
 * pictures come by name from what the server read, so the post can't choose what the app fetches.
 */
export function PostInThread({ post, at, pictures, onLink, onInspectImage }: { post: PostDetails; at?: string | undefined; pictures: Pictures; onLink(href: string): void; onInspectImage?: InspectImageHandler | undefined }) {
  const [revealed, setRevealed] = useState(false);
  const hidden = !revealed && Boolean(post.warning);
  const mediaHidden = !revealed && (Boolean(post.warning) || Boolean(post.sensitive));
  const hasPictures = post.media.length > 0 || Boolean(post.card?.image);
  const quoteHidden = !revealed && Boolean(post.quote && (post.quote.warning || post.quote.sensitive || (post.sensitive && post.quote.media.length)));
  const author = post.author;
  return (
    <span className="row-text post">
      <span className="row-meta">
        {author && <Face src={author.avatar ? pictures('avatar') : null} name={author.name} small />}
        {author && <span className="row-source">{author.name}</span>}
        {author && <span className="post-handle">@{author.handle}</span>}
        {at && <time dateTime={at} title={dateText(at, { dateStyle: 'medium', timeStyle: 'short' })}>{ago(at)}</time>}
      </span>
      {post.warning && <span className="post-warning"><EyeOff size={12} />Content warning: {post.warning}</span>}
      {!hidden && post.text && <span className="row-body post-words"><Words text={post.text} links={post.links} onLink={onLink} /></span>}
      {!hidden && mediaHidden && hasPictures && <span className="post-warning"><EyeOff size={12} />Sensitive media</span>}
      {(hidden || (mediaHidden && hasPictures) || quoteHidden) && <span><button type="button" className="btn btn-small" onClick={() => setRevealed(true)}>{hidden ? 'Show post' : 'Show what is hidden'}</button></span>}
      {!hidden && <>
        {!mediaHidden && <Media pictures={pictures} media={post.media} slot="media" context={author?.name} onInspectImage={onInspectImage} />}
        {post.quote && <QuotedPost pictures={pictures} post={post} revealed={revealed} onLink={onLink} onInspectImage={onInspectImage} />}
        <QuoteNote post={post} onLink={onLink} />
        {post.card && <Card pictures={pictures} card={post.card} hideImage={mediaHidden} onLink={onLink} />}
      </>}
      {post.counts && <Counts counts={post.counts} />}
    </span>
  );
}
