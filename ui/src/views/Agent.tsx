import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowUp, Check, Copy, Ellipsis, FileDown, Pencil, Plus, Square, Trash2, X } from 'lucide-react';
import { agentApi, agentFree, ask, chooseRuntime, clearExchanges, composerDraft, decideCard, markNoticeSeen, seedThread, setComposerDraft, stopAsking, useAgentBusy, useAgentStatus, useChosenRuntime, useNoticeSeen, useThread, type Proposal } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { citationParts } from '../../../src/core/citations.ts';
import { excerptTime } from '../../../src/core/podcast-excerpts.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { openPage } from '../lib/browser.ts';
import { chatCopy, type CopyFormat, type CopyMessage } from '../lib/chat-copy.ts';
import { useApp, useTask } from '../lib/context.ts';
import { ago, plural } from '../lib/format.ts';
import { safeLink } from '../lib/links.ts';
import { settledMessages } from '../lib/live-turn.ts';
import type { AgentChat, AgentRuntimeStatus, AgentStatus, BackupFile, ChatMessage, ChatSearchHit, ConfirmationCard, Item, Note, Page } from '../lib/types.ts';
import { AnswerActions, Answers, AnswerText, BusyElsewhere, FirstUseNotice, loginLabel, ModelMenu, ProposalCard, Question, SearchFeeds, SuggestedShows, useCopy } from '../components/Ask.tsx';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from '../components/Menu.tsx';
import { useMentions } from '../components/Mentions.tsx';
import { Empty, SearchBox, Segmented } from '../components/ui.tsx';

type Tab = 'chats' | 'archived' | 'notes';
const TABS = [['chats', 'Chats'], ['archived', 'Archived'], ['notes', 'Notes']] as const;
const MAX_MESSAGES = 2000;
const MAX_COMPOSER_CHARS = 4000;

const storedState = (card: ConfirmationCard): Proposal['state'] => {
  if (card.status === 'applied' || card.status === 'declined' || card.status === 'failed') return card.status;
  return card.status === 'expired' ? 'expired' : card.status === 'working' ? 'working' : 'open';
};

/** A whole chat from the stored record, a page at a time. */
async function loadChat(chatId: string): Promise<{ chat: AgentChat | null; messages: ChatMessage[] }> {
  const messages: ChatMessage[] = [];
  let chat: AgentChat | null = null;
  let offset: number | null = 0;
  while (offset !== null && messages.length < MAX_MESSAGES) {
    const page: { chat: AgentChat; messages: Page<ChatMessage> } = await agentApi(`/agent/chats/${encodeURIComponent(chatId)}?limit=100&offset=${offset}`);
    chat = page.chat;
    messages.push(...page.messages.items);
    offset = page.messages.nextOffset;
  }
  return { chat, messages };
}

/** A stored message as words to copy: what the window shows, and nothing a card would run. */
const messageCopy = (message: ChatMessage): CopyMessage => ({
  role: message.role, text: message.text, error: message.error, citations: message.citations,
  cards: message.proposals.map(card => ({ title: card.title, changes: card.changes, state: storedState(card), outcome: card.outcome ?? null })),
});

const agentName = (status: AgentStatus, runtime: string | null) => status.runtimes.find(entry => entry.id === runtime)?.name ?? 'Agent';

/** What a chat's menu or bar is doing in place of its title. */
type Editing = { chatId: string; kind: 'rename' | 'delete'; where: 'row' | 'bar' };

/** The match is plain text with its words marked, whatever it holds. */
function Snippet({ hit }: { hit: ChatSearchHit }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  hit.highlights.forEach(([from, to], index) => {
    if (from < at) return;
    parts.push(hit.snippet.slice(at, from), <mark key={index}>{hit.snippet.slice(from, to)}</mark>);
    at = to;
  });
  parts.push(hit.snippet.slice(at));
  return <span className="row-excerpt">{parts}</span>;
}

