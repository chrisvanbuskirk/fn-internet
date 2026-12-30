import { Fragment, memo, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { openPage } from '../lib/browser.ts';
import { useApp } from '../lib/context.ts';
import { parseAnswerBlocks, parseAnswerInline, type AnswerBlock, type AnswerInline } from '../lib/answer-markdown.ts';
import { leadingLabel, pieces, plainText, sameTitle, sourceLine } from '../lib/answer-layout.ts';
import { drawable } from '../lib/answer-stream.ts';
import { safeLink, youtubeUrlAt } from '../lib/links.ts';
import { singleCitationKey, verifiedAnswerInlineOptions } from '../lib/live-turn.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { audioTime } from '../lib/podcasts.ts';
import type { PublicSource, SearchLink } from '../lib/types.ts';
import { useRevealedText } from '../lib/use-revealed-text.ts';
import { citationKey, type CitationRef } from '../../../src/core/citations.ts';

type Cited = CitationRef & { title: string; sourceName: string; url?: string; available?: boolean };

const CITED_LENGTH = 72;
/** A long title is cut at a word, so a citation reads as part of the sentence. The whole title is in its tooltip. */
const citedTitle = (title: string) => {
  const words = title.replace(/\s+/g, ' ').trim();
  if (words.length <= CITED_LENGTH) return words;
  const cut = words.slice(0, CITED_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : CITED_LENGTH).replace(/[\s,;:.-]+$/, '')}…`;
};

const LEADING_CITE = /^[ \t]*(?:\([ \t]*(item:[A-Za-z0-9-]+(?:@\d{1,6}(?:\.\d{1,17})?)?)[ \t]*\)|[–—:-]?[ \t]*(item:[A-Za-z0-9-]+(?:@\d{1,6}(?:\.\d{1,17})?)?))/;

/** What drawing a block needs beside the block itself. It keeps its identity while words arrive, so finished blocks aren't drawn again. */
interface Ground {
  known: ReadonlyMap<string, Cited>;
  links: ReadonlyMap<string, SearchLink>;
  sourcesByName: ReadonlyMap<string, PublicSource>;
  options: ReturnType<typeof verifiedAnswerInlineOptions>;
  /** Still being written, so a reference that isn't known yet may be soon. */
  running: boolean;
  /** Its words fade in as they appear. */
  live: boolean;
  open(item: Cited): void;
  openLink(url: string): void;
  openSource(id: string): void;
}

/** A link inside the words, which wraps with them. A button can't, so it's a span that acts as one. */
function InlineLink({ className, title, label, onOpen, children }: { className: string; title: string; label?: string; onOpen(): void; children: ReactNode }) {
  return <span role="link" tabIndex={0} className={className} title={title} aria-label={label} onClick={onOpen}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(); } }}>{children}</span>;
}

const siteName = (url: string): string => {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
};

/** Draws one block's words. Only references the core verified become links. */
function words(ground: Ground) {
  const { known, links, options, running, live } = ground;

  const text = (value: string, key: string): ReactNode => live
    ? <Fragment key={key}>{(value.match(/^\s+|\S+\s*/g) ?? []).map((word, index) => <span key={index} className="word-in">{word}</span>)}</Fragment>
    : <Fragment key={key}>{value}</Fragment>;

  const cite = (item: Cited, key: string, label?: ReactNode): ReactNode => {
    const shown = label ?? (citedTitle(item.title) + (item.seconds === undefined ? '' : ` · ${audioTime(item.seconds)}`));
    if (item.seconds !== undefined && item.available === false) return <span key={key} title="This citation is unavailable">{shown}</span>;
    return <InlineLink key={key} className={`citation${live ? ' word-in' : ''}`} title={`${item.title}\n${item.sourceName}`} onOpen={() => ground.open(item)}>{shown}</InlineLink>;
  };

  /** Where the words before it came from, as its source's name. The title is in its tooltip. */
  const chip = (item: Cited, key: string): ReactNode => {
    if (!item.sourceName || (item.seconds !== undefined && item.available === false)) return cite(item, key);
    const time = item.seconds === undefined ? '' : ` · ${audioTime(item.seconds)}`;
    return <InlineLink key={key} className={`source-chip${live ? ' word-in' : ''}`} title={`${item.title}\n${item.sourceName}`} label={`${item.title}, ${item.sourceName}${time}`} onOpen={() => ground.open(item)}>
      <span className="source-chip-name">{item.sourceName}</span>{time}
    </InlineLink>;
  };

  /** Holds a reference's place until its title is known, so the line doesn't jump when it arrives. */
  const awaited = (key: string, as: 'title' | 'source') => <span key={key} className={`source-chip is-awaited${as === 'title' ? ' is-title' : ''}`} aria-hidden="true" />;

  const titleOf = (ref: CitationRef) => known.get(citationKey(ref))?.title ?? (running ? null : undefined);

  const plain = (raw: string, prefix: string, lead: string): ReactNode[] => pieces(raw, titleOf, lead).map((piece, index) => {
    const key = `${prefix}-${index}`;
    if (typeof piece === 'string') return text(piece, key);
    const item = known.get(citationKey(piece.ref));
    if (!item) return awaited(key, piece.as);
    return piece.as === 'source' ? chip(item, key) : cite(item, key);
  });

  const single = (value: string): Cited | undefined => {
    const key = singleCitationKey(value);
    return key ? known.get(key) : undefined;
  };

  const webLink = (link: SearchLink, key: string, label?: ReactNode): ReactNode =>
    <InlineLink key={key} className={`citation${live ? ' word-in' : ''}`} title={`${link.title}\n${link.url}`} onOpen={() => ground.openLink(link.url)}>{label ?? link.title}</InlineLink>;

  const inline = (nodes: readonly AnswerInline[], prefix: string, insideLink = false): ReactNode => {
    const out: ReactNode[] = [];
    let trimNextText = 0;
    let lead = '';
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]!;
      const key = `${prefix}-${index}`;
      const before = lead;
      lead = plainText([node]);
      if (node.type === 'text') {
        const value = trimNextText > 0 ? node.text.slice(trimNextText) : node.text;
        trimNextText = 0;
        if (value) out.push(insideLink ? text(value, key) : <Fragment key={key}>{plain(value, key, before)}</Fragment>);
        continue;
      }
      trimNextText = 0;
      if (node.type === 'url') {
        const matched = !insideLink ? links.get(node.url) : undefined;
        out.push(matched ? webLink(matched, key, node.text) : text(node.text, key));
        continue;
      }
      if (node.type === 'link') {
        const hasLabel = plainText(node.children).trim().length > 0;
        if (!insideLink && node.kind === 'citation') {
          const item = known.get(node.target);
          if (item) {
            const label = hasLabel
              ? (item.seconds === undefined
                ? inline(node.children, key, true)
                : <>{inline(node.children, key, true)} · {audioTime(item.seconds)}</>)
              : undefined;
            out.push(cite(item, key, label));
            continue;
          }
        } else if (!insideLink) {
          const link = links.get(node.target);
          if (link) {
            out.push(webLink(link, key, hasLabel ? inline(node.children, key, true) : link.title));
            continue;
          }
        }
        out.push(<Fragment key={key}>{inline(node.children, key, insideLink)}</Fragment>);
        continue;
      }
      if (node.type === 'code') {
        const item = !insideLink ? single(node.text.trim()) : undefined;
        out.push(item ? cite(item, key) : <code key={key} className={live ? 'word-in' : undefined}>{node.text}</code>);
        continue;
      }
      if (node.type === 'strong' || node.type === 'em') {
        // Collapse `**Story Title** (item:ID)` into a single bold or italic citation when the title matches.
        const next = nodes[index + 1];
        const match = !insideLink && next?.type === 'text' ? LEADING_CITE.exec(next.text) : null;
        const item = match ? single((match[1] ?? match[2])!) : undefined;
        if (match && item && sameTitle(plainText(node.children), item.title)) {
          trimNextText = match[0].length;
          const label = inline(node.children, key, true);
          out.push(cite(item, key, node.type === 'strong' ? <strong>{label}</strong> : <em>{label}</em>));
          continue;
        }
        const children = inline(node.children, key, insideLink);
        out.push(node.type === 'strong' ? <strong key={key}>{children}</strong> : <em key={key}>{children}</em>);
        continue;
      }
      out.push(<del key={key}>{inline(node.children, key, insideLink)}</del>);
    }
    return out;
  };

  const parse = (value: string) => parseAnswerInline(value, 0, options);

  /** The references on a `Sources:` line, each as its source's name. */
  const sourceChip = (node: AnswerInline, key: string): ReactNode => {
    const item = node.type === 'text' ? single(node.text) : node.type === 'link' && node.kind === 'citation' ? known.get(node.target) : undefined;
    if (item) return chip(item, key);
    const link = node.type === 'link' ? links.get(node.target) : node.type === 'url' ? links.get(node.url) : undefined;
    if (link) {
      return <InlineLink key={key} className={`source-chip${live ? ' word-in' : ''}`} title={`${link.title}\n${link.url}`} label={`${link.title}, ${siteName(link.url)}`} onOpen={() => ground.openLink(link.url)}>
        <span className="source-chip-name">{siteName(link.url)}</span>
      </InlineLink>;
    }
    return running ? awaited(key, 'source') : plainText([node]);
  };

  /** One line of words. With `quiet`, a label that opens it is set quieter than what it says. */
  const line = (value: string, key: string, quiet: boolean): ReactNode => {
    const nodes = parse(value);
    const from = sourceLine(nodes);
    if (from) {
      return <span className="answer-sources"><span className={`answer-label${live ? ' word-in' : ''}`}>{from.label}</span>{from.sources.map((node, index) => <Fragment key={index}> {sourceChip(node, `${key}-s-${index}`)}</Fragment>)}</span>;
    }
    const labelled = quiet ? leadingLabel(nodes) : null;
    if (!labelled) return inline(nodes, key);
    return <><span className={`answer-label${live ? ' word-in' : ''}`}>{labelled.label}</span>{inline(labelled.rest, `${key}-l`)}</>;
  };

  return { inline: (value: string, key: string) => inline(parse(value), key), line, parse, single };
}

/** A paragraph that is only bold words is a heading the agent didn't mark as one. */
const isBoldLine = (nodes: readonly AnswerInline[]): boolean =>
  nodes.length === 1 && nodes[0]!.type === 'strong' && plainText(nodes).length <= 120 && !/[.:,;]$/.test(plainText(nodes).trim());

/** Every line opens with a label of its own, so bullets beside them would only be more marks to read past. */
const isLabelled = (items: readonly (readonly AnswerInline[])[]): boolean =>
  items.length > 0 && items.every(item => leadingLabel(item) !== null || sourceLine(item) !== null);

function Table({ block, ground }: { block: Extract<AnswerBlock, { type: 'table' }>; ground: Ground }) {
  const { inline, single } = words(ground);
  return (
    <div className="answer-table-wrap">
      <table className="answer-table">
        <thead>
          <tr>{block.headers.map((header, index) => <th key={index}>{inline(header, `h-${index}`)}</th>)}</tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => {
                const cellHasAction = ground.links.size > 0 && /https?:\/\//i.test(cell);
                const lookup = c === 0 && !cellHasAction && !single(cell) ? cell.trim().replace(/^\*\*|\*\*$/g, '').trim().toLowerCase() : '';
                const matched = lookup ? ground.sourcesByName.get(lookup) : undefined;
                return (
                  <td key={c}>
                    {matched
                      ? <button type="button" className="answer-source-link" title={`Open ${matched.name}`} onClick={() => ground.openSource(matched.id)}>{matched.name}</button>
                      : inline(cell, `r-${r}-${c}`)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Bullets({ items, levels, ground }: { items: readonly string[]; levels?: readonly number[] | undefined; ground: Ground }) {
  const { line, parse } = words(ground);
  const labelled = isLabelled(items.map(parse));
  return (
    <ul className={labelled ? 'is-labelled' : undefined}>
      {items.map((item, index) => <li key={index} data-level={levels?.[index] || undefined}>{line(item, `i-${index}`, labelled)}</li>)}
    </ul>
  );
}

const Block = memo(function Block({ block, ground }: { block: AnswerBlock; ground: Ground }) {
  const { inline, line, parse } = words(ground);
  if (block.type === 'paragraph') {
    if (isBoldLine(parse(block.text))) return <h4>{inline(block.text, 'b')}</h4>;
    // Labelled lines written one under another, with no bullets.
    const lines = block.text.split('\n');
    if (lines.length > 1 && isLabelled(lines.map(parse))) return <Bullets items={lines} ground={ground} />;
    return <p>{line(block.text, 'b', true)}</p>;
  }
  if (block.type === 'heading') return block.level <= 2 ? <h3>{inline(block.text, 'b')}</h3> : <h4>{inline(block.text, 'b')}</h4>;
  if (block.type === 'ul') return <Bullets items={block.items} levels={block.levels} ground={ground} />;
  if (block.type === 'ol') return <ol start={block.start > 1 ? block.start : undefined}>{block.items.map((item, index) => <li key={index}>{line(item, `i-${index}`, false)}</li>)}</ol>;
  if (block.type === 'quote') return <blockquote>{inline(block.lines.join('\n'), 'b')}</blockquote>;
  if (block.type === 'code') return <pre><code>{block.text}</code></pre>;
  if (block.type === 'table') return <Table block={block} ground={ground} />;
  return <hr />;
}, (before, after) => before.ground === after.ground && JSON.stringify(before.block) === JSON.stringify(after.block));

/**
 * An answer's words. Only core-verified library citations and exact core-verified web_search links become interactive,
 * and Markdown becomes text formatting only: no HTML, arbitrary links, or images.
 */
export function AnswerText<T extends Cited>({ text, running, cited, links, onOpen }: {
  text: string; running: boolean; cited: readonly T[]; links?: readonly SearchLink[] | undefined; onOpen(item: T): void;
}) {
  const player = usePodcastPlayback();
  const { fail, navigate, sources } = useApp();
  const { shown, live } = useRevealedText(text, running);

  const latest = useRef({ player, fail, navigate, onOpen });
  useEffect(() => { latest.current = { player, fail, navigate, onOpen }; });

  const known = useMemo(() => new Map(cited.map(item => [citationKey(item), item])), [cited]);
  const verifiedLinks = useMemo(() => {
    const map = new Map<string, SearchLink>();
    for (const entry of links ?? []) {
      const safe = safeLink(entry.url);
      if (safe && !map.has(safe)) map.set(safe, { title: entry.title || safe, url: safe });
    }
    return map;
  }, [links]);
  const sourcesByName = useMemo(() => {
    const map = new Map<string, PublicSource>();
    for (const source of sources) {
      const key = source.name.trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, source);
    }
    return map;
  }, [sources]);

  const ground = useMemo<Ground>(() => ({
    known, links: verifiedLinks, sourcesByName, running, live,
    options: verifiedAnswerInlineOptions(verifiedLinks, known),
    open: item => {
      const { player, fail, onOpen } = latest.current;
      if (item.seconds === undefined) { onOpen(item as T); return; }
      const video = item.url ? youtubeUrlAt(item.url, item.seconds) : null;
      if (video) { void openPage(video).catch(fail); return; }
      void player.openPassage(item as Parameters<typeof player.openPassage>[0], item.seconds).catch(fail);
    },
    openLink: url => { void openPage(url).catch(latest.current.fail); },
    openSource: id => latest.current.navigate(`source/${encodeURIComponent(id)}`),
  }), [known, verifiedLinks, sourcesByName, running, live]);

  const settled = !running && shown.length === text.length;
  const blocks = useMemo(() => parseAnswerBlocks((settled ? shown : drawable(shown)).replace(/\n{3,}/g, '\n\n')), [shown, settled]);
  if (!blocks.length) return null;
  return (
    <div className="answer-text answer-md">
      {blocks.map((block, index) => <Block key={`${index}-${block.type}`} block={block} ground={ground} />)}
    </div>
  );
}
