import { forwardRef, Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowUp, ArrowUpRight, AudioLines, BookmarkPlus, CalendarClock, Check, Copy, Globe, Headphones, Plus, RefreshCw, Rss, Square, Trash2, X } from 'lucide-react';
import type { ImageAskAttachment } from '../lib/image-viewer.ts';
import { agentApi, agentFree, ask, askAgain, chooseRuntime, decide, undoChange, markNoticeSeen, setPendingAutomationDraft, startNewChat, stopAsking, stopChat, stopElsewhere, useAgentBusy, useAgentStatus, useBusyElsewhere, useModels, useNoticeSeen, usePlaceChat, useProposalOverlay, useThread, type Exchange, type Proposal } from '../lib/agent.ts';
import { ranOut, runsOut } from '../lib/card-expiry.ts';
import { answerCopy, copyToClipboard, type CopyMessage } from '../lib/chat-copy.ts';
import { useApp, useTask } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import { askOnHome } from '../lib/home-frame.ts';
import { native } from '../lib/native.ts';
import type { AgentRuntimeStatus, AgentScope, CitedItem, ConfirmationCard, ConnectionPlan, DirectoryAddResult, DirectorySearchResult, FeedSearchResult, Item, QuickChange, PublicSource, SearchFeed, SearchLink, SearchFeedAddResult, SuggestedShow, SyncResult } from '../lib/types.ts';
import { api, noteAudioUrl } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import { safeLink, youtubeUrlAt } from '../lib/links.ts';
import { addTitle, showMatch, SUGGESTED_NAMES, suggestionNote } from '../lib/shows.ts';
import { citationKey, citationParts, type CitationRef } from '../../../src/core/citations.ts';
import { parseAnswerBlocks, parseAnswerInline, type AnswerInline, type ParseInlineOptions } from '../lib/answer-markdown.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { audioTime } from '../lib/podcasts.ts';
import { UndoAdMarkers } from './PodcastAdBreaks.tsx';
import { SECTION_NAMES } from '../lib/refresh.ts';
import { singleCitationKey, storedWorkingLabel, unlinkedSearchLinks, verifiedAnswerInlineOptions, workingLabel } from '../lib/live-turn.ts';
import { canRetryLiveExchange, notReadyReason } from '../lib/runtimes.ts';
import { clockText, duration, stepLines, storedActivity, timingSummary, tokenDetail, trailText, type AnswerTiming, type LiveActivity } from '../lib/activity.ts';
import { wasStopped } from '../../../src/core/stopped.ts';
import { Orbit } from './Orbit.tsx';
import { BlueskyGlyph, YouTubeGlyph } from './glyphs.tsx';
import { useMentions } from './Mentions.tsx';
import { ChatListenButton, SpeechConfirmCard } from './ReadAloudControl.tsx';

const ACCOUNT_LOGIN_LABEL: Record<string, string> = {
  'claude-code': 'Claude account',
  codex: 'ChatGPT account',
  'grok-build': 'Grok account',
};

export function loginLabel({ id, method, plan, provider, ready }: AgentRuntimeStatus): string {
  if (!ready) return 'not ready';
  if (id === 'local-model') return provider || 'local server';
  if (method === 'apiKey') return 'API key, billed to that key';
  if (method === 'subscription') return plan ? `${plan} plan` : (ACCOUNT_LOGIN_LABEL[id] ?? 'account');
  return 'signed in';
}

/** Hover detail for the quiet composer footer so hostnames, plans, and version notes stay available without clutter. */
export function runtimeTooltip(runtime: AgentRuntimeStatus): string {
  const parts = [loginLabel(runtime)];
  if (!runtime.versionChecked && runtime.version) {
    parts.push(`version ${runtime.version} (not yet checked by this app)`);
  }
  return parts.join(' · ');
}

