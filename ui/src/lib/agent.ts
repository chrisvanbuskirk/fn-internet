import { useEffect, useState, useSyncExternalStore } from 'react';
import { apiBase } from './api.ts';
import { native } from './native.ts';
import { chooseTheme } from './theme.ts';
import { chooseTextSize } from './text-size.ts';
import { openPage } from './browser.ts';
import { openDirectorySearch } from './directory-search.ts';
import { dispatchUiAction } from './ui-actions.ts';
import { cardDecided, itemsChanged, turnEnded } from './live-turn.ts';
import { runtimeInUse } from './runtimes.ts';
import { nextActivity, type AnswerTiming, type LiveActivity } from './activity.ts';
import { STOPPED_BEFORE_ANSWERING, STOPPED_BEFORE_FINISHING } from '../../../src/core/stopped.ts';
import { composerDraft, composerIntent, consumeComposerIntent, CREATE_AUTOMATION, FILL_MY_LIBRARY, setComposerDraft, setComposerIntent, type ComposerIntent } from './composer-draft.ts';
export { composerDraft, composerIntent, consumeComposerIntent, CREATE_AUTOMATION, FILL_MY_LIBRARY, setComposerDraft, setComposerIntent, type ComposerIntent };
import type { AgentChat, AgentEvent, CitedItem, AgentModel, AgentModels, AgentRuntimeStatus, AgentScope, AgentStatus, AppSettingsChange, ChatMessage, ConfirmationCard, DirectorySearchChange, ConfirmationOutcome, Item, OpenPageChange, SearchFeed, SearchLink, QuickChange, SuggestedShow, AnswerHelp, UiWindowAction } from './types.ts';

interface ProposalOverlay {
  state: 'open' | 'working' | 'applied' | 'declined' | 'failed' | 'expired';
  decision?: 'apply' | 'decline' | undefined;
  message: string | null;
  notice?: string | null | undefined;
  audioNoteId?: string | undefined;
  queueChanged?: true | undefined;
  /** True when the server marked the card applied but the local desktop window action (e.g. host settings) failed. */
  localFailure?: true | undefined;
}

export type Proposal = ProposalOverlay & { card: ConfirmationCard };

/** What a question was sent with, so Try again sends the same one to the same agent. */
interface Sent { scope: AgentScope | null; runtime: string; model: string | null | undefined; suggested?: boolean; onStarted: ((chatId: string) => string) | undefined }

export interface Exchange {
  id: number;
  question: string;
  sent: Sent;
  text: string;
  citations: CitedItem[];
  proposals: Proposal[];
  error: string | null;
  running: boolean;
  /** When it finished, by this computer's clock. Its last words are still appearing for a moment after. */
  endedAt?: number;
  /** The server has this turn, so its record outlives this window. */
  started: boolean;
  /** The last tool it used, to say what it's doing. */
  tool?: string;
  /** Live human-readable status from the core while the turn is running. */
  status?: string | undefined;
  /** What the answer is doing, step by step, from what its runtime reports. A server from before has none. */
  activity?: LiveActivity;
  /** How it went, once it has ended. */
  timing?: AnswerTiming;
  /** The stored answer this is, once the server has started it. */
  messageId?: string;
  /** Results its web searches found that look like feeds, each with an add button. They're stored with the answer too. */
  feeds?: SearchFeed[];
  /** Verified web search result URLs returned directly by the core's web_search tool. Stored with the answer too. */
  links?: SearchLink[];
  /** Podcasts or channels it named, each with an add button. They're stored with the answer too. */
  shows?: SuggestedShow[];
  /** Settings and user guide sections it pointed to, beneath it. They're stored with the answer too. */
  help?: AnswerHelp[];
  /** Changes it made with no card, each with Undo. They aren't stored, so they're only on the answer while it's on screen. */
  changes?: QuickChange[];
  /** True once a completed tool mutated state, triggered a window action, or incurred external/paid spend. */
  hasSideEffects?: boolean;
  /** Whether the chat read strangers' words by the end of this turn. */
  readUntrusted?: boolean;
  /** Follow-up assistant messages generated after approving web_search cards (used in views without ChatSoFar). */
  continuations?: ChatMessage[];
}

/** Replies the agent offered after its last answer, and what a click needs to send one. */
export interface OfferedReplies { replies: string[]; scope: AgentScope | null; runtime: string; model: string | null | undefined }
export interface AgentThread {
  threadId: string | null; runtime: string | null; model?: string | null; exchanges: Exchange[]; replies?: OfferedReplies | null;
  /** The person asked for a new chat here, so the next message starts one rather than carrying on the story's or section's. */
  fresh?: boolean;
}

// Conversations last until the app closes, like the server's own copy. Nothing here is saved.
let threads = new Map<string, AgentThread>();
// One-click Undo handles keyed by stored messageId so they survive post-turn chat reload in Agent.tsx.
let messageChanges = new Map<string, QuickChange[]>();
// Shared per-card proposal overlay keyed by card.id so live -> stored handoffs never drop in-flight clicks or retryable notices.
let proposalStates = new Map<string, ProposalOverlay>();
let active: AbortController | null = null;
let retrying = false;
let nextExchange = 1;
const listeners = new Set<() => void>();
const EMPTY_CHANGES: QuickChange[] = [];
let pendingAutomationDraft: { name: string; instruction: string; target?: 'note' | 'home' | 'chat' } | null = null;

