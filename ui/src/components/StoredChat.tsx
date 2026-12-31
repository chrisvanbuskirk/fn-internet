import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi, ask, claimRetry, clearBusyElsewhere, clearExchanges, decideStoredCard, stopChat, undoMessageChange, useAgentBusy, useAgentStatus, useMessageChanges, useProposalOverlay, useThread, type Proposal } from '../lib/agent.ts';
import { api, isNotFound } from '../lib/api.ts';
import { openPage } from '../lib/browser.ts';
import type { CopyMessage } from '../lib/chat-copy.ts';
import { useApp } from '../lib/context.ts';
import { safeLink } from '../lib/links.ts';
import { settledMessages, storedWorkingLabel } from '../lib/live-turn.ts';
import { storedRetryTarget } from '../lib/runtimes.ts';
import type { AgentChat, ChatMessage, ConfirmationCard, ConfirmationOutcome, Item, Page } from '../lib/types.ts';
import { AnswerText } from './AnswerText.tsx';
import { ActivityLine, AnswerActions, AnswerAttachments, AnswerEnded, ChangeMade, ProposalCard, Question, scheduleScrollToBottom, useFollowWhileWriting, useStickToBottom, Working } from './Ask.tsx';
import { storedActivity } from '../lib/activity.ts';

const MAX_MESSAGES = 2000;
const POLL_DELAY_MS = 800;
const POLL_MAX_BACKOFF_MS = 2_500;
const POLL_MAX_ERRORS = 8;

const isChatMissing = (error: unknown): boolean =>
  isNotFound(error) || (error instanceof Error && error.message === 'Chat not found.');

const storedState = (card: ConfirmationCard): Proposal['state'] => {
  if (card.status === 'applied' || card.status === 'declined' || card.status === 'failed') return card.status;
  return card.status === 'expired' ? 'expired' : card.status === 'working' ? 'working' : 'open';
};

/** A whole chat from the stored record, keeping the latest MAX_MESSAGES window so very long chats never drop new continuations. */
export async function loadChat(chatId: string): Promise<{ chat: AgentChat | null; messages: ChatMessage[] }> {
  const first: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=0`);
  const fromTail = first.messages.total > MAX_MESSAGES;
  const messages = fromTail ? [] : [...first.messages.items];
  let offset = fromTail ? Math.max(0, first.messages.total - MAX_MESSAGES) : first.messages.nextOffset;
  while (offset !== null && messages.length < MAX_MESSAGES) {
    const page: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=${offset}`);
    messages.push(...page.messages.items);
    offset = page.messages.nextOffset;
  }
  return { chat: first.chat, messages };
}

export interface StoredChatPollOptions {
  chatId: string | null;
  /** Optional threadKey filter on `fn:chat-continued` events (used by ChatSoFar). */
  eventThreadKey?: string;
  running: boolean;
  /** Extra dependencies (such as `epoch`, `reload`, `lastSettledLiveId`) that restart polling. */
  deps: readonly unknown[];
  /** Applies the loaded chat and messages; return `false` to skip continuation polling. */
  onLoaded(found: { chat: AgentChat | null; messages: ChatMessage[] }): boolean | void;
  /** Called when `chatId` is null or the server reports the chat missing. */
  onMissing(): void;
  /** Called once on the initial fetch error when not recovering from an active continuation. */
  onInitialError?(error: unknown): void;
  /** Called after an active continuation or working proposal settles. */
  onSettled?(): void;
}

/**
 * Loads a stored chat and polls at 800 ms while any message is incomplete or a proposal is working,
 * with capped 2.5 s backoff up to 8 consecutive errors, restarting on `fn:chat-continued` events.
 */