function StoredCard({ card, onDecided }: { card: ConfirmationCard; onDecided(): void }) {
  const [working, setWorking] = useState(false);
  // What the click did shows at once, whatever the reload that follows finds.
  const [settled, setSettled] = useState<{ state: Proposal['state']; message: string | null } | null>(null);
  const choose = (decision: 'apply' | 'decline') => {
    setWorking(true);
    void decideCard(card, decision).then(outcome => {
      setWorking(false);
      if (outcome.status === 'applied') setSettled({ state: 'applied', message: outcome.detail ?? null });
      else if (outcome.status === 'declined') setSettled({ state: 'declined', message: null });
      else setSettled({ state: 'failed', message: outcome.message });
      onDecided();
    });
  };
  return <ProposalCard card={card} state={working ? 'working' : settled?.state ?? storedState(card)} message={settled ? settled.message : card.outcome ?? null} onChoose={choose} />;
}

function Message({ message, chatId, found, onDecided }: { message: ChatMessage; chatId: string; found: boolean; onDecided(): void }) {
  const { fail } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (found) ref.current?.scrollIntoView({ block: 'center' }); }, [found]);
  const open = (item: ChatMessage['citations'][number]) => {
    const link = safeLink(item.url);
    if (link) void openPage(link).catch(fail);
  };
  if (message.role === 'user') return <Question ref={ref} text={message.text} found={found} />;
  return (
    <div ref={ref} className={`answer${found ? ' is-found' : ''}`}>
      {message.text && <AnswerText text={message.text} running={false} cited={message.citations} onOpen={open} />}
      {message.feeds && message.feeds.length > 0 && <SearchFeeds feeds={message.feeds} chatId={chatId} messageId={message.id} />}
      {message.shows && message.shows.length > 0 && <SuggestedShows shows={message.shows} />}
      {message.proposals.map(card => <StoredCard key={card.id} card={card} onDecided={onDecided} />)}
      {message.error && <p className="error-text answer-error" role="alert">{message.error}</p>}
      {message.complete && (message.text || message.proposals.length > 0) && <AnswerActions message={messageCopy(message)} />}
    </div>
  );
}

function Composer({ status, chat, onSend }: { status: AgentStatus; chat: AgentChat | null; onSend(question: string, runtime: string, model: string | null): void }) {
  const { runtime: chosen, ready } = useChosenRuntime(status);
  const busy = useAgentBusy();
  const [draft, setDraft] = useState(composerDraft);
  // A chat stays with one agent, because neither can read the other's history.
  const runtime: AgentRuntimeStatus | undefined = chat?.runtime ? status.runtimes.find(entry => entry.id === chat.runtime) : chosen;
  const noticed = useNoticeSeen(runtime?.id ?? '');
  const [model, setModel] = useState<string | null>(chat?.model ?? null);
  // A choice belongs to one chat, and a new chat starts on the agent's default.
  useEffect(() => { setModel(chat?.model ?? null); }, [chat?.id, chat?.model, runtime?.id]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight + 2}px`;
  }, [draft, noticed, runtime?.ready]);
  const mentions = useMentions(draft, setDraft, field);
  // Text handed over from the Browser view is used once, and waits for the person to finish it.
  useEffect(() => {
    const box = field.current;
    if (!box || !composerDraft()) return;
    setComposerDraft('');
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [noticed, runtime?.ready]);
  if (!runtime) return <p className="ask-bar chat-composer ask-state">{status.available ? 'Set up an agent in Connections to chat.' : 'The agent is not available here.'}</p>;
  if (!runtime.ready) return <p className="ask-bar chat-composer ask-state">This chat uses {runtime.name}, which is not ready. {runtime.problem}</p>;
  if (!noticed) return <div className="ask-bar chat-composer"><FirstUseNotice runtime={runtime} onDone={() => markNoticeSeen(runtime.id)} /></div>;
  const send = () => {
    const question = draft.trim();
    if (!question || busy) return;
    void agentFree().then(free => {
      if (!free) return;
      setDraft('');
      onSend(question, runtime.id, model);
    });
  };
  return (
    <form className="ask-bar chat-composer" onSubmit={event => { event.preventDefault(); send(); }}>
      <div className="ask-row">
        <textarea ref={field} aria-label="Message" data-ask-field={chat ? `chat:${chat.id}` : 'agent'} rows={1} placeholder="Ask, or tell it what to change…" maxLength={MAX_COMPOSER_CHARS} value={draft} {...mentions.aria} onChange={event => setDraft(event.currentTarget.value)} onSelect={mentions.onSelect} onBlur={mentions.onBlur} onKeyDown={event => {
          if (mentions.onKeyDown(event)) return;
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send(); }
        }} />
        {mentions.list}
        {busy
          ? <button type="button" className="icon-btn send-btn is-stop" title="Stop" aria-label="Stop" onClick={stopAsking}><Square size={11} fill="currentColor" /></button>
          : <button type="submit" className="icon-btn send-btn" title="Send" aria-label="Send" disabled={!draft.trim()}><ArrowUp size={15} /></button>}
      </div>
      <BusyElsewhere />
      <p className="ask-state">
        {!chat?.runtime && ready.length > 1
          ? <select className="ask-runtime" aria-label="Agent" value={runtime.id} disabled={busy} onChange={event => chooseRuntime(event.currentTarget.value)}>{ready.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select>
          : runtime.name}<ModelMenu runtime={runtime.id} value={model} disabled={busy} onChange={setModel} /> · {loginLabel(runtime)}
        {!runtime.versionChecked && runtime.version && <span title={`Version ${runtime.version} has not been through this app's full check.`}> · untested version</span>}
      </p>
    </form>
  );
}