function notify(): void {
  for (const listener of listeners) listener();
}

export function useMessageChanges(messageId: string): QuickChange[] {
  return useSyncExternalStore(subscribe, () => messageChanges.get(messageId) ?? EMPTY_CHANGES);
}

export function useProposalOverlay(cardId: string): ProposalOverlay | undefined {
  return useSyncExternalStore(subscribe, () => proposalStates.get(cardId));
}

function setProposalOverlay(cardId: string, overlay: ProposalOverlay): void {
  proposalStates = new Map(proposalStates);
  proposalStates.set(cardId, overlay);
  if (proposalStates.size > 120) {
    const oldest = proposalStates.keys().next().value;
    if (oldest) proposalStates.delete(oldest);
  }
  notify();
}

function recordMessageChange(messageId: string, change: QuickChange): void {
  const existing = messageChanges.get(messageId) ?? [];
  if (existing.some(entry => entry.id === change.id)) return;
  messageChanges = new Map(messageChanges);
  messageChanges.set(messageId, [...existing, change]);
  if (messageChanges.size > 40) {
    const oldest = messageChanges.keys().next().value;
    if (oldest) messageChanges.delete(oldest);
  }
  notify();
}

export async function undoMessageChange(messageId: string, changeId: string): Promise<boolean> {
  const mark = (result: Pick<QuickChange, 'undone' | 'problem'>) => {
    const existing = messageChanges.get(messageId);
    if (!existing) return;
    messageChanges = new Map(messageChanges);
    messageChanges.set(messageId, existing.map(change => change.id === changeId ? { ...change, ...result } : change));
    notify();
  };
  try {
    const response = await agentFetch('/undo', 'POST', { id: changeId });
    const data = await response.json() as { undone?: string; error?: string };
    if (response.ok) { mark({ undone: true }); itemsChanged(); }
    else mark({ problem: data.error || 'That could not be taken back.' });
    return response.ok;
  } catch {
    mark({ problem: 'The local server could not be reached.' });
    return false;
  }
}

export function setPendingAutomationDraft(draft: { name: string; instruction: string; target?: 'note' | 'home' | 'chat' }): void {
  pendingAutomationDraft = draft;
}

export function peekPendingAutomationDraft(): { name: string; instruction: string; target?: 'note' | 'home' | 'chat' } | null {
  return pendingAutomationDraft;
}

export function clearPendingAutomationDraft(): void {
  pendingAutomationDraft = null;
}

function publish(key: string, change: (thread: AgentThread) => AgentThread): void {
  threads = new Map(threads).set(key, change(threads.get(key) ?? { threadId: null, runtime: null, exchanges: [] }));
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useThread(key: string | null): AgentThread | undefined {
  return useSyncExternalStore(subscribe, () => key ? threads.get(key) : undefined);
}

export function useAgentBusy(): boolean {
  return useSyncExternalStore(subscribe, () => active !== null || retrying);
}

/** Keeps items already shown in answers current when they are saved, marked seen, or have full text fetched. */
export function refreshCited(updated: Partial<Item> & { id: string }): void {
  for (const [key, thread] of threads) {
    if (!thread.exchanges.some(exchange => exchange.citations.some(item => item.id === updated.id))) continue;
    publish(key, current => ({ ...current, exchanges: current.exchanges.map(exchange => ({ ...exchange, citations: exchange.citations.map(item => item.id === updated.id ? { ...item, ...updated } : item) })) }));
  }
}

async function agentHeaders(): Promise<Record<string, string>> {
  // The token changes whenever the server restarts, so it is read fresh each time.
  const token = await native.agentToken();
  return token ? { 'X-Fn-Internet-Agent': token } : {};
}

const UNAVAILABLE: AgentStatus = { available: false, busy: false, readable: [], runtimes: [] };
/** What `useAgentStatus` gives before its first answer: the same as unavailable, but a separate object. */
const UNCHECKED: AgentStatus = { ...UNAVAILABLE };

/** Whether the server has answered yet, so a view can wait rather than show one choice and swap it for another. */
export function agentStatusChecked(status: AgentStatus): boolean {
  return status !== UNCHECKED;
}
const AGENT_STATUS_EVENT = 'fn-agent-status-changed';

/** Subscribes to agent CLI, local model, or sharing updates triggered from Settings. */
export function onAgentStatusChanged(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(AGENT_STATUS_EVENT, listener);
  return () => window.removeEventListener(AGENT_STATUS_EVENT, listener);
}

/** Notifies mounted views that agent CLIs, local model settings, or agent sharing changed inside Settings. */
export function refreshAgentStatus(): void {
  modelLists.clear();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AGENT_STATUS_EVENT));
}