export function useStoredChatPoll({
  chatId,
  eventThreadKey,
  running,
  deps,
  onLoaded,
  onMissing,
  onInitialError,
  onSettled,
}: StoredChatPollOptions): { pollTick: number; triggerPoll: () => void } {
  const [pollTick, setPollTick] = useState(0);
  const triggerPoll = useCallback(() => setPollTick(tick => tick + 1), []);
  const hadActiveRef = useRef(false);
  const prevChatIdRef = useRef(chatId);
  if (prevChatIdRef.current !== chatId) {
    prevChatIdRef.current = chatId;
    hadActiveRef.current = false;
  }
  const callbacksRef = useRef({ onLoaded, onMissing, onInitialError, onSettled });
  callbacksRef.current = { onLoaded, onMissing, onInitialError, onSettled };

  useEffect(() => {
    if (!chatId) return;
    const onContinued = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string; threadKey?: string }>).detail;
      if (detail?.chatId && detail.chatId !== chatId) return;
      if (eventThreadKey && detail?.threadKey && detail.threadKey !== eventThreadKey) return;
      setPollTick(tick => tick + 1);
    };
    const onRefresh = () => {
      if (!running) setPollTick(tick => tick + 1);
    };
    window.addEventListener('fn:chat-continued', onContinued);
    window.addEventListener('fn:chats-changed', onRefresh);
    window.addEventListener('fn:agent-turn-done', onRefresh);
    window.addEventListener('focus', onRefresh);
    return () => {
      window.removeEventListener('fn:chat-continued', onContinued);
      window.removeEventListener('fn:chats-changed', onRefresh);
      window.removeEventListener('fn:agent-turn-done', onRefresh);
      window.removeEventListener('focus', onRefresh);
    };
  }, [chatId, eventThreadKey, running]);

  useEffect(() => {
    if (!chatId) {
      callbacksRef.current.onMissing();
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    const poll = (initial: boolean) => {
      void loadChat(chatId).then(found => {
        if (!active) return;
        consecutiveErrors = 0;
        const shouldContinue = callbacksRef.current.onLoaded(found);
        if (shouldContinue === false || !found.chat || running) return;
        const incomplete = found.messages.some(message => !message.complete);
        const workingProposal = found.messages.some(message => message.proposals.some(card => card.status === 'working'));
        if (incomplete || workingProposal) {
          hadActiveRef.current = true;
          timer = setTimeout(() => poll(false), POLL_DELAY_MS);
        } else if (hadActiveRef.current) {
          hadActiveRef.current = false;
          clearBusyElsewhere();
          callbacksRef.current.onSettled?.();
        }
      }).catch(error => {
        if (!active) return;
        if (isChatMissing(error)) {
          callbacksRef.current.onMissing();
          return;
        }
        consecutiveErrors += 1;
        if (initial && consecutiveErrors === 1 && !hadActiveRef.current) {
          callbacksRef.current.onInitialError?.(error);
        }
        if (consecutiveErrors < POLL_MAX_ERRORS) {
          timer = setTimeout(() => poll(false), Math.min(POLL_MAX_BACKOFF_MS, POLL_DELAY_MS * consecutiveErrors));
        }
      });
    };
    poll(true);
    return () => { active = false; clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, pollTick, running, ...deps]);

  return { pollTick, triggerPoll };
}

/** A stored message as words to copy: what the window shows, and nothing a card would run. */
export const messageCopy = (message: ChatMessage): CopyMessage => ({
  role: message.role, text: message.text, error: message.error, citations: message.citations,
  cards: message.proposals.map(card => ({ title: card.title, changes: card.changes, state: storedState(card), outcome: card.outcome ?? null })),
});

function StoredCard({ card, chatId, answering, onDecided }: { card: ConfirmationCard; chatId: string; answering: boolean; onDecided(outcome: ConfirmationOutcome): void }) {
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
      answering={answering}
      chatId={chatId}
      audioNoteId={overlay?.audioNoteId}
      queueChanged={overlay?.queueChanged}
      onChoose={choose}
    />
  );
}