/** Renaming a chat in place, in its row or its bar. */
function RenameForm({ chat, className, onSave, onCancel }: { chat: AgentChat; className: string; onSave(title: string): Promise<void>; onCancel(): void }) {
  const [busy, run] = useTask();
  const [title, setTitle] = useState(chat.title);
  return (
    <form className={className} onSubmit={event => { event.preventDefault(); if (title.trim()) void run(() => onSave(title.trim())); }}>
      <input aria-label="Chat name" autoFocus maxLength={120} value={title} onFocus={event => event.currentTarget.select()} onChange={event => setTitle(event.currentTarget.value)} onKeyDown={event => { if (event.key === 'Escape') onCancel(); }} />
      <button type="submit" className="icon-btn" title="Save name" aria-label="Save name" disabled={busy || !title.trim()}><Check size={15} /></button>
      <button type="button" className="icon-btn" title="Cancel" aria-label="Cancel" onClick={onCancel}><X size={15} /></button>
    </form>
  );
}

/** Deleting stays the person's own action, and it asks first. */
function DeleteConfirm({ chat, onDelete, onKeep, compact }: { chat: AgentChat; onDelete(): Promise<void>; onKeep(): void; compact: boolean }) {
  const [busy, run] = useTask();
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { keep.current?.focus(); }, []);
  return <>
    <span className={compact ? 'row-text' : 'hint chat-bar-question'}>
      {compact ? <><span className="row-title">Delete “{chat.title}”?</span><span className="row-excerpt">Its messages and cards go with it. Library items stay.</span></> : 'Delete this chat and everything in it? Library items stay.'}
    </span>
    <span className="actions confirm-actions">
      <button type="button" className="btn btn-small btn-remove" disabled={busy} onClick={() => void run(onDelete)}>Delete</button>
      <button ref={keep} type="button" className="btn btn-small" onClick={onKeep} onKeyDown={event => { if (event.key === 'Escape') onKeep(); }}>Keep</button>
    </span>
  </>;
}

function ChatBar({ chat, editing, actions, onMenu }: { chat: AgentChat; editing: Editing | null; actions: ChatActions; onMenu(place: MenuPlace): void }) {
  const copy = useCopy();
  const mine = editing?.chatId === chat.id && editing.where === 'bar' ? editing.kind : null;
  if (mine === 'rename') return <RenameForm chat={chat} className="detail-bar chat-bar" onSave={title => actions.rename(chat, title)} onCancel={actions.stopEditing} />;
  return (
    <div className="detail-bar chat-bar" data-tauri-drag-region>
      {mine === 'delete' ? <DeleteConfirm chat={chat} compact={false} onDelete={() => actions.remove(chat)} onKeep={actions.stopEditing} /> : <>
        <h1 className="chat-title">{chat.title}</h1>
        {chat.automationId && <a className="text-btn" href={`#automations/${encodeURIComponent(chat.automationId)}`} title="This chat is one run of an automation">Automation</a>}
        <button type="button" className="icon-btn" title="Copy chat" aria-label="Copy chat" onClick={() => void copy(actions.words(chat, 'text'), 'Chat copied.')}><Copy size={14} /></button>
        <button type="button" className="icon-btn" title="More" aria-label="Chat actions" aria-haspopup="menu" onClick={event => onMenu({ x: 0, y: 0, under: event.currentTarget.getBoundingClientRect() })}><Ellipsis size={16} /></button>
      </>}
    </div>
  );
}