/** The agent's state, checked when a reader opens, when Settings changes it, and when the window comes back into focus. */
export function useAgentStatus(): AgentStatus {
  const [status, setStatus] = useState(UNCHECKED);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const response = await fetch(`${apiBase()}/api/v1/agent/status`, { credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json', ...await agentHeaders() } });
        if (response.ok && current) setStatus(await response.json() as AgentStatus);
        // A refusal on the first look still counts as an answer, and a later one keeps what was known.
        else if (current) setStatus(previous => previous === UNCHECKED ? UNAVAILABLE : previous);
      } catch { if (current) setStatus(UNAVAILABLE); }
    };
    void load();
    window.addEventListener('focus', load);
    const stopStatus = onAgentStatusChanged(() => { void load(); });
    return () => {
      current = false;
      window.removeEventListener('focus', load);
      stopStatus();
    };
  }, []);
  return status;
}

export function stopAsking(): void {
  active?.abort();
}

/** What a CLI can run. Asking starts the CLI on the server, so each one is only asked once while the window is open. */
const modelLists = new Map<string, Promise<AgentModel[]>>();

function modelsOf(runtime: string): Promise<AgentModel[]> {
  let list = modelLists.get(runtime);
  if (!list) {
    // An empty answer isn't kept, because the CLI may just have been slow, or signed out.
    list = agentApi<AgentModels>(`/agent/models?runtime=${encodeURIComponent(runtime)}`).then(result => { if (!result.items.length) modelLists.delete(runtime); return result.items; }).catch(() => { modelLists.delete(runtime); return []; });
    modelLists.set(runtime, list);
  }
  return list;
}

export function useModels(runtime: string | undefined): AgentModel[] {
  const [models, setModels] = useState<AgentModel[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => onAgentStatusChanged(() => setVersion(v => v + 1)), []);
  useEffect(() => {
    let current = true;
    setModels([]);
    if (runtime) void modelsOf(runtime).then(list => { if (current) setModels(list); });
    return () => { current = false; };
  }, [runtime, version]);
  return models;
}

let busyElsewhere = false;

function setBusyElsewhere(value: boolean): void {
  if (busyElsewhere === value) return;
  busyElsewhere = value;
  notify();
}

export function useBusyElsewhere(): boolean {
  return useSyncExternalStore(subscribe, () => busyElsewhere);
}

/** Whether the agent can take a question. This window doesn't ask while it's answering, so anything else is another device. */
export async function agentFree(): Promise<boolean> {
  if (active) return false;
  try {
    const status = await (await agentFetch('/status', 'GET', undefined)).json() as { busy?: boolean };
    setBusyElsewhere(Boolean(status.busy));
    return !status.busy;
  } catch {
    return true;
  }
}

export function clearBusyElsewhere(): void {
  setBusyElsewhere(false);
}

export async function stopElsewhere(): Promise<void> {
  await agentApi('/agent/stop', { method: 'POST', body: {} });
  setBusyElsewhere(false);
}

/** Stops only the specified chat's active turn or approved web search, avoiding accidental cancellation of another chat. */
export async function stopChat(chatId: string | null): Promise<void> {
  if (!chatId) {
    await stopElsewhere();
    return;
  }
  await agentApi(`/agent/chats/${encodeURIComponent(chatId)}/stop`, { method: 'POST', body: {} });
  setBusyElsewhere(false);
}

async function agentFetch(path: string, method: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return tokenFetch(`/agent${path}`, method, body, signal);
}