const CITED_LENGTH = 72;
/** A long title is cut at a word, so a citation reads as part of the sentence. The whole title is in its tooltip. */
const citedTitle = (title: string) => {
  const words = title.replace(/\s+/g, ' ').trim();
  if (words.length <= CITED_LENGTH) return words;
  const cut = words.slice(0, CITED_LENGTH);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : CITED_LENGTH).replace(/[\s,;:.-]+$/, '')}…`;
};

const normalizeTitleMatch = (value: string): string =>
  value.replace(/\s+/g, ' ').replace(/^["“”'‘’]+|["“”'‘’.,;:!?]+$/g, '').trim().toLowerCase();

function inlinePlainText(nodes: readonly AnswerInline[]): string {
  return nodes.map(node => (
    node.type === 'text' || node.type === 'code'
      ? node.text
      : node.type === 'url'
        ? node.text
        : inlinePlainText(node.children)
  )).join('');
}

const LEADING_PAREN_CITE = /^([ \t]*)\([ \t]*(item:[A-Za-z0-9-]+(?:@\d{1,6}(?:\.\d{1,17})?)?)[ \t]*\)/;
const NEAR_BOTTOM_PX = 140;
const SCROLL_CONTAINER_SELECTOR = '.detail-scroll, .home-answers, .single-scroll, .wiz-helper-thread';
const isNearBottom = (el: Element): boolean => el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
const isWebSearchCard = (card: ConfirmationCard): boolean => /^Search\b/i.test(card.title) && card.changes.some(change => change.startsWith('Query:'));

/**
 * Tracks whether the user was near the bottom BEFORE React commits taller DOM nodes (such as a confirmation card
 * or streamed paragraph), so auto-follow never stops on tall cards and never steals scroll from a scrolled-up reader.
 */
export function useStickToBottom(anchorRef: RefObject<HTMLElement | null>, bindKey?: unknown) {
  const nearBottomRef = useRef(true);
  useEffect(() => {
    const scroller = anchorRef.current?.closest(SCROLL_CONTAINER_SELECTOR);
    if (!scroller) return;
    let lastTop = scroller.scrollTop;
    const onScroll = () => {
      const top = scroller.scrollTop;
      if (isNearBottom(scroller)) {
        nearBottomRef.current = true;
      } else if (top < lastTop - 2) {
        // Only unpin when the reader actually scrolled up, not when tall cards, attachments, or reply buttons mount below.
        nearBottomRef.current = false;
      }
      lastTop = top;
    };
    nearBottomRef.current = isNearBottom(scroller);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [anchorRef, bindKey]);
  return nearBottomRef;
}

/** Scrolls the nearest matching scroll container to the bottom across two animation frames so late-wrapping replies and cards stay in view. */
export function scheduleScrollToBottom(
  anchorRef: RefObject<HTMLElement | null>,
  nearBottomRef: { current: boolean },
  options: { selector?: string; fallbackIntoView?: boolean } = {},
): () => void {
  const { selector = SCROLL_CONTAINER_SELECTOR, fallbackIntoView = false } = options;
  let frame2 = 0;
  const snap = () => {
    const scroller = anchorRef.current?.closest(selector);
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      nearBottomRef.current = true;
    } else if (fallbackIntoView) {
      anchorRef.current?.scrollIntoView({ block: 'end' });
    }
  };
  const frame1 = requestAnimationFrame(() => {
    snap();
    frame2 = requestAnimationFrame(snap);
  });
  return () => {
    cancelAnimationFrame(frame1);
    if (frame2) cancelAnimationFrame(frame2);
  };
}

/**
 * Only core-verified library citations and exact core-verified web_search links become interactive.
 * Markdown renders text-only formatting (no HTML, arbitrary links, or images).
 */
export function AnswerText<T extends CitationRef & { title: string; sourceName: string; url?: string; available?: boolean }>({ text, running, cited, links, onOpen }: {
  text: string; running: boolean; cited: readonly T[]; links?: readonly SearchLink[] | undefined; onOpen(item: T): void;
}) {
  const player = usePodcastPlayback();
  const { fail, navigate, sources } = useApp();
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

  const singleCitation = useCallback((value: string): T | undefined => {
    const key = singleCitationKey(value);
    return key ? known.get(key) : undefined;
  }, [known]);

  const inlineOptions = useMemo<ParseInlineOptions>(
    () => verifiedAnswerInlineOptions(verifiedLinks, known),
    [verifiedLinks, known],
  );

  const renderCitationNode = (item: T, key: string, customLabel?: ReactNode): ReactNode => {
    const label = customLabel ?? (citedTitle(item.title) + (item.seconds === undefined ? '' : ` · ${audioTime(item.seconds)}`));
    if (item.seconds !== undefined && item.available === false) return <span key={key} title="This citation is unavailable">{label}</span>;
    const open = () => {
      if (item.seconds === undefined) { onOpen(item); return; }
      const ytUrl = item.url ? youtubeUrlAt(item.url, item.seconds) : null;
      if (ytUrl) { void openPage(ytUrl).catch(fail); return; }
      void player.openPassage(item, item.seconds).catch(fail);
    };
    return <span key={key} role="link" tabIndex={0} className="citation" title={`${item.title}\n${item.sourceName}`} onClick={open}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } }}>{label}</span>;
  };

  const renderWebLinkNode = (link: SearchLink, key: string, customLabel?: ReactNode): ReactNode => {
    const open = () => { void openPage(link.url).catch(fail); };
    return <span key={key} role="link" tabIndex={0} className="citation" title={`${link.title}\n${link.url}`} onClick={open}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } }}>{customLabel ?? link.title}</span>;
  };

  const renderPlainSegment = (raw: string, prefix: string): ReactNode => {
    const parts = citationParts(raw);
    const out: ReactNode[] = [];
    let consumeClosingParen = false;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      if (typeof part === 'string') {
        let textChunk = part;
        if (consumeClosingParen) {
          consumeClosingParen = false;
          if (textChunk.startsWith(')')) textChunk = textChunk.slice(1);
        }
        // Check if this plain segment ends with `Title (` immediately before a matching citation `(item:ID)`.
        const nextPart = parts[index + 1];
        const afterNext = parts[index + 2];
        if (nextPart && typeof nextPart !== 'string' && typeof afterNext === 'string' && afterNext.startsWith(')')) {
          const item = known.get(citationKey(nextPart));
          if (item && textChunk.trimEnd().endsWith('(')) {
            const openParenAt = textChunk.lastIndexOf('(');
            const beforeParen = textChunk.slice(0, openParenAt);
            const trimmedBefore = beforeParen.trimEnd();
            const titleNorm = normalizeTitleMatch(item.title);
            if (titleNorm && trimmedBefore.length >= item.title.length && normalizeTitleMatch(trimmedBefore.slice(-item.title.length)) === titleNorm) {
              const keptPrefix = trimmedBefore.slice(0, trimmedBefore.length - item.title.length);
              if (keptPrefix) out.push(keptPrefix);
              out.push(renderCitationNode(item, `${prefix}-c-${index}`));
              consumeClosingParen = true;
              index += 1;
              continue;
            }
          }
        }
        if (textChunk) out.push(textChunk);
        continue;
      }
      const item = known.get(citationKey(part));
      if (!item) {
        if (!running) out.push(part.raw);
        continue;
      }
      out.push(renderCitationNode(item, `${prefix}-c-${index}`));
    }
    return out;
  };

  const renderInline = (nodes: readonly AnswerInline[], prefix: string, insideLink = false): ReactNode => {
    const out: ReactNode[] = [];
    let trimNextText = 0;
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]!;
      const key = `${prefix}-${index}`;
      if (node.type === 'text') {
        const textValue = trimNextText > 0 ? node.text.slice(trimNextText) : node.text;
        trimNextText = 0;
        if (textValue) out.push(<Fragment key={key}>{insideLink ? textValue : renderPlainSegment(textValue, key)}</Fragment>);
        continue;
      }
      trimNextText = 0;
      if (node.type === 'url') {
        const matched = !insideLink ? verifiedLinks.get(node.url) : undefined;
        out.push(matched ? renderWebLinkNode(matched, key, node.text) : node.text);
        continue;
      }
      if (node.type === 'link') {
        const hasLabel = inlinePlainText(node.children).trim().length > 0;
        if (!insideLink && node.kind === 'citation') {
          const citedRef = known.get(node.target);
          if (citedRef) {
            const inner = hasLabel
              ? (citedRef.seconds === undefined
                ? renderInline(node.children, key, true)
                : <>{renderInline(node.children, key, true)} · {audioTime(citedRef.seconds)}</>)
              : undefined;
            out.push(renderCitationNode(citedRef, key, inner));
            continue;
          }
        } else if (!insideLink) {
          const verifiedLink = verifiedLinks.get(node.target);
          if (verifiedLink) {
            out.push(renderWebLinkNode(verifiedLink, key, hasLabel ? renderInline(node.children, key, true) : verifiedLink.title));
            continue;
          }
        }
        out.push(<Fragment key={key}>{renderInline(node.children, key, insideLink)}</Fragment>);
        continue;
      }
      if (node.type === 'code') {
        const citedCode = !insideLink ? singleCitation(node.text.trim()) : undefined;
        out.push(citedCode ? renderCitationNode(citedCode, key) : <code key={key}>{node.text}</code>);
        continue;
      }
      if (node.type === 'strong' || node.type === 'em') {
        // Collapse `**Story Title** (item:ID)` into a single bold/italic clickable citation link when the title matches.
        if (!insideLink) {
          const nextNode = nodes[index + 1];
          if (nextNode?.type === 'text') {
            const parenMatch = LEADING_PAREN_CITE.exec(nextNode.text);
            if (parenMatch) {
              const item = singleCitation(parenMatch[2]!);
              if (item && normalizeTitleMatch(inlinePlainText(node.children)) === normalizeTitleMatch(item.title)) {
                trimNextText = parenMatch[0].length;
                const inner = node.type === 'strong'
                  ? <strong>{renderInline(node.children, key, true)}</strong>
                  : <em>{renderInline(node.children, key, true)}</em>;
                out.push(renderCitationNode(item, key, inner));
                continue;
              }
            }
          }
        }
        out.push(node.type === 'strong'
          ? <strong key={key}>{renderInline(node.children, key, insideLink)}</strong>
          : <em key={key}>{renderInline(node.children, key, insideLink)}</em>);
        continue;
      }
      out.push(<del key={key}>{renderInline(node.children, key, insideLink)}</del>);
    }
    return out;
  };
  const blocks = parseAnswerBlocks(text.replace(/\n{3,}/g, '\n\n'));
  const inline = (value: string, key: string) => renderInline(parseAnswerInline(value, 0, inlineOptions), key);
  return (
    <div className="answer-text answer-md">
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        if (block.type === 'paragraph') return <p key={key}>{inline(block.text, key)}</p>;
        if (block.type === 'heading') return block.level <= 2
          ? <h3 key={key}>{inline(block.text, key)}</h3>
          : <h4 key={key}>{inline(block.text, key)}</h4>;
        if (block.type === 'ul') return <ul key={key}>{block.items.map((item, j) => <li key={`${key}-${j}`}>{inline(item, `${key}-${j}`)}</li>)}</ul>;
        if (block.type === 'ol') return <ol key={key} start={block.start > 1 ? block.start : undefined}>{block.items.map((item, j) => <li key={`${key}-${j}`}>{inline(item, `${key}-${j}`)}</li>)}</ol>;
        if (block.type === 'quote') return <blockquote key={key}>{inline(block.lines.join('\n'), key)}</blockquote>;
        if (block.type === 'code') return <pre key={key}><code>{block.text}</code></pre>;
        if (block.type === 'table') {
          return (
            <div key={key} className="answer-table-wrap">
              <table className="answer-table">
                <thead>
                  <tr>{block.headers.map((header, j) => <th key={`${key}-h-${j}`}>{inline(header, `${key}-h-${j}`)}</th>)}</tr>
                </thead>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={`${key}-r-${r}`}>
                      {row.map((cell, c) => {
                        const cellHasAction = verifiedLinks.size > 0 && /https?:\/\//i.test(cell);
                        const lookup = c === 0 && !cellHasAction && !singleCitation(cell) ? cell.trim().replace(/^\*\*|\*\*$/g, '').trim().toLowerCase() : '';
                        const matched = lookup ? sourcesByName.get(lookup) : undefined;
                        return (
                          <td key={`${key}-r-${r}-c-${c}`}>
                            {matched
                              ? <button type="button" className="answer-source-link" title={`Open ${matched.name}`} onClick={() => navigate(`source/${encodeURIComponent(matched.id)}`)}>{matched.name}</button>
                              : inline(cell, `${key}-r-${r}-c-${c}`)}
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
        return <hr key={key} />;
      })}
    </div>
  );
}

/** Copies, then says so in the window's notice. Words still being fetched can be passed as a promise. */
export function useCopy(): (words: string | Promise<string>, done?: string) => Promise<boolean> {
  const { announce } = useApp();
  return useCallback((words: string | Promise<string>, done = 'Copied.') => copyToClipboard(words).then(
    () => { announce(done); return true; },
    () => { announce('Could not copy. Select the text instead.'); return false; },
  ), [announce]);
}

/** A small copy button under a message. It shows a check for a moment once the words are on the clipboard. */
function CopyButton({ label, done, words }: { label: string; done: string; words(): string }) {
  const copy = useCopy();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button type="button" className="message-action" title={label} aria-label={label} onClick={() => void copy(words(), done).then(setCopied)}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

const isWordChar = (char: string | undefined) => Boolean(char && /[\p{L}\p{N}]/u.test(char));

/** Highlights @people, #tags, folder/note references, and known source names inside the user's message bubble. */
function renderQuestionText(text: string, sources: readonly PublicSource[]): ReactNode {
  const ranges: { start: number; end: number }[] = [];
  const addRange = (start: number, end: number) => {
    if (end <= start) return;
    if (ranges.some(r => start < r.end && end > r.start)) return;
    ranges.push({ start, end });
  };
  const tokenRe = /(?:^|[\s(“"'])((?:@[^\s@.,!?;:)\]"']+(?:@[^\s@.,!?;:)\]"']+)?)|(?:#[^\s#.,!?;:)\]"']+)|(?:(?:folder|note)\s+"[^"\n]{1,120}"))/giu;
  for (const match of text.matchAll(tokenRe)) {
    const token = match[1];
    if (!token || match.index === undefined) continue;
    const start = match.index + match[0].length - token.length;
    addRange(start, start + token.length);
  }
  const lower = text.toLowerCase();
  const names = [...new Set(sources.map(s => s.name.trim()).filter(name => name.length >= 3))]
    .sort((a, b) => b.length - a.length);
  for (const name of names) {
    const needle = name.toLowerCase();
    let pos = 0;
    while (pos < lower.length) {
      const hit = lower.indexOf(needle, pos);
      if (hit === -1) break;
      const end = hit + name.length;
      if (!isWordChar(text[hit - 1]) && !isWordChar(text[end])) {
        addRange(hit, end);
      }
      pos = end;
    }
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    const { start, end } = ranges[i]!;
    if (start > cursor) out.push(text.slice(cursor, start));
    out.push(<span key={i} className="chat-mention">{text.slice(start, end)}</span>);
    cursor = end;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

/** What the person asked, set apart from the answer. */
export const Question = forwardRef<HTMLDivElement, { text: string; found?: boolean }>(function Question({ text, found = false }, ref) {
  const { sources } = useApp();
  const content = useMemo(() => renderQuestionText(text, sources), [text, sources]);
  return (
    <div ref={ref} className={`question${found ? ' is-found' : ''}`}>
      <h2 className="question-text">{content}</h2>
      <div className="message-actions"><CopyButton label="Copy question" done="Question copied." words={() => text} /></div>
    </div>
  );
});

function noteTitleFrom(question: string | undefined, text: string): string {
  const source = (question?.trim() || text.split('\n').map(line => line.trim()).find(Boolean) || 'Agent note').replace(/\s+/g, ' ');
  return source.length <= 120 ? source : `${source.slice(0, 117).trimEnd()}…`;
}

/** Saves an answer directly to Notes, preserving item citations so they stay clickable. */
function SaveNoteButton({ title, body }: { title?: string | undefined; body: string }) {
  const { announce, fail } = useApp();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const busy = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => { if (timer.current !== undefined) clearTimeout(timer.current); }, []);
  const save = async () => {
    const trimmed = body.trim();
    if (!trimmed || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const truncated = trimmed.length > 12_000;
      await api('/notes', { method: 'POST', body: { title: noteTitleFrom(title, trimmed), body: truncated ? `${trimmed.slice(0, 11_990).trimEnd()}…` : trimmed } });
      window.dispatchEvent(new Event('fn:notes-changed'));
      setSaved(true);
      announce(truncated ? 'Saved to Notes (truncated to 12,000 characters).' : 'Saved to Notes.');
      if (timer.current !== undefined) clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaved(false), 1800);
    } catch (error) { fail(error); } finally { busy.current = false; setSaving(false); }
  };
  return (
    <button type="button" className={`message-action${saved ? ' is-done' : ''}`} disabled={saving} title={saved ? 'Saved to Notes' : 'Save as note'} aria-label={saved ? 'Saved to Notes' : 'Save as note'} onClick={() => void save()}>
      {saved ? <Check size={13} /> : <BookmarkPlus size={13} />}
    </button>
  );
}

/** An answer's own tools, under it. */
export function AnswerActions({ message, rawText, noteTitle, speechId, openInAgent, automatePrompt, automateTarget = 'note', timing }: { message: CopyMessage; rawText?: string | undefined; noteTitle?: string | undefined; speechId?: string | undefined; openInAgent?: string | undefined; automatePrompt?: string | undefined; automateTarget?: 'note' | 'home' | 'chat' | undefined; timing?: AnswerTiming | undefined }) {
  const [stepsShown, setStepsShown] = useState(false);
  const stepsId = useId();
  const steps = timing ? stepLines(timing) : [];
  const { navigate } = useApp();
  const body = (rawText ?? message.text).trim();
  const resolvedSpeechId = speechId ?? `chat:${noteTitle ?? ''}:${body.slice(0, 64)}`;
  const automate = () => {
    const prompt = automatePrompt?.trim();
    if (!prompt) return;
    setPendingAutomationDraft({ name: noteTitleFrom(prompt, prompt).slice(0, 80), instruction: prompt, target: automateTarget });
    navigate('automations/new');
  };
  return (
    <div className="answer-actions-wrap">
      <div className="message-actions">
        <CopyButton label="Copy answer" done="Answer copied." words={() => answerCopy(message)} />
        {body && <ChatListenButton targetId={resolvedSpeechId} title={noteTitleFrom(noteTitle, body)} text={body} />}
        {body && <SaveNoteButton title={noteTitle} body={body} />}
        {automatePrompt?.trim() && <button type="button" className="message-action" title="Turn into an automation" aria-label="Turn into an automation" onClick={automate}><CalendarClock size={13} /></button>}
        {openInAgent && <a className="message-action" href={`#agent/${encodeURIComponent(openInAgent)}`} title="Open in Agent" aria-label="Open in Agent"><ArrowUpRight size={13} /></a>}
        {timing && (
          <span className="answer-timing">
            <span title={tokenDetail(timing) ?? undefined}>{timingSummary(timing)}</span>
            {steps.length > 0 && <button type="button" className="text-btn" aria-expanded={stepsShown} aria-controls={stepsId} onClick={() => setStepsShown(shown => !shown)}>{stepsShown ? 'Hide steps' : 'Steps'}</button>}
          </span>
        )}
      </div>
      {stepsShown && steps.length > 0 && <ol id={stepsId} className="answer-steps">{steps.map((line, index) => <li key={index}>{line}</li>)}</ol>}
      {body && <SpeechConfirmCard targetId={resolvedSpeechId} compact />}
    </div>
  );
}