function Conversation({ chatId, foundMessage, status, reload, editing, actions, onMenu, onSend }: { chatId: string; foundMessage: string | null; status: AgentStatus; reload: number; editing: Editing | null; actions: ChatActions; onMenu(chat: AgentChat, place: MenuPlace): void; onSend(question: string, runtime: string, model: string | null): void }) {
  const { epoch, fail, loadStatus, loadSources, navigate } = useApp();
  const [chat, setChat] = useState<AgentChat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const threadKey = `chat:${chatId}`;
  const thread = useThread(threadKey);
  const running = Boolean(thread?.exchanges.some(exchange => exchange.running));
  const apply = useCallback((found: { chat: AgentChat | null; messages: ChatMessage[] }) => {
    setChat(found.chat);
    setMessages(found.messages);
    if (found.chat) seedThread(threadKey, found.chat.id, found.chat.runtime);
    return found.messages;
  }, [threadKey]);
  const load = useCallback(async () => apply(await loadChat(chatId)), [apply, chatId]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = (initial: boolean) => {
      void loadChat(chatId).then(found => {
        if (!active) return;
        const rows = apply(found);
        // What's on screen is the stored record once a turn has finished.
        if (running) return;
        clearExchanges(threadKey);
        if (rows.some(message => !message.complete)) timer = setTimeout(() => poll(false), 800);
      }).catch(error => {
        if (!active) return;
        if (error instanceof Error && error.message === 'Chat not found.') navigate('agent', { replace: true });
        else if (initial) fail(error);
      });
    };
    poll(true);
    return () => { active = false; clearTimeout(timer); };
  // A running turn reloads when it ends, by way of `reload`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, chatId, epoch, reload, running, threadKey]);
  const decided = () => {
    void load().catch(fail);
    void loadStatus().catch(() => {});
    void loadSources().catch(() => {});
  };
  const last = useRef<HTMLDivElement>(null);
  const latest = thread?.exchanges.at(-1);
  useEffect(() => { if (latest?.running) last.current?.scrollIntoView({ block: 'end' }); }, [latest?.running, latest?.text]);
  useEffect(() => { if (!foundMessage) last.current?.scrollIntoView({ block: 'end' }); }, [foundMessage, messages.length]);
  const openCited = (url: string) => { const link = safeLink(url); if (link) void openPage(link).catch(fail); };
  return (
    <section className="detail-pane" aria-label="Chat">
      {chat && <ChatBar chat={chat} editing={editing} actions={actions} onMenu={place => onMenu(chat, place)} />}
      <div className="detail-scroll">
        <div className="detail chat-log">
          {settledMessages(messages, thread?.exchanges ?? []).map(message => <Message key={message.id} message={message} chatId={chatId} found={message.id === foundMessage} onDecided={decided} />)}
          <Answers threadKey={threadKey} onOpen={item => openCited(item.url)} onChanged={decided} />
          <div ref={last} aria-hidden="true" />
        </div>
      </div>
      <Composer status={status} chat={chat} onSend={onSend} />
    </section>
  );
}

function NoteView({ note, onDeleted }: { note: Note; onDeleted(): void }) {
  const [busy, run] = useTask();
  const player = usePodcastPlayback();
  const line = note.body.slice(note.body.lastIndexOf('\n') + 1);
  const ref = citationParts(line).find(part => typeof part !== 'string' && part.raw === line);
  const id = typeof ref === 'object' ? ref.id : undefined;
  const [source, setSource] = useState<Item | null>(null);
  useEffect(() => {
    let current = true;
    if (id) void api<Item>(`/items/${encodeURIComponent(id)}`).then(item => {
      if (current && item.connectorId === 'podcast') setSource(item);
    }).catch(() => {});
    return () => { current = false; };
  }, [id]);
  const linked = source && source.id === id && typeof ref === 'object' ? ref : null;
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="detail-pane" aria-label="Note">
      <div className="detail-bar chat-bar" data-tauri-drag-region>
        <h1 className="chat-title">{note.title}</h1>
        {confirming ? <>
          <span className="hint">Delete this note?</span>
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => { await api(`/notes/${encodeURIComponent(note.id)}`, { method: 'DELETE' }); onDeleted(); })}>Delete</button>
          <button type="button" className="btn btn-small" onClick={() => setConfirming(false)}>Keep</button>
        </> : <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirming(true)}><Trash2 size={14} /></button>}
      </div>
      <div className="detail-scroll">
        <div className="detail">
          <p className="row-meta">{note.createdBy === 'agent' ? 'Written by the agent' : 'Written by you'} · {ago(note.updatedAt)}</p>
          <p className="answer-text">{linked ? note.body.slice(0, -line.length).trimEnd() : note.body}</p>
          {linked && source && <button className="text-btn" onClick={() => void run(() => player.openPassage(source, linked.seconds ?? null))}>
            {linked.seconds === undefined ? 'Open cited episode' : `Open citation at ${excerptTime(linked.seconds)}`}
          </button>}
        </div>
      </div>
    </section>
  );
}