async function tokenFetch(path: string, method: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${apiBase()}/api/v1${path}`, {
    method, signal: signal ?? null, credentials: 'omit', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Fn-Internet': '1', ...await agentHeaders() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A JSON call to a route that needs this server's token, on this computer. */
export async function agentApi<T>(path: string, { method = 'GET', body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await tokenFetch(path, method, body, signal);
  const data = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error || 'The local server could not do that.');
  return data as T;
}

/** A POST expecting binary audio (WAV or MP3) from a route gated by this server run's host token. */
export async function agentAudioBlob(path: string, { body, signal }: { body: unknown; signal?: AbortSignal }): Promise<Blob> {
  const response = await fetch(`${apiBase()}/api/v1${path}`, {
    method: 'POST',
    signal: signal ?? null,
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      Accept: 'audio/wav, audio/mpeg, application/json',
      'Content-Type': 'application/json',
      'X-Fn-Internet': '1',
      ...await agentHeaders(),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let payload: { error?: string; field?: string } = {};
    try { payload = (await response.json()) as typeof payload; } catch { /* Non-JSON error body. */ }
    const message = payload.error || `The request could not be completed (${response.status}).`;
    const field = payload.field?.trim();
    throw new Error(field && !message.toLowerCase().includes(field.toLowerCase()) ? `${message} (${field})` : message);
  }
  return response.blob();
}

/** Lets a stored chat carry on when someone sends another message. */
export function seedThread(key: string, chatId: string, runtime: string | null): void {
  publish(key, thread => thread.threadId === chatId && thread.runtime === runtime ? thread : { ...thread, threadId: chatId, runtime });
}

/** Longer than the last words take to appear (`useRevealedText`), so the stored record doesn't replace an answer partway through them. */
const LAST_WORDS_MS = 900;

/** Drops what the stream showed once the stored record has it. A question that never started stays, with its error. */
export function clearExchanges(key: string): void {
  const finished = threads.get(key)?.exchanges.filter(exchange => exchange.started && !exchange.running) ?? [];
  if (!finished.length) return;
  const wait = Math.max(...finished.map(exchange => (exchange.endedAt ?? 0) + LAST_WORDS_MS - Date.now()));
  // A clock set back meanwhile must not hold it any longer than that.
  if (wait > 0 && wait <= LAST_WORDS_MS) { setTimeout(() => clearExchanges(key), wait); return; }
  publish(key, current => ({ ...current, exchanges: current.exchanges.filter(exchange => exchange.running || !exchange.started) }));
}

/** Starts this place over: the next message begins a new chat, with any agent. What was said stays in the Agent view. */
export function startNewChat(key: string): void {
  publish(key, thread => ({ ...thread, threadId: null, runtime: null, model: null, replies: null, fresh: true, exchanges: thread.exchanges.filter(exchange => exchange.running) }));
}

/** Drops questions that never reached the server, so a place for new messages starts clean. */
export function clearUnsent(key: string): void {
  const thread = threads.get(key);
  if (!thread?.exchanges.some(exchange => !exchange.running && !exchange.started)) return;
  publish(key, current => ({ ...current, exchanges: current.exchanges.filter(exchange => exchange.running || exchange.started) }));
}

/** The story or section a field asks about, as the server looks its chat up. */
export type ChatPlace = { item: string } | { section: string };

/**
 * Finds the chat a story or section has now, so a question asked here carries it on, even after the app was closed.
 * A section's is today's. It's asked each time the field shows, so a chat archived or deleted elsewhere, or a section's
 * chat from a day that has passed, isn't carried on. It waits while a question here is answering, and after the person
 * asked for a new chat, until that chat starts.
 */
export function usePlaceChat(key: string, place: ChatPlace | null, epoch = 0): void {
  const query = !place ? null : 'item' in place ? `item=${encodeURIComponent(place.item)}` : `section=${encodeURIComponent(place.section)}`;
  useEffect(() => {
    if (!query) return;
    let current = true;
    const check = () => {
      void agentApi<{ chat: AgentChat | null }>(`/agent/chats/current?${query}`).then(({ chat }) => {
        const now = threads.get(key);
        if (!current || now?.fresh || now?.exchanges.some(exchange => exchange.running)) return;
        if ((now?.threadId ?? null) === (chat?.id ?? null)) return;
        // What showed for another chat goes with it. Its record is in the Agent view.
        publish(key, thread => ({ ...thread, threadId: chat?.id ?? null, runtime: chat?.runtime ?? null, model: chat?.model ?? null, replies: null, exchanges: thread.exchanges.filter(exchange => !exchange.started) }));
      }).catch(() => { /* The first question finds it, or starts one. */ });
    };
    check();
    window.addEventListener('focus', check);
    window.addEventListener('fn:chats-changed', check);
    window.addEventListener('fn:agent-turn-done', check);
    return () => {
      current = false;
      window.removeEventListener('focus', check);
      window.removeEventListener('fn:chats-changed', check);
      window.removeEventListener('fn:agent-turn-done', check);
    };
  }, [key, query, epoch]);
}

async function startTurn(scope: AgentScope | null, question: string, runtime: string, model: string | null | undefined, threadId: string | null, fresh: boolean, signal: AbortSignal, suggested = false): Promise<Response> {
  const response = await agentFetch(threadId ? `/chats/${encodeURIComponent(threadId)}/messages` : '/messages', 'POST', { question, ...(scope ? { scope } : {}), runtime, ...(model !== undefined ? { model } : {}), ...(suggested ? { suggested: true } : {}), ...(!threadId && fresh ? { fresh: true } : {}) }, signal);
  if (response.ok) return response;
  const data = await response.json().catch(() => null) as { error?: string; code?: string } | null;
  // Only retry without a chat ID when the chat itself was deleted elsewhere, not when an item or image slot returned 404.
  if (response.status === 404 && threadId && data?.error === 'Chat not found.') {
    return startTurn(scope, question, runtime, model, null, false, signal, suggested);
  }
  if (response.status === 409 && (!data?.code || data.code === 'busy')) setBusyElsewhere(true);
  throw new Error(data?.error || 'The agent could not start.');
}

/**
 * Sends a message. With no chat named, the server finds the story's or section's chat or makes a new one, and only once
 * it has taken the message, so a refused one leaves no empty chat behind. `suggested` says the person clicked one of the
 * agent's replies rather than typing it. `onStarted` gives the key the conversation goes by once the server has made its
 * chat, for a message that began with no chat to name. Returns true once the server has started the turn, or false if the
 * request was refused before starting.
 */
export async function ask(key: string, scope: AgentScope | null, question: string, runtime: string, model?: string | null, suggested = false, onStarted?: (chatId: string) => string): Promise<boolean> {
  if (active) return false;
  const controller = new AbortController();
  active = controller;
  let started = false;
  let sawDone = false;
  const id = nextExchange++;
  // One-turn options (`wholeArticle`, `imageSlot`) never carry over to suggested reply buttons.
  const replyScope: AgentScope | null = scope?.kind === 'item' ? { kind: 'item', itemId: scope.itemId } : scope;
  const update = (change: (exchange: Exchange) => Exchange) => publish(key, thread => ({ ...thread, exchanges: thread.exchanges.map(exchange => exchange.id === id ? change(exchange) : exchange) }));
  publish(key, thread => ({ ...thread, ...(model !== undefined ? { model } : {}), replies: null, exchanges: [...thread.exchanges, { id, question, sent: { scope, runtime, model, suggested, onStarted }, text: '', citations: [], proposals: [], error: null, running: true, started: false }] }));
  const onEvent = (event: AgentEvent) => {
    if (event.type === 'started') {
      const named = onStarted?.(event.chatId);
      if (named && named !== key) {
        // What has streamed so far moves with it, so the view that opens on the chat shows this turn.
        const moved = threads.get(key);
        threads = new Map(threads);
        threads.delete(key);
        if (moved) threads.set(named, moved);
        key = named;
      }
      publish(key, thread => ({ ...thread, threadId: event.chatId, runtime: event.runtime, fresh: false }));
      started = true;
      update(exchange => ({ ...exchange, started: true, messageId: event.messageId }));
    }
    else if (event.type === 'progress') update(exchange => ({ ...exchange, status: event.text }));
    else if (event.type === 'activity') {
      const { type: _type, ...now } = event;
      update(exchange => ({ ...exchange, activity: nextActivity(exchange.activity, now) }));
    }
    else if (event.type === 'timing') update(exchange => ({ ...exchange, timing: event.timing }));
    else if (event.type === 'tool') update(exchange => ({
      ...exchange,
      tool: event.name,
      // A card is up, and the model is still writing its last words. The card says what it waits for.
      ...(event.status === 'pending'
        ? { status: 'Finishing the answer' }
        : event.status === 'refused' || event.status === 'error'
          ? { status: 'Working' }
          : {}),
      ...(event.readUntrusted ? { readUntrusted: true } : {}),
      ...(event.sideEffect ? { hasSideEffects: true } : {}),
    }));
    // The person named it in what they just asked, so it runs now, in Connections, where they choose what to add.
    else if (event.type === 'search') { update(exchange => ({ ...exchange, hasSideEffects: true })); openDirectorySearch(event.search); }
    // The person asked to open a page on this computer with browser confirmations turned off.
    else if (event.type === 'page') { update(exchange => ({ ...exchange, hasSideEffects: true })); void openPage(event.page.address).catch(() => {}); }
    else if (event.type === 'ui') { update(exchange => ({ ...exchange, hasSideEffects: true })); void dispatchUiAction(event.action).catch(() => {}); }
    else if (event.type === 'feeds') update(exchange => ({ ...exchange, feeds: [...(exchange.feeds ?? []), ...event.feeds.filter(feed => !exchange.feeds?.some(shown => shown.url === feed.url))] }));
    else if (event.type === 'links') update(exchange => ({ ...exchange, links: [...(exchange.links ?? []), ...event.links.filter(link => !exchange.links?.some(shown => shown.url === link.url))] }));
    else if (event.type === 'undo') {
      update(exchange => {
        if (exchange.messageId) recordMessageChange(exchange.messageId, event.undo);
        return { ...exchange, hasSideEffects: true, changes: [...(exchange.changes ?? []), event.undo] };
      });
    }
    else if (event.type === 'shows') update(exchange => ({ ...exchange, shows: [...(exchange.shows ?? []), ...event.shows.filter(show => !exchange.shows?.some(shown => shown.kind === show.kind && shown.name === show.name))] }));
    else if (event.type === 'help') update(exchange => ({ ...exchange, help: [...(exchange.help ?? []), ...event.help.filter(entry => !exchange.help?.some(shown => shown.kind === entry.kind && shown.id === entry.id))] }));
    else if (event.type === 'replies') publish(key, thread => ({ ...thread, replies: { replies: event.replies, scope: replyScope, runtime, model } }));
    else if (event.type === 'text') update(exchange => ({
      ...exchange,
      text: exchange.text + event.text,
      ...(event.text.trim() ? { status: (exchange.links?.length || exchange.feeds?.length) ? 'Writing summary' : 'Writing answer' } : {}),
    }));
    else if (event.type === 'proposal') update(exchange => (
      exchange.proposals.some(existing => existing.card.id === event.proposal.id)
        ? exchange
        : { ...exchange, proposals: [...exchange.proposals, { card: event.proposal, state: 'open', message: null }] }
    ));
    else if (event.type === 'citations') update(exchange => ({
      ...exchange,
      citations: event.items,
      ...(event.text !== undefined ? { text: event.text } : {}),
    }));
    else if (event.type === 'error') update(exchange => ({ ...exchange, error: event.message }));
    else if (event.type === 'done') {
      sawDone = true;
      if (event.readUntrusted !== undefined) update(exchange => ({ ...exchange, readUntrusted: event.readUntrusted }));
    }
  };
  try {
    // A conversation stays with one agent, so switching agents starts a new one.
    const current = threads.get(key);
    // A chat with no agent yet, such as one started from the CLI, carries on with this one.
    const carriesOn = Boolean(current?.threadId && !current.fresh && (current.runtime === null || current.runtime === runtime));
    const response = await startTurn(scope, question, runtime, model, carriesOn ? current!.threadId : null, Boolean(current?.fresh || current?.threadId), controller.signal, suggested);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop()!;
      for (const line of lines) if (line) onEvent(JSON.parse(line) as AgentEvent);
    }
    buffered += decoder.decode();
    for (const line of buffered.split('\n')) if (line) onEvent(JSON.parse(line) as AgentEvent);
    // A truncated NDJSON stream that closes cleanly without `done` must never look like a completed answer.
    if (!sawDone) {
      update(exchange => exchange.error ? exchange : ({
        ...exchange,
        error: controller.signal.aborted
          ? exchange.text ? STOPPED_BEFORE_FINISHING : STOPPED_BEFORE_ANSWERING
          : 'The agent stopped unexpectedly.',
      }));
    }
  } catch (error) {
    // Stopping ends the stream before the server can say how the answer ended, so it says so here, as the stored copy does.
    update(exchange => ({
      ...exchange,
      error: exchange.error ?? (controller.signal.aborted
        ? exchange.text ? STOPPED_BEFORE_FINISHING : STOPPED_BEFORE_ANSWERING
        : error instanceof Error ? error.message : 'The agent stopped unexpectedly.'),
    }));
  } finally {
    active = null;
    update(exchange => ({ ...exchange, running: false, endedAt: Date.now() }));
    turnEnded();
    if (threads.get(key)?.exchanges.find(exchange => exchange.id === id)?.hasSideEffects) itemsChanged();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('fn:agent-turn-done'));
  }
  return started;
}

/**
 * Synchronously claims a Try again click before checking `agentFree()`, preventing double-clicks from dispatching
 * concurrent turns while the preflight status request is in flight.
 */
export async function claimRetry(run: () => Promise<void> | void): Promise<void> {
  if (active || retrying) return;
  retrying = true;
  notify();
  try {
    if (!await agentFree() || active) return;
    retrying = false;
    notify();
    await run();
  } finally {
    if (retrying) {
      retrying = false;
      notify();
    }
  }
}

/** Asks a question again, exactly as it was sent, after its answer failed or was stopped. */
export async function askAgain(key: string, id: number, targetKey?: string, onRouted?: () => void): Promise<void> {
  if (active || retrying) return;
  const ended = threads.get(key)?.exchanges.find(exchange => exchange.id === id);
  if (!ended || ended.running) return;
  await claimRetry(async () => {
    const latest = threads.get(key)?.exchanges.find(exchange => exchange.id === id);
    if (!latest || latest.running) return;
    const destKey = targetKey || key;
    // The server kept the one it started, so that stays above. One it never took is replaced.
    if (!latest.started && destKey === key) {
      publish(key, thread => ({ ...thread, exchanges: thread.exchanges.filter(exchange => exchange.id !== id) }));
    }
    const { scope, runtime, model, suggested, onStarted } = latest.sent;
    onRouted?.();
    await ask(destKey, scope, latest.question, runtime, model, Boolean(suggested), latest.started && destKey === key ? undefined : onStarted);
  });
}

/** Opens a clean new Agent chat with `text` prefilled in the composer, focused for the person to finish and send. */
export function openAgentDraft(text: string, navigate: (hash: string) => void, intent: ComposerIntent = 'default'): void {
  clearUnsent('agent:new');
  setComposerDraft(text);
  setComposerIntent(intent);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('fn:composer-draft'));
  navigate('agent');
}

/** Only these settings and local actions can come from a card, whatever a proposal holds. Paths, ports, and sharing are never among them. */
async function applyInWindow(windowChange: AppSettingsChange | OpenPageChange | DirectorySearchChange | UiWindowAction): Promise<void> {
  if ('ui' in windowChange) return dispatchUiAction(windowChange);
  if ('address' in windowChange) return openPage(windowChange.address);
  if ('query' in windowChange) return openDirectorySearch(windowChange);
  const { refreshEnabled, keepRunning, theme, textSize } = windowChange;
  const change = { ...(refreshEnabled === undefined ? {} : { refreshEnabled }), ...(keepRunning === undefined ? {} : { keepRunning }) };
  if (theme) chooseTheme(theme);
  if (textSize) chooseTextSize(textSize);
  if (!Object.keys(change).length) return;
  await native.updateSettings(change);
  await serverReady();
}

/** Some settings restart the server, and nothing can load until it is back with its new token. */
async function serverReady(): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await tokenFetch('/agent/status', 'GET', undefined);
      if (response.ok && (await response.json() as AgentStatus).available) return;
    } catch { /* It is still starting. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

/** Carries out a person's decision. Only this window has the token that can apply a proposal, and the server claims the card first so one that ran out or was used changes nothing here. */
async function decideCard(
  card: ConfirmationCard,
  decision: 'apply' | 'decline',
  context?: { chatId?: string; threadKey?: string },
): Promise<ConfirmationOutcome> {
  try {
    const inWindow = decision === 'apply' && card.windowChange;
    const response = await agentFetch(`/proposals/${encodeURIComponent(card.id)}`, 'POST', { digest: card.digest, decision, ...(inWindow ? { fromWindow: true } : {}) });
    const data = await response.json() as ConfirmationOutcome & { error?: string };
    if (response.ok && data.status === 'applied' && inWindow) {
      try { await applyInWindow(card.windowChange!); }
      catch (error) { return { status: 'failed', message: error instanceof Error ? error.message : typeof error === 'string' ? error : 'The app could not complete that action.', localFailure: true }; }
    }
    if (data.status === 'applied' && data.podcastsChanged) window.dispatchEvent(new Event('podcast-playback-changed'));
    if (data.status === 'applied' && data.queueChanged) window.dispatchEvent(new Event('fn:open-up-next'));
    if (data.status === 'applied' && (data.notesChanged || data.audioNoteId)) window.dispatchEvent(new Event('fn:notes-changed'));
    if (data.status === 'applied' && data.continuationMessageId) {
      window.dispatchEvent(new CustomEvent('fn:chat-continued', {
        detail: {
          ...(context?.chatId ? { chatId: context.chatId } : {}),
          ...(context?.threadKey ? { threadKey: context.threadKey } : {}),
          messageId: data.continuationMessageId,
        },
      }));
    }
    return response.ok ? data : { status: 'failed', message: data.error || 'That change could not be made.' };
  } catch (error) {
    // On an ambiguous transport error we do not know whether the server applied the card, so keep it open and trigger a status reload.
    window.dispatchEvent(new CustomEvent('fn:chat-continued', {
      detail: {
        ...(context?.chatId ? { chatId: context.chatId } : {}),
        ...(context?.threadKey ? { threadKey: context.threadKey } : {}),
      },
    }));
    return { status: 'unavailable', message: typeof error === 'string' ? error : 'Could not reach the local server. Try again in a moment.', retryable: true };
  }
}

async function pollExchangeContinuation(key: string, exchangeId: number, chatId: string, messageId: string): Promise<void> {
  let consecutiveErrors = 0;
  try {
    for (let attempt = 0; attempt < 450; attempt += 1) {
      const current = threads.get(key);
      if (!current || !current.exchanges.some(exchange => exchange.id === exchangeId)) return;
      try {
        let found: ChatMessage | undefined;
        const first: { messages: { items: ChatMessage[]; total: number; nextOffset: number | null } } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=0`);
        found = first.messages.items.find(message => message.id === messageId);
        if (!found && first.messages.total > 100) {
          // Read the first page, then the tail page if needed, so very long chats find the newly appended continuation without paging through the whole chat.
          const tailOffset = Math.max(100, first.messages.total - 100);
          const tail: { messages: { items: ChatMessage[]; nextOffset: number | null } } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=${tailOffset}`);
          found = tail.messages.items.find(message => message.id === messageId);
        }
        consecutiveErrors = 0;
        const stillPresent = threads.get(key)?.exchanges.some(exchange => exchange.id === exchangeId);
        if (!stillPresent) return;
        if (found) {
          publish(key, thread => ({
            ...thread,
            exchanges: thread.exchanges.map(exchange => {
              if (exchange.id !== exchangeId) return exchange;
              const prev = exchange.continuations ?? [];
              const exists = prev.some(entry => entry.id === found!.id);
              const next = exists ? prev.map(entry => entry.id === found!.id ? found! : entry) : [...prev, found!];
              return { ...exchange, continuations: next };
            }),
          }));
          if (found.complete) return;
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'Chat not found.') return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 8) return;
        await new Promise(resolve => setTimeout(resolve, Math.min(2_500, 800 * consecutiveErrors)));
        continue;
      }
      await new Promise(resolve => setTimeout(resolve, 800));
    }
  } finally {
    setBusyElsewhere(false);
  }
}

function overlayFromOutcome(decision: 'apply' | 'decline', outcome: ConfirmationOutcome): ProposalOverlay {
  if (outcome.status === 'applied') {
    return {
      state: 'applied',
      decision,
      message: outcome.detail ?? null,
      notice: null,
      ...(outcome.audioNoteId ? { audioNoteId: outcome.audioNoteId } : {}),
      ...(outcome.queueChanged ? { queueChanged: true as const } : {}),
    };
  }
  if (outcome.status === 'declined') {
    return { state: 'declined', decision, message: null, notice: null };
  }
  if (outcome.status === 'unavailable' && outcome.retryable) {
    return { state: 'open', message: null, notice: outcome.message };
  }
  return { state: 'failed', decision, message: outcome.message, notice: null, ...(outcome.status === 'failed' && outcome.localFailure ? { localFailure: true as const } : {}) };
}

/** Decides a stored card through the shared proposal state store so live/stored handoffs stay seamless. */
export async function decideStoredCard(card: ConfirmationCard, decision: 'apply' | 'decline', chatId: string): Promise<ConfirmationOutcome> {
  if (proposalStates.get(card.id)?.state === 'working') {
    return { status: 'unavailable', message: 'This card is already being processed.', retryable: true };
  }
  setProposalOverlay(card.id, { state: 'working', decision, message: null, notice: null });
  const outcome = await decideCard(card, decision, { chatId });
  setProposalOverlay(card.id, overlayFromOutcome(decision, outcome));
  cardDecided();
  if (outcome.status === 'applied') itemsChanged();
  return outcome;
}

export async function decide(key: string, exchangeId: number, card: ConfirmationCard, decision: 'apply' | 'decline'): Promise<ConfirmationOutcome> {
  if (proposalStates.get(card.id)?.state === 'working') {
    return { status: 'unavailable', message: 'This card is already being processed.', retryable: true };
  }
  const syncOverlay = (overlay: ProposalOverlay) => {
    setProposalOverlay(card.id, overlay);
    publish(key, thread => ({
      ...thread,
      exchanges: thread.exchanges.map(exchange => exchange.id !== exchangeId ? exchange : {
        ...exchange,
        proposals: exchange.proposals.map(proposal => proposal.card.id === card.id ? { ...proposal, ...overlay } : proposal),
      }),
    }));
  };
  syncOverlay({ state: 'working', decision, message: null, notice: null });
  const chatId = threads.get(key)?.threadId ?? undefined;
  // A yes on a search card while its answer is still being written waits on the server, and runs when the answer ends.
  const outcome = await decideCard(card, decision, { ...(chatId ? { chatId } : {}), threadKey: key });
  syncOverlay(overlayFromOutcome(decision, outcome));
  cardDecided();
  if (outcome.status === 'applied') itemsChanged();
  if (outcome.status === 'applied' && outcome.continuationMessageId && chatId) {
    void pollExchangeContinuation(key, exchangeId, chatId, outcome.continuationMessageId);
  }
  return outcome;
}

/** Takes back a change the agent made with no card. What happened is kept with the answer, so the button doesn't come back when the view does. */
export async function undoChange(key: string, exchangeId: number, changeId: string): Promise<boolean> {
  const mark = (result: Pick<QuickChange, 'undone' | 'problem'>) => publish(key, thread => ({ ...thread, exchanges: thread.exchanges.map(exchange => exchange.id !== exchangeId ? exchange : { ...exchange, changes: exchange.changes?.map(change => change.id === changeId ? { ...change, ...result } : change) }) }));
  try {
    const response = await agentFetch('/undo', 'POST', { id: changeId });
    const data = await response.json() as { undone?: string; error?: string };
    if (response.ok) { mark({ undone: true }); itemsChanged(); }
    else mark({ problem: data.error || 'That could not be taken back.' });
    return response.ok;
  } catch {
    mark({ problem: 'The local server could not be reached.' });
    return false;
  }
}

const RUNTIME_KEY = 'fn-internet.agent-runtime';
let chosenRuntime: string | null = null;
try { chosenRuntime = localStorage.getItem(RUNTIME_KEY); } catch { /* The first ready agent is used. */ }

/** The agent in use, ready or not, and every ready one. `runtimeInUse` says which that is. */
export function useChosenRuntime(status: AgentStatus): { runtime: AgentRuntimeStatus | undefined; ready: AgentRuntimeStatus[] } {
  const chosen = useSyncExternalStore(subscribe, () => chosenRuntime);
  return { runtime: runtimeInUse(status.runtimes, chosen), ready: status.runtimes.filter(entry => entry.ready) };
}

export function chooseRuntime(id: string): void {
  chosenRuntime = id;
  try { localStorage.setItem(RUNTIME_KEY, id); } catch { /* It lasts until the app closes. */ }
  notify();
}

export function clearChosenRuntime(onlyIfId?: string): void {
  if (onlyIfId && chosenRuntime !== onlyIfId) return;
  chosenRuntime = null;
  try { localStorage.removeItem(RUNTIME_KEY); } catch { /* It lasts until the app closes. */ }
  notify();
}

const NOTICE_KEY = 'fn-internet.agent-notice';
let noticeSeen = new Set<string>();
try { noticeSeen = new Set((localStorage.getItem(NOTICE_KEY) ?? '').split(',').filter(Boolean)); } catch { /* It shows again next time. */ }

export function useNoticeSeen(runtime: string): boolean {
  // Self-hosted local/Tailscale models are explicitly configured by the user in Settings and never send data to a cloud provider.
  return useSyncExternalStore(subscribe, () => runtime === 'local-model' || noticeSeen.has(runtime));
}

export function markNoticeSeen(runtime: string): void {
  noticeSeen.add(runtime);
  try { localStorage.setItem(NOTICE_KEY, [...noticeSeen].join(',')); } catch { /* It shows again next time. */ }
  notify();
}