/** One stored message. A citation opens its page, unless `onCited` says where it opens instead. `onAgain` asks its question again, if its answer was cut short. */
export function Message({ message, chatId, found, onDecided, onAgain, onCited, noteTitle, openInAgent, automatePrompt, automateTarget }: { message: ChatMessage; chatId: string; found: boolean; onDecided(outcome: ConfirmationOutcome): void; onAgain?: (() => void) | undefined; onCited?(item: ChatMessage['citations'][number]): void; noteTitle?: string | undefined; openInAgent?: string | undefined; automatePrompt?: string | undefined; automateTarget?: 'note' | 'home' | 'chat' | undefined }) {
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
  const live = message.complete ? null : storedActivity(message.timing);
  return (
    <div ref={ref} className={`answer${found ? ' is-found' : ''}`}>
      {message.text && <AnswerText text={message.text} running={!message.complete} cited={message.citations} links={message.links} onOpen={open} />}
      <AnswerAttachments ready={message.complete} feeds={message.feeds} links={message.links} shows={message.shows} help={message.help} text={message.text} cited={message.citations} chatId={chatId} messageId={message.id} />
      {changes.map(change => <ChangeMade key={change.id} change={change} onUndo={() => undoMessageChange(message.id, change.id)} />)}
      {message.proposals.map(card => <StoredCard key={card.id} card={card} chatId={chatId} answering={!message.complete} onDecided={onDecided} />)}
      {!message.complete && !message.error && (live
        ? <ActivityLine activity={live} onStop={() => void stopChat(chatId).catch(fail)} />
        : <Working tool={message.tools?.at(-1)?.name ?? null} label={storedWorkingLabel(message)} onStop={() => void stopChat(chatId).catch(fail)} />)}
      {message.error && <AnswerEnded error={message.error} onAgain={changes.length ? undefined : onAgain} />}
      {message.complete && (message.text || message.proposals.length > 0) && <AnswerActions message={messageCopy(message)} rawText={message.text} noteTitle={noteTitle} speechId={`chat:${message.id}`} openInAgent={openInAgent} automatePrompt={automatePrompt} automateTarget={automateTarget} timing={message.timing} />}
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
  const agentStatus = useAgentStatus();
  const busy = useAgentBusy();
  const thread = useThread(threadKey);
  const chatId = thread?.threadId ?? null;
  const running = Boolean(thread?.exchanges.some(exchange => exchange.running));
  const lastSettledLiveId = !running ? thread?.exchanges.at(-1)?.messageId : undefined;
  const [stored, setStored] = useState<{ chatId: string; chat: AgentChat; messages: ChatMessage[] } | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const initialScrolledChat = useRef<string | null>(null);
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const load = useCallback(async (id: string) => {
    const found = await loadChat(id);
    if (chatIdRef.current === id) {
      setStored(found.chat ? { chatId: id, chat: found.chat, messages: found.messages } : null);
    }
    return found;
  }, []);
  const { pollTick, triggerPoll } = useStoredChatPoll({
    chatId,
    eventThreadKey: threadKey,
    running,
    deps: [epoch, threadKey, lastSettledLiveId],
    onLoaded: found => {
      setStored(found.chat ? { chatId: chatId!, chat: found.chat, messages: found.messages } : null);
      if (!found.chat) return false;
      const incomplete = found.messages.some(message => !message.complete);
      // Hand display over to the stored log when a continuation is running or when newer stored messages exist beyond a settled live turn.
      const hasNewerStored = Boolean(
        lastSettledLiveId
        && found.messages.some(message => message.id === lastSettledLiveId)
        && found.messages.at(-1)?.id !== lastSettledLiveId,
      );
      if ((incomplete || hasNewerStored) && !running) {
        clearExchanges(threadKey);
      }
    },
    onMissing: () => setStored(null),
  });
  const earlier = stored && stored.chatId === chatId ? settledMessages(stored.messages, thread?.exchanges ?? []) : [];
  const hasLiveExchange = Boolean(thread && thread.exchanges.length > 0);
  const hasIncomplete = earlier.some(message => !message.complete);
  const lastEarlierId = earlier.at(-1)?.id ?? '';
  const lastEarlierTextLen = earlier.at(-1)?.text.length ?? 0;
  const nearBottomRef = useStickToBottom(sectionRef, `${chatId ?? ''}:${earlier.length > 0 ? 1 : 0}`);
  useFollowWhileWriting(sectionRef, nearBottomRef, hasIncomplete, lastEarlierId);
  // Scroll to bottom on initial load when requested, or when fresh messages arrive while the reader was at the bottom.
  useEffect(() => {
    if (!earlier.length) return;
    const firstLoad = Boolean(chatId && initialScrolledChat.current !== chatId && (scrollToEnd || hasLiveExchange));
    if (firstLoad) {
      initialScrolledChat.current = chatId;
      nearBottomRef.current = true;
    }
    if (!firstLoad && !hasIncomplete && pollTick === 0) return;
    if (!firstLoad && !nearBottomRef.current) return;
    return scheduleScrollToBottom(sectionRef, nearBottomRef, { selector: '.detail-scroll' });
  }, [chatId, earlier.length, scrollToEnd, hasLiveExchange, hasIncomplete, lastEarlierId, lastEarlierTextLen, pollTick, nearBottomRef]);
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
    if (outcome.status === 'applied' && outcome.continuationMessageId) triggerPoll();
    if (outcome.status === 'applied') onChanged(outcome.item, outcome.removed);
  };
  return (
    <section ref={sectionRef} className="answers answers-earlier" aria-label="Earlier in this chat">
      {earlier.map((message, index) => {
        const question = message.role === 'assistant' ? earlier.slice(0, index).reverse().find(entry => entry.role === 'user')?.text : undefined;
        const canAutomate = !threadKey.startsWith('item:') && !threadKey.startsWith('note:') && threadKey !== 'onboarding' && !threadKey.startsWith('onboarding:');
        const retry = !busy && !hasLiveExchange ? storedRetryTarget(stored.chat, earlier, index, agentStatus.runtimes) : null;
        return <Message key={message.id} message={message} chatId={stored.chatId} found={false} onDecided={decided} onAgain={retry ? () => void claimRetry(async () => { await ask(threadKey, retry.scope, retry.question, retry.runtime, retry.model, retry.suggested); }).catch(fail) : undefined} onCited={cited} noteTitle={question} automatePrompt={canAutomate ? question : undefined} automateTarget={threadKey.startsWith('home:') ? 'home' : 'note'} openInAgent={!threadKey.startsWith('chat:') ? stored.chatId : undefined} />;
      })}
    </section>
  );
}