/** An answer still showing from the stream, as words to copy. */
const exchangeCopy = (exchange: Exchange): CopyMessage => ({
  role: 'assistant', text: exchange.text, error: exchange.error,
  citations: exchange.citations,
  cards: exchange.proposals.map(({ card, state, message }) => ({ title: card.title, changes: card.changes, state, outcome: message })),
});

const SETTLED: Partial<Record<Proposal['state'], string>> = { applied: 'Done.', declined: 'Not changed.', expired: 'This ran out, and nothing was changed. Ask again if you still want it.' };

/** The longest a browser's timer can wait. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const LEVEL_LABEL: Partial<Record<ConfirmationCard['level'], string>> = { outbound: 'Uses the web', cost: 'Can cost money', send: 'Under your name', removes: 'Removes stored items' };

/**
 * What the agent wants to do, put to the person as a choice. The words are the app's own account of what happens, never
 * the model's, so a misled model can't misdescribe what a click does.
 */
/**
 * `answering` says the answer this card came with is still being written. A card can be answered at once all the same:
 * a yes to a search waits on the server for those last words, then runs, so the buttons never wait.
 */
export function ProposalCard({ card, state: given, decision, message, notice, answering = false, chatId, audioNoteId, queueChanged, onChoose }: { card: ConfirmationCard; state: Proposal['state']; decision?: 'apply' | 'decline' | undefined; message: string | null; notice?: string | null | undefined; answering?: boolean | undefined; chatId?: string | null | undefined; audioNoteId?: string | undefined; queueChanged?: boolean | undefined; onChoose(decision: 'apply' | 'decline'): void }) {
  const { announce, fail, navigate } = useApp();
  const [audioRemoved, setAudioRemoved] = useState(false);
  const [removingAudio, setRemovingAudio] = useState(false);
  const [lapsed, setLapsed] = useState(() => ranOut(card.expiresAt));
  // One that runs out while it's on screen says so then, rather than when it's clicked.
  const state = given === 'open' && lapsed ? 'expired' : given;
  useEffect(() => {
    if (state !== 'open') return;
    const look = () => { if (ranOut(card.expiresAt)) setLapsed(true); };
    const timer = setTimeout(look, Math.min(Math.max(0, Date.parse(card.expiresAt) - Date.now()) + 50, MAX_TIMER_MS));
    // A timer doesn't count time asleep.
    window.addEventListener('focus', look);
    return () => { clearTimeout(timer); window.removeEventListener('focus', look); };
  }, [card.expiresAt, state]);
  const until = state === 'open' ? runsOut(card.expiresAt) : null;
  const open = state === 'open' || state === 'working';
  // Yes and No can't be pressed once one is, and then they go. Focus stays on the card, so the keyboard carries on from it.
  const root = useRef<HTMLDivElement>(null);
  const chose = useRef(false);
  const choose = (choice: 'apply' | 'decline') => { chose.current = true; onChoose(choice); };
  useEffect(() => {
    if (state === 'open' || !chose.current) return;
    if (state !== 'working') chose.current = false;
    const at = document.activeElement;
    if (!at || at === document.body || (at instanceof HTMLButtonElement && at.disabled && root.current?.contains(at))) root.current?.focus({ preventScroll: true });
  }, [state]);
  const isWebSearch = isWebSearchCard(card);
  const level = isWebSearch && card.level === 'outbound' ? 'Web search' : LEVEL_LABEL[card.level];
  const isAudioCost = !isWebSearch && card.level === 'cost' && /audio/i.test(card.title);
  const declining = state === 'working' && decision === 'decline';
  const applying = state === 'working' && !declining;
  const removeAudio = async () => {
    if (!audioNoteId || removingAudio) return;
    setRemovingAudio(true);
    try {
      await agentApi(`/notes/${encodeURIComponent(audioNoteId)}/audio`, { method: 'DELETE' });
      setAudioRemoved(true);
      window.dispatchEvent(new Event('fn:notes-changed'));
      announce('Audio briefing removed.');
    } catch (error) { fail(error); } finally { setRemovingAudio(false); }
  };
  return (
    <div ref={root} tabIndex={-1} role="group" aria-label={card.title} className={`proposal proposal-${card.level} is-${state}`}>
      {level && <p className="proposal-cost-label">{level}</p>}
      <p className="proposal-title">{card.title.replace(/[.!?]?$/, '?')}</p>
      <ul>{card.changes.map(change => <li key={change}>{change}</li>)}</ul>
      {/* On every card made after reading, and amber only where a yes spends, sends, or removes, so amber keeps meaning something. */}
      {card.afterReading && open && (isWebSearch
        ? <p className="proposal-note">Suggested after reading an article. Check the query above before searching.</p>
        : <p className={['cost', 'send', 'removes'].includes(card.level) ? 'proposal-warning' : 'proposal-note'}>The agent had read feed text when it suggested this, and that text can try to steer it. Apply this only if it's what you asked for.</p>)}
      {open ? (
        <>
          <div className="actions">
            <button
              type="button"
              className="reply reply-yes"
              disabled={state === 'working'}
              onClick={() => choose('apply')}
            >
              {applying
                ? <><RefreshCw size={13} className="spinning" aria-hidden="true" /> {isAudioCost ? 'Generating audio…' : isWebSearch ? 'Searching…' : 'Working…'}</>
                : card.level === 'cost' ? 'Yes, approve the cost' : card.level === 'send' ? 'Yes, send it' : card.level === 'removes' ? 'Yes, remove them' : 'Yes'}
            </button>
            <button type="button" className="reply" disabled={state === 'working'} onClick={() => choose('decline')}>
              {declining ? 'Declining…' : 'No'}
            </button>
          </div>
          {applying && isAudioCost && <p className="hint" role="status">Synthesizing speech and saving MP3…</p>}
          {applying && isWebSearch && (answering
            // Stop here would stop the answer, which only lets the search start sooner, so it isn't offered until the search runs.
            ? <p className="hint" role="status">Searches as soon as this answer ends.</p>
            : (
              <p className="hint" role="status">
                Running web search…{' '}
                <button type="button" className="text-btn working-stop" onClick={() => void stopChat(chatId ?? null).catch(fail)}>Stop</button>
              </p>
            ))}
          {state === 'open' && notice && <p className="hint" role="status">{notice}</p>}
          {until && <p className="hint">{until}</p>}
        </>
      ) : state === 'failed' ? <p className="error-text" role="alert">{message}</p> : <p className="proposal-outcome">{message ?? SETTLED[state]}</p>}
      {state === 'applied' && audioNoteId && (
        audioRemoved
          ? <p className="hint">Audio briefing removed.</p>
          : (
            <div className="proposal-audio">
              <audio controls crossOrigin="anonymous" preload="metadata" aria-label="Audio briefing" src={noteAudioUrl(audioNoteId)} />
              <div className="proposal-audio-actions">
                <button type="button" className="btn btn-small" onClick={() => navigate(`agent/note/${encodeURIComponent(audioNoteId)}`)}><Headphones size={13} aria-hidden="true" /> Open note</button>
                <button type="button" className="btn btn-small" disabled={removingAudio} onClick={() => void removeAudio()}><Trash2 size={13} aria-hidden="true" /> {removingAudio ? 'Removing…' : 'Remove audio'}</button>
              </div>
            </div>
          )
      )}
      {state === 'applied' && queueChanged && (
        <div className="proposal-next">
          <button type="button" className="btn btn-small" onClick={() => window.dispatchEvent(new Event('fn:open-up-next'))}>Open Up Next</button>
        </div>
      )}
      {state === 'applied' && card.markerUndo && <UndoAdMarkers {...card.markerUndo} />}
    </div>
  );
}

/** Shows the agent is working, and on what. A model can go quiet for a minute, and a Stop button alone doesn't say so. */
export function Working({ tool, label, onStop, className = 'working', size = 26 }: { tool: string | null; label?: string | undefined; onStop?: (() => void) | undefined; className?: string; size?: number }) {
  return (
    <p className={className} role="status">
      <Orbit size={size} />
      <span>{label ?? workingLabel(tool)}…</span>
      {onStop && <button type="button" className="text-btn working-stop" onClick={onStop}>Stop</button>}
    </p>
  );
}

/**
 * What the answer is doing now, in the server's words, with how long this step and the whole answer have taken, and the
 * steps before it underneath. Only the step is announced, because a timer read out every second would drown everything.
 */
export function ActivityLine({ activity, onStop }: { activity: LiveActivity; onStop?: (() => void) | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const trail = trailText(activity.steps);
  return (
    <div className="activity">
      <p className="activity-line">
        <Orbit size={26} />
        <span role="status">{activity.now.label}</span>
        <span className="activity-time" aria-hidden="true">{duration(now - Date.parse(activity.now.since), true)}</span>
        {onStop && <button type="button" className="text-btn working-stop" onClick={onStop}>Stop</button>}
        <span className="activity-total" aria-hidden="true">{clockText(now - Date.parse(activity.startedAt))}</span>
      </p>
      {trail && <p className="activity-trail">{trail}</p>}
    </div>
  );
}

/** The replies the agent offered, as buttons, and a way to type your own. A click sends that reply as the person's answer. */
export function Replies({ threadKey }: { threadKey: string }) {
  const thread = useThread(threadKey);
  const busy = useAgentBusy();
  const offered = thread?.replies;
  if (!offered || busy || thread.exchanges.some(exchange => exchange.running)) return null;
  // Home's field is out of the way while an item is open, and Home brings it back.
  const typeOwn = () => threadKey.startsWith('home:') ? askOnHome() : (document.querySelector<HTMLElement>(`[data-ask-field="${CSS.escape(threadKey)}"]`) ?? document.querySelector<HTMLElement>('[data-ask-field]'))?.focus();
  return (
    <div className="replies" role="group" aria-label="Suggested replies">
      {offered.replies.map(reply => <button key={reply} type="button" className="reply" onClick={() => void agentFree().then(free => { if (free) void ask(threadKey, offered.scope, reply, offered.runtime, offered.model, true); })}>{reply}</button>)}
      <button type="button" className="reply reply-own" onClick={typeOwn}>Type my own</button>
    </div>
  );
}

const hostOf = (address: string) => { try { return new URL(address).hostname.replace(/^www\./, ''); } catch { return address; } };

/** A search result that looks like a feed. The core checks it's one this answer found, reads it, and adds it only if it's an RSS or Atom feed. */
function SearchFeedRow({ feed, chatId, messageId }: { feed: SearchFeed; chatId: string | null; messageId: string | undefined }) {
  const { announce, loadSources, loadStatus, sources } = useApp();
  const [busy, run] = useTask();
  const [added, setAdded] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // From the live list, so the row stays right if the source is removed afterwards.
  const shown = added !== null && sources.some(source => source.id === added);
  const add = () => void run(async () => {
    if (!chatId || !messageId) return;
    setProblem(null);
    const outcome = await agentApi<SearchFeedAddResult>(`/agent/chats/${encodeURIComponent(chatId)}/feeds`, { method: 'POST', body: { messageId, url: feed.url } });
    if (outcome.status === 'refused') { setProblem(outcome.message); return; }
    setAdded(outcome.source.id);
    await Promise.all([loadSources(), loadStatus()]);
    announce(outcome.existing ? `${outcome.source.name} is already in your library.` : outcome.itemsCollected === undefined ? `${outcome.source.name} added.` : `${outcome.source.name} added · ${plural(outcome.itemsCollected, 'new item')}.`);
  });
  return (
    <li className="dir-row">
      <span className="tile" aria-hidden="true"><Rss size={16} /></span>
      <div className="dir-copy"><strong title={feed.title}>{feed.title}</strong><span className={problem ? 'dir-wrap' : undefined} title={problem ? undefined : feed.url}>{problem ?? hostOf(feed.url)}</span></div>
      <div className="dir-trailing">{shown
        ? <span className="dir-added"><Check size={14} />Added</span>
        : <button type="button" className="icon-btn icon-btn-large" disabled={busy || !chatId || !messageId} aria-label={`Add ${feed.title}`} title={`Add ${feed.title}`} onClick={add}>{busy ? <RefreshCw size={16} className="spinning" /> : <Plus size={18} />}</button>}</div>
    </li>
  );
}

/**
 * Websites, podcasts, channels, and Bluesky people the agent named, each with an add button. What the agent gave is the
 * model's, so nothing goes out until a click, and the button shows all of it. A podcast or channel is searched for by the
 * very name shown, and the one with that name added, or what was found listed to choose from. A website is read at the
 * address shown, and a Bluesky person at the handle shown, the same way as typing either in Connections. The note says
 * who gets what.
 *
 * Add all first lists every name and address it will add, then presses each row's own button in turn, so each is looked up
 * exactly as a click on it would be, one at a time. One that needs a choice stops there and shows its choices.
 */
export function SuggestedShows({ shows, label }: { shows: SuggestedShow[]; label?: string | undefined }) {
  const presses = useRef(new Map<string, () => Promise<boolean>>());
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const { announce } = useApp();
  const keyOf = (show: SuggestedShow) => `${show.kind} ${show.address ?? show.name}`;
  // Only what isn't in the library yet, so the list and the count say what Add all would do now.
  const left = shows.filter(show => !done.has(keyOf(show)));
  const addAll = async () => {
    setConfirming(false);
    setAdding(true);
    let added = 0;
    try { for (const show of left) if (await presses.current.get(keyOf(show))?.()) added += 1; }
    finally { setAdding(false); }
    announce(added === left.length ? `Added all ${left.length}.` : `Added ${added} of ${left.length}. The rest say why, or which to choose.`);
  };
  return (
    <div className="suggested-shows">
      {label && <p className="answer-list-label">{label}</p>}
      <ul className="found-feeds" aria-label="Sources to add">{shows.map(show => <ShowRow key={keyOf(show)} show={show} adding={adding} onAdded={() => setDone(previous => new Set([...previous, keyOf(show)]))} press={press => { if (press) presses.current.set(keyOf(show), press); else presses.current.delete(keyOf(show)); }} />)}</ul>
      {(left.length > 1 || adding) && !confirming && <div className="add-all"><button type="button" className="btn btn-small" disabled={adding} onClick={() => setConfirming(true)}>{adding ? <><RefreshCw size={14} className="spinning" />Adding…</> : <><Plus size={14} />Add all {left.length}</>}</button></div>}
      {confirming && left.length > 0 && <div className="add-all-confirm" role="group" aria-label="Add all">
        <p>Add these {left.length}, each the way its own button would?</p>
        <ul>{left.map(show => <li key={keyOf(show)}><strong>{show.name}</strong>{show.kind === 'website' ? ` · ${show.address}` : show.kind === 'bluesky' ? ` · @${show.address}` : ` · ${SUGGESTED_NAMES[show.kind]}`}</li>)}</ul>
        <div className="form-buttons"><button type="button" className="btn" onClick={() => setConfirming(false)}>Cancel</button><button type="button" className="btn btn-primary" onClick={() => void addAll()}>Add {left.length}</button></div>
      </div>}
      <p className="hint">{suggestionNote(shows.map(show => show.kind))}</p>
    </div>
  );
}

const KIND_ICONS = { podcast: AudioLines, youtube: YouTubeGlyph, website: Rss, bluesky: BlueskyGlyph } as const;

function ShowRow({ show, adding, press, onAdded }: { show: SuggestedShow; adding: boolean; press(press: (() => Promise<boolean>) | null): void; onAdded(): void }) {
  const { announce, loadSources, loadStatus, sources } = useApp();
  const [busy, run] = useTask();
  const [added, setAdded] = useState<string | null>(null);
  const [choices, setChoices] = useState<FeedSearchResult[] | null>(null);
  const [options, setOptions] = useState<NonNullable<ConnectionPlan['choices']> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Set the moment a source is added, for Add all, which can't wait for the row to draw again.
  const made = useRef<string | null>(null);
  // From the live list, so the row stays right if the source is removed afterwards.
  const shown = added !== null && sources.some(source => source.id === added);
  const finish = async (source: { id: string; name: string }, existing: boolean) => {
    let refreshed: { items: SyncResult[] } | null = null;
    // A refresh already in progress is fine: the next one collects this source.
    if (!existing) try { refreshed = await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body: { sourceId: source.id } }); } catch { /* Reported on the source. */ }
    made.current = source.id;
    onAdded();
    setAdded(source.id);
    setChoices(null);
    setOptions(null);
    await Promise.all([loadSources(), loadStatus()]).catch(() => {});
    announce(existing ? `${source.name} is already in your library.` : refreshed ? `${source.name} added · ${plural(refreshed.items.reduce((count, item) => count + item.inserted, 0), 'new item')}.` : `${source.name} added.`);
  };
  const add = async (found: FeedSearchResult) => {
    if (found.added && found.sourceId) { made.current = found.sourceId; onAdded(); setAdded(found.sourceId); setChoices(null); announce(`${found.name} is already in your library.`); return; }
    const outcome = await api<DirectoryAddResult>('/directory/add', { method: 'POST', body: { kind: show.kind, feedUrl: found.feedUrl } });
    if (outcome.status === 'refused') { setProblem(outcome.message); return; }
    await finish(outcome.source, outcome.existing);
  };
  // A website or person is planned as if it had been typed in Connections, and only what the button shows is sent.
  const plan = async (input: string, kind?: string) => {
    const found = await api<ConnectionPlan>('/connections/plan', { method: 'POST', body: { input, ...(kind ? { kind } : {}) } });
    if (found.source && !found.requirements.some(requirement => requirement.required && !requirement.configured)) {
      const before = new Set(sources.map(source => source.id));
      const source = await api<PublicSource>('/sources', { method: 'POST', body: found.source });
      await finish(source, before.has(source.id));
    } else if (found.choices?.length) setOptions(found.choices);
    else setProblem(found.message);
  };
  const lookNow = () => run(async () => {
    setProblem(null);
    if (show.kind === 'website' || show.kind === 'bluesky') { await plan(show.address ?? '', show.kind === 'bluesky' ? 'bluesky' : undefined); return; }
    const found = await api<DirectorySearchResult>('/directory/search', { method: 'POST', body: { query: show.name, kind: show.kind } });
    const next = showMatch(show.name, found.items, show.id);
    if ('add' in next) await add(next.add);
    else if (next.choose.length) setChoices(next.choose);
    else setProblem(`${found.provider} has nothing called that.`);
  });
  const look = () => void lookNow();
  // Add all presses this row's button, unless it's added already or waiting on a choice. True when it ends up added.
  const waiting = Boolean(choices || options);
  useEffect(() => {
    press(async () => {
      if (made.current) return true;
      if (waiting) return false;
      await lookNow();
      return made.current !== null;
    });
    return () => press(null);
  }); // Re-registered each render, so Add all always presses the row as it is now.
  const pick = (found: FeedSearchResult) => void run(async () => { setProblem(null); await add(found); });
  const choose = (option: NonNullable<ConnectionPlan['choices']>[number]) => void run(async () => { setProblem(null); setOptions(null); await plan(option.input, option.kind); });
  const Icon = KIND_ICONS[show.kind];
  const where = show.kind === 'website' ? show.address : show.kind === 'bluesky' ? `@${show.address}` : null;
  return (
    <li className="show-row">
      <div className="dir-row">
        <span className="tile" aria-hidden="true"><Icon size={16} /></span>
        <div className="dir-copy"><strong title={show.name}>{show.name}</strong><span className={problem ? 'dir-wrap' : where ? 'dir-wrap dir-address' : undefined} title={where ?? undefined}>{problem ?? (choices || options ? 'Which one?' : [where, SUGGESTED_NAMES[show.kind]].filter(Boolean).join(' · '))}</span></div>
        <div className="dir-trailing">{shown
          ? <span className="dir-added"><Check size={14} />Added</span>
          : !choices && !options && <button type="button" className="icon-btn icon-btn-large" disabled={busy || adding} aria-label={`Add ${show.name}`} title={addTitle(show)} onClick={look}>{busy ? <RefreshCw size={16} className="spinning" /> : <Plus size={18} />}</button>}
        </div>
      </div>
      {choices && !shown && (
        <ul className="show-choices" aria-label={`Shows called ${show.name}`}>
          {choices.map(found => (
            <li key={found.id} className="dir-row">
              <div className="dir-copy"><strong title={found.name}>{found.name}</strong><span>{[found.author, found.genre].filter(Boolean).join(' · ') || ' '}</span></div>
              <div className="dir-trailing">
                <button type="button" className="icon-btn icon-btn-large" disabled={busy} aria-label={`Add ${found.name}${found.author ? ` by ${found.author}` : ''}`} title={`Add ${found.name}`} onClick={() => pick(found)}><Plus size={18} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {options && !shown && (
        <ul className="show-choices" aria-label={`Feeds found for ${show.name}`}>
          {options.map(option => (
            <li key={`${option.kind} ${option.input}`} className="dir-row">
              <div className="dir-copy"><strong title={option.input}>{option.label}</strong><span>{SECTION_NAMES[option.kind] ?? option.kind}</span></div>
              <div className="dir-trailing">
                <button type="button" className="icon-btn icon-btn-large" disabled={busy} aria-label={`Add ${option.label}`} title={`Add ${option.label}`} onClick={() => choose(option)}><Plus size={18} /></button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Feeds an answer's web searches found, each with an add button. */
function SearchFeeds({ feeds, chatId, messageId }: { feeds: SearchFeed[]; chatId: string | null; messageId: string | undefined }) {
  return (
    <div className="answer-card-group">
      <p className="answer-list-label">Feeds found</p>
      <ul className="found-feeds" aria-label="Feeds the search found">{feeds.map(feed => <SearchFeedRow key={feed.url} feed={feed} chatId={chatId} messageId={messageId} />)}</ul>
    </div>
  );
}

/** Verified web search results returned directly by the core's web_search tool, excluding any already linked inline in the answer. */
function SearchLinks({ links, feeds, text, cited }: { links: SearchLink[]; feeds?: SearchFeed[] | undefined; text?: string | undefined; cited?: readonly CitationRef[] | undefined }) {
  const { fail } = useApp();
  const { items: shown, inlineCount } = unlinkedSearchLinks(links, feeds, text, cited);
  if (!shown.length) return null;
  return (
    <div className="answer-card-group">
      <p className="answer-list-label">{inlineCount > 0 ? 'More results' : 'Search results'}</p>
      <ul className="found-feeds" aria-label="Web search results">
        {shown.map(link => {
          const safe = safeLink(link.url)!;
          const open = () => { void openPage(safe).catch(fail); };
          return (
            <li key={safe} className="dir-row">
              <span className="tile" aria-hidden="true"><Globe size={16} /></span>
              <div className="dir-copy">
                <strong title={link.title}>{link.title}</strong>
                <span title={safe}>{hostOf(safe)}</span>
              </div>
              <div className="dir-trailing">
                <button type="button" className="icon-btn icon-btn-large" aria-label={`Open ${link.title}`} title={`Open ${safe}`} onClick={open}>
                  <ArrowUpRight size={17} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Renders an answer's discovered feeds, unlinked verified web search results, and suggested shows once complete. */
export function AnswerAttachments({ ready, feeds, links, shows, text, cited, chatId, messageId }: {
  ready: boolean;
  feeds?: SearchFeed[] | undefined;
  links?: SearchLink[] | undefined;
  shows?: SuggestedShow[] | undefined;
  text?: string | undefined;
  cited?: readonly CitationRef[] | undefined;
  chatId: string | null;
  messageId: string | undefined;
}) {
  if (!ready) return null;
  return (
    <>
      {feeds && feeds.length > 0 && <SearchFeeds feeds={feeds} chatId={chatId} messageId={messageId} />}
      {links && links.length > 0 && <SearchLinks links={links} feeds={feeds} text={text} cited={cited} />}
      {shows && shows.length > 0 && <SuggestedShows shows={shows} label="Follow in your library" />}
    </>
  );
}

/** Ensures the active runtime appears in the switcher list even while temporarily unavailable. */
export function runtimeChoices(runtime: AgentRuntimeStatus, choices?: readonly AgentRuntimeStatus[]): AgentRuntimeStatus[] {
  if (!choices?.length) return [];
  return choices.some(entry => entry.id === runtime.id) ? [...choices] : [runtime, ...choices];
}

/** Agent runtime switcher `<select>` shared across FirstUseNotice, AskField, and Agent Composer. */
export function RuntimeSelect({ runtime, choices, disabled, title }: {
  runtime: AgentRuntimeStatus;
  choices: readonly AgentRuntimeStatus[];
  disabled?: boolean;
  title?: string;
}) {
  return (
    <select className="ask-runtime" aria-label="Agent" title={title} value={runtime.id} disabled={disabled} onChange={event => chooseRuntime(event.currentTarget.value)}>
      {choices.map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.ready ? '' : ' (unavailable)'}</option>)}
    </select>
  );
}

/** A change the agent made at once, because the person asked for it by name, with one click to take it back. The core decides what Undo does. */
export function ChangeMade({ change, onUndo }: { change: QuickChange; onUndo(): Promise<boolean> }) {
  const { announce, loadSources, loadStatus } = useApp();
  const [busy, run] = useTask();
  const undo = () => void run(async () => {
    if (!await onUndo()) return;
    await Promise.all([loadSources(), loadStatus()]);
    announce('Undone.');
  });
  return (
    <div className="change-made">
      <Check size={14} aria-hidden="true" />
      <p>{change.undone ? `Undone: ${change.text}` : change.text}{change.problem && <span className="error-text" role="alert"> {change.problem}</span>}</p>
      {!change.undone && !change.problem && <button type="button" className="btn btn-small" disabled={busy} onClick={undo}>Undo</button>}
    </div>
  );
}

function LiveProposalCard({ threadKey, chatId, exchangeId, exchangeRunning, proposal, onChanged }: {
  threadKey: string;
  chatId: string | null;
  exchangeId: number;
  exchangeRunning: boolean;
  proposal: Proposal;
  onChanged(item?: Item, removed?: { itemId?: string; sourceId?: string }): void;
}) {
  const overlay = useProposalOverlay(proposal.card.id);
  const state = overlay?.state ?? proposal.state;
  const decision = overlay?.decision ?? proposal.decision;
  const message = overlay ? overlay.message : proposal.message;
  const notice = overlay ? overlay.notice : proposal.notice;
  const audioNoteId = overlay?.audioNoteId ?? proposal.audioNoteId;
  const queueChanged = overlay?.queueChanged ?? proposal.queueChanged;
  return (
    <ProposalCard
      card={proposal.card}
      state={state}
      decision={decision}
      message={message}
      notice={notice}
      answering={exchangeRunning}
      chatId={chatId}
      audioNoteId={audioNoteId}
      queueChanged={queueChanged}
      onChoose={chosen => void decide(threadKey, exchangeId, proposal.card, chosen).then(outcome => { if (outcome.status === 'applied') onChanged(outcome.item, outcome.removed); })}
    />
  );
}

/** Why an answer isn't a whole one. The person's own Stop is said plainly, and only a failure looks like one. */
export function AnswerEnded({ error, onAgain }: { error: string; onAgain?: (() => void) | undefined }) {
  const stopped = wasStopped(error);
  return (
    <div className={`answer-ended${stopped ? '' : ' answer-error'}`} role={stopped ? 'status' : 'alert'}>
      <p className={stopped ? 'hint' : 'error-text'}>{error}</p>
      {onAgain && <button type="button" className="btn btn-small" onClick={onAgain}>Try again</button>}
    </div>
  );
}

/** The agent in use can't answer: why, and the way to the setting that fixes it. */
export function NotReady({ runtime }: { runtime: AgentRuntimeStatus }) {
  return <p className="ask-state" role="status">{notReadyReason(runtime)} <AgentSettingsLink /></p>;
}

export function AgentSettingsLink() {
  const { openSettings } = useApp();
  return <button type="button" className="text-btn" onClick={() => openSettings('agent')}>Open agent settings</button>;
}

/** The conversation for one item or section, shown in the same type as what it is about. */
export function Answers({ threadKey, onOpen, onChanged, onAgain }: { threadKey: string; onOpen(item: CitedItem): void; onChanged(item?: Item, removed?: { itemId?: string; sourceId?: string }): void; onAgain?: ((exchangeId: number) => void) | undefined }) {
  const { fail } = useApp();
  const thread = useThread(threadKey);
  const status = useAgentStatus();
  const busy = useAgentBusy();
  const last = useRef<HTMLDivElement>(null);
  const prevCount = useRef(0);
  const count = thread?.exchanges.length ?? 0;
  const latest = thread?.exchanges.at(-1);
  const proposalCount = latest?.proposals.length ?? 0;
  const continuationSig = latest?.continuations?.map(entry => `${entry.id}:${entry.text.length}:${entry.complete ? 1 : 0}:${entry.error ? 1 : 0}`).join('|') ?? '';
  const repliesSig = !busy && !latest?.running && thread?.replies?.replies.length ? thread.replies.replies.join('\n') : '';
  const attachSig = !latest?.running ? `${latest?.feeds?.length ?? 0}:${latest?.links?.length ?? 0}:${latest?.shows?.length ?? 0}` : '';
  const nearBottomRef = useStickToBottom(last, `${threadKey}:${count > 0 || Boolean(repliesSig) ? 1 : 0}`);
  // Keep new questions in view, and keep streaming content, cards, attachments, and reply buttons scrolled when the reader was at the bottom.
  useEffect(() => {
    const newTurn = count > prevCount.current;
    prevCount.current = count;
    if (newTurn) nearBottomRef.current = true;
    if (!newTurn && !latest?.running && !continuationSig && proposalCount === 0 && !latest?.text && !latest?.error && !repliesSig && !attachSig) return;
    if (!newTurn && !nearBottomRef.current) return;
    return scheduleScrollToBottom(last, nearBottomRef, { fallbackIntoView: newTurn });
  }, [count, busy, latest?.running, latest?.text, latest?.tool, latest?.status, latest?.error, continuationSig, proposalCount, repliesSig, attachSig, nearBottomRef]);
  if (!count) return repliesSig ? <div ref={last}><Replies threadKey={threadKey} /></div> : null;
  // Only for the last question, when the runtime is ready and nothing irreversible already ran.
  const again = latest && canRetryLiveExchange(latest, busy, threadKey, status.runtimes)
    ? () => {
      if (onAgain) onAgain(latest.id);
      else void askAgain(threadKey, latest.id).catch(fail);
    }
    : undefined;
  return (
    <section className="answers" aria-label="Answers" aria-live="polite">
      {thread!.exchanges.map((exchange, index) => (
        <div key={exchange.id} className="turn" ref={index === count - 1 ? last : undefined}>
          <Question text={exchange.question} />
          <div className="answer">
            {exchange.text && <AnswerText text={exchange.text} running={exchange.running} cited={exchange.citations} links={exchange.links} onOpen={onOpen} />}
            <AnswerAttachments ready={!exchange.running} feeds={exchange.feeds} links={exchange.links} shows={exchange.shows} text={exchange.text} cited={exchange.citations} chatId={thread!.threadId} messageId={exchange.messageId} />
            {exchange.changes?.map(change => <ChangeMade key={change.id} change={change} onUndo={() => undoChange(threadKey, exchange.id, change.id)} />)}
            {exchange.proposals.map(proposal => (
              <LiveProposalCard key={proposal.card.id} threadKey={threadKey} chatId={thread!.threadId} exchangeId={exchange.id} exchangeRunning={exchange.running} proposal={proposal} onChanged={onChanged} />
            ))}
            {exchange.running && (exchange.activity ? <ActivityLine activity={exchange.activity} /> : <Working tool={exchange.tool ?? null} label={exchange.status} />)}
            {exchange.error && <AnswerEnded error={exchange.error} onAgain={index === count - 1 ? again : undefined} />}
            {exchange.continuations?.map(continuation => {
              const live = continuation.complete ? null : storedActivity(continuation.timing);
              return (
              <div key={continuation.id} className="answer answer-continuation">
                {continuation.text && <AnswerText text={continuation.text} running={!continuation.complete} cited={continuation.citations} links={continuation.links} onOpen={item => void api<Item>(`/items/${encodeURIComponent(item.id)}`).then(onOpen).catch(() => {})} />}
                <AnswerAttachments ready={continuation.complete} feeds={continuation.feeds} links={continuation.links} shows={continuation.shows} text={continuation.text} cited={continuation.citations} chatId={thread!.threadId} messageId={continuation.id} />
                {!continuation.complete && !continuation.error && (live
                  ? <ActivityLine activity={live} onStop={() => void stopChat(thread!.threadId).catch(fail)} />
                  : <Working tool={continuation.tools?.at(-1)?.name ?? null} label={storedWorkingLabel(continuation)} onStop={() => void stopChat(thread!.threadId).catch(fail)} />)}
                {continuation.error && <AnswerEnded error={continuation.error} />}
                {continuation.complete && continuation.text && (
                  <AnswerActions message={{ role: 'assistant', text: continuation.text, error: continuation.error, citations: continuation.citations, cards: [] }} rawText={continuation.text} noteTitle={exchange.question} speechId={`chat:${continuation.id}`} timing={continuation.timing} />
                )}
              </div>
              );
            })}
            {!exchange.running && (exchange.text || exchange.proposals.length > 0) && (() => {
              const inOnboarding = threadKey === 'onboarding' || threadKey.startsWith('onboarding:');
              const isItemOrNote = threadKey.startsWith('item:') || threadKey.startsWith('note:');
              const isHome = threadKey.startsWith('home:');
              const canAutomate = !inOnboarding && !isItemOrNote;
              return <AnswerActions message={exchangeCopy(exchange)} rawText={exchange.text} noteTitle={exchange.question} speechId={exchange.messageId ? `chat:${exchange.messageId}` : `chat:${exchange.id}`} automatePrompt={canAutomate ? exchange.question : undefined} automateTarget={isHome ? 'home' : 'note'} openInAgent={thread?.threadId && !threadKey.startsWith('chat:') && !inOnboarding ? thread.threadId : undefined} timing={exchange.timing} />;
            })()}
          </div>
        </div>
      ))}
      <Replies threadKey={threadKey} />
    </section>
  );
}

export function FirstUseNotice({ runtime, choices, onDone }: { runtime: AgentRuntimeStatus; choices?: AgentRuntimeStatus[] | undefined; onDone(): void }) {
  const { fail } = useApp();
  const switcherChoices = runtimeChoices(runtime, choices);
  return (
    <div className="ask-notice">
      <p>Your questions, and the titles, summaries, authors, source names, links, stored podcast transcript passages, and any library images you attach, go to {runtime.provider} through your own login. That account's data settings apply, and questions count against its plan limits or usage credits.</p>
      <div className="actions">
        {switcherChoices.length > 1 && <RuntimeSelect runtime={runtime} choices={switcherChoices} />}
        <button type="button" className="btn btn-small" onClick={() => void native.openExternal(runtime.dataUrl).catch(fail)}>How {runtime.provider} uses data</button>
        <button type="button" className="btn btn-small btn-primary" onClick={onDone}>OK</button>
      </div>
    </div>
  );
}

/** Which model answers. It only shows when the CLI has said what it can run, and starts on whatever that CLI defaults to. */
export function ModelMenu({ runtime, value, disabled, onChange }: { runtime: string; value: string | null; disabled?: boolean; onChange(model: string | null): void }) {
  const models = useModels(runtime);
  if (!models.length) return null;
  const standard = models.find(model => model.isDefault);
  const shown = models.some(model => model.id === value && !model.isDefault) ? value! : '';
  return <> · <select className="ask-runtime" aria-label="Model" value={shown} disabled={disabled} onChange={event => onChange(event.currentTarget.value || null)}>
    <option value="">{standard && !/^default\b/i.test(standard.name) ? standard.name : 'Default'}</option>
    {models.filter(model => !model.isDefault).map(model => <option key={model.id} value={model.id} title={model.description ?? undefined}>{model.name}</option>)}
  </select></>;
}

/** Another device's answer holds the agent until it finishes. It lives on the server, so only this can stop it. */
export function BusyElsewhere() {
  const { fail } = useApp();
  if (!useBusyElsewhere()) return null;
  return <p className="ask-state" role="status">The agent is busy running an automation or answering on another device. <button type="button" className="text-btn" onClick={() => void stopElsewhere().catch(fail)}>Stop it</button></p>;
}

/**
 * Asks about one item or section. With no agent picked and none ready there is no field at all. A story has one chat, and a section
 * one a day, which the server finds, so a question here carries it on. That chat stays with the agent that started it,
 * the same as in the Agent view, and New chat is how to start over or switch agents.
 */
export const AskField = forwardRef<HTMLInputElement, {
  runtime: AgentRuntimeStatus;
  choices: AgentRuntimeStatus[];
  threadKey: string;
  scope: AgentScope;
  placeholder: string;
  className: string;
  showNotice?: boolean;
  /**
   * Where the item's whole article is, if it has one to fetch. Fetching it takes a person's click, for one question at a
   * time. Left out when the library surely holds the whole article, or the first part of one too long to keep, which
   * the agent then reads with the item and fetches nothing. It stays when the library holds only what a feed carried,
   * because that may be an excerpt. `articleToFetch` in `ui/src/lib/links.ts` says which, from what the core marked.
   */
  articleHost?: string | undefined;
  onAsked?(): void;
  onEscape?(): void;
  /** Opens this place's chat to read, where its answers aren't already showing. */
  onShow?: (() => void) | undefined;
}>(function AskField({ runtime: chosen, choices, threadKey, scope, placeholder, className, showNotice = false, articleHost, onAsked, onEscape, onShow }, ref) {
  const [draft, setDraft] = useState('');
  const [whole, setWhole] = useState(false);
  const [attachedImage, setAttachedImage] = useState<ImageAskAttachment | null>(null);
  const thread = useThread(threadKey);
  const placed = scope.kind === 'item' || scope.kind === 'section';
  const { epoch } = useApp();
  usePlaceChat(threadKey, scope.kind === 'item' ? { item: scope.itemId } : scope.kind === 'section' ? { section: scope.section } : null, epoch);
  useEffect(() => { setAttachedImage(null); }, [threadKey]);
  // A story's or section's chat keeps the agent it began with. Home's requests are each their own chat, so they don't.
  const carried = placed && Boolean(thread?.threadId) ? thread! : null;
  const kept = carried?.runtime ? [chosen, ...choices].find(entry => entry.id === carried.runtime) : undefined;
  const runtime = kept ?? chosen;
  const unready = Boolean(carried?.runtime && !kept);
  const newChat = carried && <button type="button" className="text-btn" title={scope.kind === 'item' ? 'Start a new chat about this, with any agent. This one stays in the Agent view.' : 'Start a new chat about this section, with any agent. This one stays in the Agent view.'} onClick={() => startNewChat(threadKey)}>New chat</button>;
  // A choice belongs to one agent and one thread.
  const threadModel = !thread?.runtime || thread.runtime === runtime.id ? thread?.model ?? null : null;
  const [model, setModel] = useState<string | null>(threadModel);
  // Again once the stored chat is found, and when New chat starts over, so a turn never sends a choice it didn't mean.
  useEffect(() => { setModel(threadModel); }, [runtime.id, threadKey, thread?.threadId, thread?.model]); // eslint-disable-line react-hooks/exhaustive-deps
  const noticed = useNoticeSeen(runtime.id);
  const busy = useAgentBusy();
  const input = useRef<HTMLInputElement | null>(null);
  const mentions = useMentions(draft, setDraft, input);
  useEffect(() => {
    const onPrefill = (event: Event) => {
      const detail = (event as CustomEvent<{ threadKey?: string; text?: string; attachment?: ImageAskAttachment }>).detail;
      if (!detail || detail.threadKey !== threadKey) return;
      if (detail.attachment && scope.kind === 'item') {
        setAttachedImage(detail.attachment);
        if (typeof detail.text === 'string' && detail.text.length > 0) setDraft(detail.text);
      } else if (typeof detail.text === 'string') {
        setDraft(detail.text);
      }
      requestAnimationFrame(() => {
        const el = input.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    };
    window.addEventListener('fn:ask-prefill', onPrefill);
    return () => window.removeEventListener('fn:ask-prefill', onPrefill);
  }, [threadKey, scope.kind]);
  // The notice shows once, beside the item. The list's field waits for it.
  if (unready) return <p className={`${className} ask-state`}>This chat uses an agent that isn't ready here. <AgentSettingsLink /> · {newChat}</p>;
  if (!noticed && runtime.ready) return showNotice ? <div className={className}><FirstUseNotice runtime={runtime} choices={!kept ? choices : undefined} onDone={() => markNoticeSeen(runtime.id)} /></div> : null;
  const switcherChoices = runtimeChoices(runtime, choices);
  const submit = () => {
    const question = draft.trim();
    if (!question || busy || !runtime.ready) return;
    const savedDraft = draft;
    const savedWhole = whole;
    const savedAttachment = attachedImage;
    void agentFree().then(async free => {
      if (!free) return;
      const nextScope = scope.kind === 'item'
        ? {
            ...scope,
            ...(savedWhole ? { wholeArticle: true as const } : {}),
            ...(savedAttachment ? { imageSlot: savedAttachment.slot } : {}),
          }
        : scope;
      setDraft('');
      setWhole(false);
      setAttachedImage(null);
      onAsked?.();
      const started = await ask(threadKey, nextScope, question, runtime.id, model);
      if (!started) {
        setDraft(current => (current ? current : savedDraft));
        setWhole(savedWhole);
        setAttachedImage(current => (current ?? savedAttachment));
      }
    });
  };
  return (
    <form className={className} onSubmit={event => { event.preventDefault(); submit(); }}>
      {attachedImage && (
        <div className="ask-attachment" role="group" aria-label="Attached image">
          <img src={attachedImage.src} alt="" crossOrigin="anonymous" referrerPolicy="no-referrer" />
          <div className="ask-attachment-copy">
            <strong>{attachedImage.label}</strong>
            <span>Sent with this question</span>
          </div>
          <button
            type="button"
            className="btn btn-small"
            disabled={busy}
            onClick={() => {
              setDraft('Transcribe and explain the text in this image.');
              requestAnimationFrame(() => {
                const el = input.current;
                if (!el) return;
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
              });
            }}
          >
            Read text
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            title="Remove attached image"
            aria-label="Remove attached image"
            onClick={() => setAttachedImage(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div className="ask-row">
        <input ref={node => { input.current = node; if (typeof ref === 'function') ref(node); else if (ref) ref.current = node; }} aria-label="Ask" data-ask-field={threadKey} placeholder={attachedImage ? 'Ask about this image…' : placeholder} maxLength={2000} value={draft} {...mentions.aria}
          onChange={event => setDraft(event.currentTarget.value)} onSelect={mentions.onSelect} onBlur={mentions.onBlur} onKeyDown={event => {
          // While people are offered, the arrows, Enter, and Escape are the list's.
          if (mentions.onKeyDown(event)) return;
          if (event.key !== 'Escape') return;
          event.currentTarget.blur();
          onEscape?.();
        }} />
        {mentions.list}
        {busy
          ? <button type="button" className="icon-btn send-btn is-stop" title="Stop" aria-label="Stop" onClick={stopAsking}><Square size={11} fill="currentColor" /></button>
          : <button type="submit" className="icon-btn send-btn" title="Ask" aria-label="Ask" disabled={!draft.trim() || !runtime.ready}><ArrowUp size={15} /></button>}
      </div>
      <BusyElsewhere />
      {!runtime.ready && <NotReady runtime={runtime} />}
      {articleHost && <label className="ask-whole"><input type="checkbox" checked={whole} disabled={busy} onChange={event => setWhole(event.currentTarget.checked)} />Read the whole article from {articleHost}</label>}
      <p className="ask-state">
        <RuntimeFooter runtime={runtime} choices={switcherChoices} canSwitch={!kept} model={model} onModelChange={setModel} busy={busy} />
        {carried && onShow && !busy && <> · <button type="button" className="text-btn" onClick={onShow}>Show chat</button></>}
        {newChat && !busy && <> · {newChat}</>}
      </p>
    </form>
  );
});

/** Quiet runtime, model, and API-key indicator shared by AskField and the Agent composer. */
export function RuntimeFooter({ runtime, choices, canSwitch, model, onModelChange, busy }: { runtime: AgentRuntimeStatus; choices: AgentRuntimeStatus[]; canSwitch: boolean; model: string | null; onModelChange(model: string | null): void; busy: boolean }) {
  const tip = runtimeTooltip(runtime);
  return <>
    {canSwitch && choices.length > 1
      ? <RuntimeSelect runtime={runtime} choices={choices} disabled={busy} title={tip} />
      : <span title={tip}>{runtime.name}</span>}
    {runtime.ready && <ModelMenu runtime={runtime.id} value={model} disabled={busy} onChange={onModelChange} />}
    {runtime.ready && runtime.method === 'apiKey' && <span title="API key, billed to that key"> · API key</span>}
  </>;
}
