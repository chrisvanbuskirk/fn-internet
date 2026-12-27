import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi, clearBusyElsewhere, clearExchanges, decideStoredCard, stopChat, undoMessageChange, useMessageChanges, useProposalOverlay, useThread, type Proposal } from '../lib/agent.ts';
import { api, isNotFound } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import type { CopyMessage } from '../lib/chat-copy.ts';
import { useApp } from '../lib/context.ts';
import { safeLink } from '../lib/links.ts';
import { settledMessages, storedWorkingLabel } from '../lib/live-turn.ts';
import type { AgentChat, ChatMessage, ConfirmationCard, ConfirmationOutcome, Item, Page } from '../lib/types.ts';
import { AnswerActions, AnswerText, ChangeMade, ProposalCard, Question, SearchFeeds, SearchLinks, SuggestedShows, useStickToBottom, Working } from './Ask.tsx';

const MAX_MESSAGES = 2000;

export const storedState = (card: ConfirmationCard): Proposal['state'] => {
  if (card.status === 'applied' || card.status === 'declined' || card.status === 'failed') return card.status;
  return card.status === 'expired' ? 'expired' : card.status === 'working' ? 'working' : 'open';
};

/** A whole chat from the stored record, keeping the latest MAX_MESSAGES window so very long chats never drop new continuations. */
export async function loadChat(chatId: string): Promise<{ chat: AgentChat | null; messages: ChatMessage[] }> {
  const first: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=0`);
  const chat = first.chat;
  if (first.messages.total <= MAX_MESSAGES) {
    const messages = [...first.messages.items];
    let offset = first.messages.nextOffset;
    while (offset !== null && messages.length < MAX_MESSAGES) {
      const page: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=${offset}`);
      messages.push(...page.messages.items);
      offset = page.messages.nextOffset;
    }
    return { chat, messages };
  }
  const messages: ChatMessage[] = [];
  let offset: number | null = Math.max(0, first.messages.total - MAX_MESSAGES);
  while (offset !== null && messages.length < MAX_MESSAGES) {
    const page: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=${offset}`);
    messages.push(...page.messages.items);
    offset = page.messages.nextOffset;
  }
  return { chat, messages };
}

/** A stored message as words to copy: what the window shows, and nothing a card would run. */
export const messageCopy = (message: ChatMessage): CopyMessage => ({
  role: message.role, text: message.text, error: message.error, citations: message.citations,
  cards: message.proposals.map(card => ({ title: card.title, changes: card.changes, state: storedState(card), outcome: card.outcome ?? null })),
});

function StoredCard({ card, chatId, onDecided }: { card: ConfirmationCard; chatId: string; onDecided(outcome: ConfirmationOutcome): void }) {
  const overlay = useProposalOverlay(card.id);
  const serverState = storedState(card);
  const serverSettled = serverState === 'applied' || serverState === 'declined' || serverState === 'failed' || serverState === 'expired';
  // Keep local window-action failures visible even when the server recorded the card as applied,
  // and keep server `working` authoritative over retryable `open` overlays so Yes/No never re-enable over an active search.
  const keepLocalFailure = Boolean(overlay?.localFailure);
  const overlaySettled = overlay?.state === 'applied' || overlay?.state === 'declined' || overlay?.state === 'failed' || overlay?.state === 'expired';
  const serverWorkingWins = serverState === 'working' && !overlaySettled;
  const effectiveState = keepLocalFailure
    ? overlay!.state
    : serverSettled
      ? serverState
      : serverWorkingWins
        ? 'working'
        : (overlay?.state ?? serverState);
  const effectiveMessage = keepLocalFailure
    ? overlay!.message
    : serverSettled
      ? (card.outcome ?? (overlay?.state === serverState ? overlay.message : null))
      : serverWorkingWins
        ? null
        : (overlay ? overlay.message : card.outcome ?? null);
  const effectiveNotice = (keepLocalFailure || serverSettled || serverWorkingWins) ? null : overlay?.notice;
  const choose = (decision: 'apply' | 'decline') => {
    void decideStoredCard(card, decision, chatId).then(onDecided);
  };
  return (
    <ProposalCard
      card={card}
      state={effectiveState}
      decision={overlay?.decision}
      message={effectiveMessage}
      notice={effectiveNotice}
      chatId={chatId}
      audioNoteId={overlay?.audioNoteId}
      queueChanged={overlay?.queueChanged}
      onChoose={choose}
    />
  );
}

/** One stored message. A citation opens its page, unless `onCited` says where it opens instead. */
export function Message({ message, chatId, found, onDecided, onCited, noteTitle, openInAgent, automatePrompt, automateTarget }: { message: ChatMessage; chatId: string; found: boolean; onDecided(outcome: ConfirmationOutcome): void; onCited?(item: ChatMessage['citations'][number]): void; noteTitle?: string | undefined; openInAgent?: string | undefined; automatePrompt?: string | undefined; automateTarget?: 'note' | 'home' | 'chat' | undefined }) {
  const { fail } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (found) ref.current?.scrollIntoView({ block: 'center' }); }, [found]);
  const open = (item: ChatMessage['citations'][number]) => {
    if (onCited) return onCited(item);
    const link = safeLink(item.url);
    if (link) void openPage(link).catch(fail);
  };
  const changes = useMessageChanges(message.id);
  if (message.role === 'user') return <Question ref={ref} text={message.text} found={found} />;
  return (
    <div ref={ref} className={`answer${found ? ' is-found' : ''}`}>
      {message.text && <AnswerText text={message.text} running={!message.complete} cited={message.citations} links={message.links} onOpen={open} />}
      {message.complete && message.feeds && message.feeds.length > 0 && <SearchFeeds feeds={message.feeds} chatId={chatId} messageId={message.id} />}
      {message.complete && message.links && message.links.length > 0 && <SearchLinks links={message.links} feeds={message.feeds} text={message.text} cited={message.citations} />}
      {message.complete && message.shows && message.shows.length > 0 && <SuggestedShows shows={message.shows} label="Follow in your library" />}
      {changes.map(change => <ChangeMade key={change.id} change={change} onUndo={() => undoMessageChange(message.id, change.id)} />)}
      {message.proposals.map(card => <StoredCard key={card.id} card={card} chatId={chatId} onDecided={onDecided} />)}
      {!message.complete && !message.error && <Working tool={message.tools?.at(-1)?.name ?? null} label={storedWorkingLabel(message)} onStop={() => void stopChat(chatId).catch(fail)} />}
      {message.error && <p className="error-text answer-error" role="alert">{message.error}</p>}
      {message.complete && (message.text || message.proposals.length > 0) && <AnswerActions message={messageCopy(message)} rawText={message.text} noteTitle={noteTitle} speechId={`chat:${message.id}`} openInAgent={openInAgent} automatePrompt={automatePrompt} automateTarget={automateTarget} />}
    </div>
  );
}

/**
 * What a story's or section's chat already holds, above whatever is being asked now. It comes from the stored record, so
 * earlier questions are here after the app was closed, or when they were asked on a phone. Nothing shows for a place
 * with no chat yet, or once the person has asked for a new one.
 */
export function ChatSoFar({ threadKey, scrollToEnd = false, onOpen, onChanged }: { threadKey: string; scrollToEnd?: boolean; onOpen(item: Item): void; onChanged(item?: Item, removed?: { itemId?: string; sourceId?: string }): void }) {
  const { epoch, fail } = useApp();
  const thread = useThread(threadKey);
  const chatId = thread?.threadId ?? null;
  const running = Boolean(thread?.exchanges.some(exchange => exchange.running));
  const lastSettledLiveId = !running ? thread?.exchanges.at(-1)?.messageId : undefined;
  const [stored, setStored] = useState<{ chatId: string; messages: ChatMessage[] } | null>(null);
  const [pollTick, setPollTick] = useState(0);
  const sectionRef = useRef<HTMLElement>(null);
  const initialScrolledChat = useRef<string | null>(null);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const hadActiveRef = useRef(false);
  const load = useCallback(async (id: string) => {
    const found = await loadChat(id);
    if (chatIdRef.current === id) {
      setStored(found.chat ? { chatId: id, messages: found.messages } : null);
    }
    return found;
  }, []);
  useEffect(() => {
    if (!chatId) return;
    const onContinued = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string; threadKey?: string }>).detail;
      if (detail?.chatId && detail.chatId !== chatId) return;
      if (detail?.threadKey && detail.threadKey !== threadKey) return;
      setPollTick(tick => tick + 1);
    };
    window.addEventListener('fn:chat-continued', onContinued);
    return () => window.removeEventListener('fn:chat-continued', onContinued);
  }, [chatId, threadKey]);
  useEffect(() => {
    if (!chatId) { setStored(null); return; }
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    const poll = () => {
      void loadChat(chatId).then(found => {
        if (!current) return;
        consecutiveErrors = 0;
        setStored(found.chat ? { chatId, messages: found.messages } : null);
        if (!found.chat) return;
        const incomplete = found.messages.some(message => !message.complete);
        const workingProposal = found.messages.some(message => message.proposals.some(card => card.status === 'working'));
        // Hand display over to the stored log when a continuation is running or when newer stored messages exist beyond a settled live turn.
        const hasNewerStored = Boolean(
          lastSettledLiveId
          && found.messages.some(message => message.id === lastSettledLiveId)
          && found.messages.at(-1)?.id !== lastSettledLiveId,
        );
        if ((incomplete || hasNewerStored) && !running) {
          clearExchanges(threadKey);
        }
        if ((incomplete || workingProposal) && !running) {
          hadActiveRef.current = true;
          timer = setTimeout(poll, 800);
        } else if (hadActiveRef.current) {
          hadActiveRef.current = false;
          clearBusyElsewhere();
        }
      }).catch(error => {
        if (!current) return;
        if (isNotFound(error) || (error instanceof Error && error.message === 'Chat not found.')) {
          setStored(null);
          return;
        }
        // Keep existing stored history on transient local errors and retry briefly with capped backoff.
        consecutiveErrors += 1;
        if (consecutiveErrors < 8) {
          timer = setTimeout(poll, Math.min(2_500, 800 * consecutiveErrors));
        }
      });
    };
    poll();
    return () => { current = false; clearTimeout(timer); };
  }, [chatId, epoch, pollTick, running, threadKey, lastSettledLiveId]);
  const earlier = stored && stored.chatId === chatId ? settledMessages(stored.messages, thread?.exchanges ?? []) : [];
  const hasLiveExchange = Boolean(thread && thread.exchanges.length > 0);
  const hasIncomplete = earlier.some(message => !message.complete);
  const lastEarlierTextLen = earlier.at(-1)?.text.length ?? 0;
  const nearBottomRef = useStickToBottom(sectionRef, `${chatId ?? ''}:${earlier.length > 0 ? 1 : 0}`);
  // Scroll to bottom on initial load when requested, or during streaming only if the reader was at the bottom before commit.
  useEffect(() => {
    if (!earlier.length) return;
    const firstLoad = Boolean(chatId && initialScrolledChat.current !== chatId && (scrollToEnd || hasLiveExchange));
    if (firstLoad) initialScrolledChat.current = chatId;
    if (!firstLoad && !hasIncomplete && pollTick === 0) return;
    if (!firstLoad && !nearBottomRef.current) return;
    const frame = requestAnimationFrame(() => {
      const scroller = sectionRef.current?.closest('.detail-scroll');
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        nearBottomRef.current = true;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [chatId, earlier.length, scrollToEnd, hasLiveExchange, hasIncomplete, lastEarlierTextLen, pollTick, nearBottomRef]);
  if (!stored || stored.chatId !== chatId || !earlier.length) return null;
  // A cited story opens here in the reader. One that has left the library (404) opens as its page.
  const cited = (item: ChatMessage['citations'][number]) => void api<Item>(`/items/${encodeURIComponent(item.id)}`).then(onOpen, error => {
    if (!isNotFound(error)) { fail(error); return; }
    const link = safeLink(item.url);
    if (link) void openPage(link).catch(fail);
    else fail(new Error('That item is no longer in your library.'));
  });
  const decided = (outcome: ConfirmationOutcome) => {
    void load(stored.chatId).catch(() => {});
    if (outcome.status === 'applied' && outcome.continuationMessageId) setPollTick(tick => tick + 1);
    if (outcome.status === 'applied') onChanged(outcome.item, outcome.removed);
  };
  return (
    <section ref={sectionRef} className="answers answers-earlier" aria-label="Earlier in this chat">
      {earlier.map((message, index) => {
        const question = message.role === 'assistant' ? earlier.slice(0, index).reverse().find(entry => entry.role === 'user')?.text : undefined;
        const canAutomate = !threadKey.startsWith('item:') && !threadKey.startsWith('note:') && threadKey !== 'onboarding' && !threadKey.startsWith('onboarding:');
        return <Message key={message.id} message={message} chatId={stored.chatId} found={false} onDecided={decided} onCited={cited} noteTitle={question} automatePrompt={canAutomate ? question : undefined} automateTarget={threadKey.startsWith('home:') ? 'home' : 'note'} openInAgent={!threadKey.startsWith('chat:') ? stored.chatId : undefined} />;
      })}
    </section>
  );
}