/** What the menus and bar do to a chat. Every change is the person's click, here in the window, never an agent tool. */
interface ChatActions {
  rename(chat: AgentChat, title: string): Promise<void>;
  remove(chat: AgentChat): Promise<void>;
  stopEditing(): void;
  /** The chat as words, fetched from the stored record so it holds every message. */
  words(chat: AgentChat, format: CopyFormat): Promise<string>;
}

/** Chats with the agent, from the same stored record the API, CLI, and MCP use. */
export function AgentView() {
  const { route, navigate, fail, epoch, announce } = useApp();
  const status = useAgentStatus();
  const chatId = route.chatId;
  const [tab, setTab] = useState<Tab>('chats');
  const [query, setQuery] = useState('');
  const [chats, setChats] = useState<AgentChat[]>([]);
  const [hits, setHits] = useState<ChatSearchHit[] | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [note, setNote] = useState<Note | null>(null);
  const [found, setFound] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState<{ chat: AgentChat; place: MenuPlace; where: Editing['where'] } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [, run] = useTask();
  const copy = useCopy();
  const trimmed = query.trim();
  const changed = () => setReload(value => value + 1);

  useEffect(() => {
    if (tab === 'notes') return;
    let current = true;
    void agentApi<Page<AgentChat>>(`/agent/chats?limit=100&archived=${tab === 'archived'}`)
      .then(page => { if (current) setChats(page.items); })
      .catch(error => { if (current) fail(error); });
    return () => { current = false; };
  }, [epoch, fail, reload, tab]);
  useEffect(() => {
    if (tab !== 'notes') return;
    let current = true;
    const timer = setTimeout(() => {
      void api<Page<Note>>(`/notes?limit=100${trimmed ? `&query=${encodeURIComponent(trimmed)}` : ''}`)
        .then(page => { if (current) setNotes(page.items); })
        .catch(error => { if (current) fail(error); });
    }, trimmed ? 180 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [epoch, fail, reload, tab, trimmed]);
  useEffect(() => {
    if (tab === 'notes' || !trimmed) { setHits(null); return; }
    let current = true;
    const timer = setTimeout(() => {
      agentApi<Page<ChatSearchHit>>(`/agent/chats/search?limit=50&query=${encodeURIComponent(trimmed)}`)
        .then(page => { if (current) setHits(page.items); })
        // Something with no letters or numbers has nothing to search for.
        .catch(() => { if (current) setHits([]); });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  }, [epoch, reload, tab, trimmed]);

  const send = (question: string, runtime: string, model: string | null) => {
    void (async () => {
      let id = chatId;
      if (!id) {
        id = (await agentApi<AgentChat>('/agent/chats', { method: 'POST', body: { runtime } })).id;
        seedThread(`chat:${id}`, id, runtime);
        navigate(`agent/${encodeURIComponent(id)}`);
      }
      setFound(null);
      await ask(`chat:${id}`, null, question, runtime, model);
      changed();
    })().catch(fail);
  };
  const pick = (id: string, message: string | null = null) => { setFound(message); setNote(null); setEditing(null); navigate(`agent/${encodeURIComponent(id)}`); };
  const path = (chat: AgentChat) => `/agent/chats/${encodeURIComponent(chat.id)}`;
  const patch = async (chat: AgentChat, body: { title?: string; archived?: boolean }) => { await agentApi<AgentChat>(path(chat), { method: 'PATCH', body }); changed(); };
  const actions: ChatActions = {
    rename: async (chat, title) => { await patch(chat, { title }); setEditing(null); },
    remove: async chat => {
      await agentApi(path(chat), { method: 'DELETE' });
      setEditing(null);
      if (chat.id === chatId) navigate('agent', { replace: true });
      changed();
      announce('Chat deleted.');
    },
    stopEditing: () => setEditing(null),
    words: (chat, format) => loadChat(chat.id).then(({ chat: stored, messages }) => chatCopy({ title: stored?.title ?? chat.title, agent: agentName(status, stored?.runtime ?? chat.runtime) }, messages.map(messageCopy), format)),
  };
  const entries = (chat: AgentChat, where: Editing['where']): (MenuEntry | typeof SEPARATOR)[] => [
    { label: 'Rename', icon: <Pencil size={14} />, onSelect: () => setEditing({ chatId: chat.id, kind: 'rename', where }) },
    {
      label: chat.archived ? 'Unarchive' : 'Archive', icon: chat.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />,
      onSelect: () => void run(async () => { await patch(chat, { archived: !chat.archived }); announce(chat.archived ? 'Moved back to Chats.' : 'Archived. It stays searchable.'); }),
    },
    SEPARATOR,
    { label: 'Copy as text', icon: <Copy size={14} />, onSelect: () => void copy(actions.words(chat, 'text'), 'Chat copied.') },
    { label: 'Copy as Markdown', icon: <Copy size={14} />, onSelect: () => void copy(actions.words(chat, 'markdown'), 'Chat copied as Markdown.') },
    {
      label: 'Export', icon: <FileDown size={14} />,
      onSelect: () => void run(async () => {
        const file = await agentApi<BackupFile>('/agent/chats/export', { method: 'POST', body: { chatId: chat.id } });
        announce(`Exported to ${file.name}, in the library's backups folder.`);
      }),
    },
    SEPARATOR,
    { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, onSelect: () => setEditing({ chatId: chat.id, kind: 'delete', where }) },
  ];
  const openMenu = (chat: AgentChat, place: MenuPlace, where: Editing['where']) => { setEditing(null); setMenu({ chat, place, where }); };
  const under = (element: Element): MenuPlace => ({ x: 0, y: 0, under: element.getBoundingClientRect() });
  const onNotes = tab === 'notes';
  return (
    <div className="reader">
      <section className="list-pane" aria-label="Chats">
        <div className="pane-head" data-tauri-drag-region>
          <div className="pane-title"><h1>Agent</h1></div>
          <button type="button" className="icon-btn" title="New chat" aria-label="New chat" onClick={() => { setFound(null); setNote(null); setEditing(null); setTab('chats'); navigate('agent'); }}><Plus size={16} /></button>
        </div>
        <div className="list-tools"><Segmented label="Show" value={tab} options={TABS} onChange={next => { setTab(next); setNote(null); setEditing(null); }} /></div>
        <div className="list-tools"><SearchBox value={query} onChange={setQuery} placeholder={onNotes ? 'Search notes' : 'Search all chats'} /></div>
        <div className="list-scroll">
          {onNotes && notes.map(entry => (
            <button key={entry.id} type="button" className="row" aria-current={note?.id === entry.id ? 'true' : undefined} onClick={() => setNote(entry)}>
              <span className="row-text"><span className="row-title">{entry.title}</span><span className="row-excerpt">{entry.body}</span><span className="row-meta"><time dateTime={entry.updatedAt}>{ago(entry.updatedAt)}</time></span></span>
            </button>
          ))}
          {onNotes && !notes.length && <Empty title={trimmed ? 'No matching notes' : 'No notes yet'} detail={trimmed ? undefined : 'Ask the agent to keep a digest or a reading list here.'} />}
          {!onNotes && hits?.map(hit => (
            <button key={`${hit.kind}:${hit.proposalId ?? hit.messageId ?? hit.chatId}`} type="button" className="row" aria-current={hit.chatId === chatId && hit.messageId === found ? 'true' : undefined} onClick={() => pick(hit.chatId, hit.messageId)}>
              <span className="row-text"><span className="row-title">{hit.chatTitle}</span><Snippet hit={hit} /><span className="row-meta">{hit.archived && <span>Archived</span>}<time dateTime={hit.createdAt}>{ago(hit.createdAt)}</time></span></span>
            </button>
          ))}
          {!onNotes && hits?.length === 0 && <Empty title="Nothing found" />}
          {!onNotes && !hits && chats.map(chat => {
            const mine = editing?.chatId === chat.id && editing.where === 'row' ? editing.kind : null;
            if (mine === 'rename') return <RenameForm key={chat.id} chat={chat} className="row row-edit" onSave={title => actions.rename(chat, title)} onCancel={actions.stopEditing} />;
            if (mine === 'delete') return <div key={chat.id} className="row row-confirm" role="group" aria-label="Delete chat"><DeleteConfirm chat={chat} compact onDelete={() => actions.remove(chat)} onKeep={actions.stopEditing} /></div>;
            const menuOpen = menu?.chat.id === chat.id && menu.where === 'row';
            return (
              <div key={chat.id} className={`row-wrap${menuOpen ? ' is-menu' : ''}`} onContextMenu={event => { event.preventDefault(); openMenu(chat, { x: event.clientX, y: event.clientY }, 'row'); }}>
                <button type="button" className="row" aria-current={chat.id === chatId ? 'true' : undefined} onClick={() => pick(chat.id)}
                  onKeyDown={event => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); openMenu(chat, under(event.currentTarget), 'row'); } }}>
                  <span className="row-text">
                    <span className="row-title">{chat.title}</span>
                    <span className="row-meta"><time dateTime={chat.updatedAt}>{ago(chat.updatedAt)}</time>{chat.messageCount > 0 && <span>· {plural(chat.messageCount, 'message')}</span>}</span>
                  </span>
                </button>
                <button type="button" className="icon-btn row-more" title="More" aria-label={`Actions for ${chat.title}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={event => openMenu(chat, under(event.currentTarget), 'row')}><Ellipsis size={15} /></button>
              </div>
            );
          })}
          {!onNotes && !hits && !chats.length && <Empty title={tab === 'archived' ? 'No archived chats' : 'No chats yet'} />}
        </div>
      </section>
      {note ? <NoteView key={note.id} note={note} onDeleted={() => { setNote(null); changed(); }} /> : chatId
        ? <Conversation key={chatId} chatId={chatId} foundMessage={found} status={status} reload={reload} editing={editing} actions={actions} onMenu={(chat, place) => openMenu(chat, place, 'bar')} onSend={send} />
        : (
          <section className="detail-pane" aria-label="New chat">
            <div className="detail-bar" data-tauri-drag-region><h1 className="chat-title">New chat</h1></div>
            <div className="detail-scroll"><Empty title="Ask about your library, or ask it to change something" detail="It proposes changes as cards, and nothing changes until you apply one." /></div>
            <Composer status={status} chat={null} onSend={send} />
          </section>
        )}
      {menu && <Menu label={`Actions for ${menu.chat.title}`} place={menu.place} entries={entries(menu.chat, menu.where)} onClose={() => setMenu(null)} />}
    </div>
  );
}
