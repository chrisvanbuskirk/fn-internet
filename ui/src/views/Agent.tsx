import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowUp, Check, Copy, Ellipsis, FileDown, FileText, Headphones, Pencil, Plus, Square, Trash2, X } from 'lucide-react';
import { agentApi, agentFree, ask, chooseRuntime, clearBusyElsewhere, clearExchanges, clearUnsent, composerDraft, composerIntent, consumeComposerIntent, markNoticeSeen, seedThread, setComposerDraft, stopAsking, useAgentBusy, useAgentStatus, useChosenRuntime, useNoticeSeen, useThread, type ComposerIntent } from '../lib/agent.ts';
import { automationStarterPrompts } from '../lib/composer-draft.ts';
import { api, isNotFound, noteAudioUrl } from '../lib/api.ts';
import { citationParts } from '../../../src/core/citations.ts';
import { excerptTime } from '../../../src/core/podcast-excerpts.ts';
import { chatCopy, type CopyFormat } from '../lib/chat-copy.ts';
import { useApp, useTask } from '../lib/context.ts';
import { ago, plural } from '../lib/format.ts';
import { SECTION_NAMES } from '../lib/refresh.ts';
import { NETWORK_NAMES } from '../lib/people.ts';
import { useOpenItem } from '../lib/open-item.ts';
import { settledMessages } from '../lib/live-turn.ts';
import type { AgentChat, AgentRuntimeStatus, AgentStatus, Automation, BackupFile, ChatMessage, ChatSearchHit, Item, Note, NoteAudioMeta, NoteAudioStatus, Page } from '../lib/types.ts';
import { Answers, AskField, BusyElsewhere, FirstUseNotice, loginLabel, ModelMenu, useCopy, useStickToBottom } from '../components/Ask.tsx';
import { ChatSoFar, loadChat, Message, messageCopy } from '../components/StoredChat.tsx';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from '../components/Menu.tsx';
import { useMentions } from '../components/Mentions.tsx';
import { Empty, SearchBox, Segmented } from '../components/ui.tsx';

type Tab = 'chats' | 'reading' | 'activity' | 'archived' | 'notes';
/**
 * Which chats each tab asks the server for. Chats are the ones started here. Reading holds each story's chat and each
 * section's. Activity holds requests made on Home and ones a program sent, which is where a card can be waiting with
 * nobody looking. Archived shows them all, as it always has.
 */
const TABS = [['chats', 'Chats'], ['reading', 'Reading'], ['activity', 'Activity'], ['archived', 'Archived'], ['notes', 'Notes']] as const;
const ORIGINS: Partial<Record<Tab, string>> = { chats: 'chat', reading: 'item,section', activity: 'home,program' };
const EMPTY: Record<Exclude<Tab, 'notes'>, { title: string; detail?: string }> = {
  chats: { title: 'No chats yet' },
  reading: { title: 'Nothing asked while reading yet', detail: 'A question about a story or a section is kept here, one chat for each story.' },
  activity: { title: 'No activity yet', detail: 'Requests made on Home, and ones a program sends, are kept here.' },
  archived: { title: 'No archived chats' },
};
/** Where a message goes before it has a chat. The server makes the chat once it has taken the message. */
const NEW_CHAT = 'agent:new';
/** The names the window's sections go by, as their fields ask about them. */
const PLACES: Record<string, string> = { ...SECTION_NAMES, ...NETWORK_NAMES, today: 'Today', everything: 'Everything', saved: 'Saved', websites: 'Websites', podcasts: 'Podcasts', youtube: 'YouTube', people: 'People', transcripts: 'Transcripts' };
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/** A section's name. One source's own page goes by the source's name, or says it's gone. */
const placeName = (section: string, sources: readonly { id: string; name: string }[]): string => {
  if (section.startsWith('source:')) return sources.find(source => source.id === section.slice(7))?.name ?? 'A removed source';
  if (section.startsWith('folder:')) return section.slice(7);
  if (section.startsWith('note:')) return 'A note';
  return PLACES[section] ?? 'A section';
};
/** What a chat is about, for one that began beside a story or a section. A story that has left the library still says so. */
const aboutLabel = (chat: AgentChat, sources: readonly { id: string; name: string }[]): string | null => {
  if (chat.context?.kind === 'item') return chat.context.removed ? 'Removed story' : chat.context.title ?? 'A story in your library';
  if (chat.context?.kind === 'section') return `${placeName(chat.context.section, sources)} · ${dayLabel(chat.context.day)}`;
  return chat.origin === 'home' ? 'Asked on Home' : chat.origin === 'program' ? 'From a program' : null;
};
const MAX_COMPOSER_CHARS = 4000;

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

function Composer({ status, chat, onSend }: { status: AgentStatus; chat: AgentChat | null; onSend(question: string, runtime: string, model: string | null): void }) {
  const { runtime: chosen, ready } = useChosenRuntime(status);
  const busy = useAgentBusy();
  const [draft, setDraft] = useState(() => (chat ? '' : composerDraft()));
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
  // Text handed over from the Browser view, Automations, or Command Palette targets a new chat once and waits to be finished.
  useEffect(() => {
    if (chat) return;
    const consume = () => {
      const pending = composerDraft();
      if (!pending) return;
      setDraft(pending);
      setComposerDraft('');
      requestAnimationFrame(() => {
        const box = field.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    };
    consume();
    window.addEventListener('fn:composer-draft', consume);
    return () => window.removeEventListener('fn:composer-draft', consume);
  }, [chat, noticed, runtime?.ready]);
  if (!runtime) return <p className="ask-bar chat-composer ask-state">{status.available ? 'Set up an agent in Settings to chat.' : 'The agent is not available here.'}</p>;
  if (chat?.runtime && !runtime.ready) return <p className="ask-bar chat-composer ask-state">This chat uses {runtime.name}, which is not ready. {runtime.problem}</p>;
  const switcherChoices = ready.some(entry => entry.id === runtime.id) ? ready : [runtime, ...ready];
  if (!noticed) return <div className="ask-bar chat-composer"><FirstUseNotice runtime={runtime} choices={!chat?.runtime ? switcherChoices : undefined} onDone={() => markNoticeSeen(runtime.id)} /></div>;
  const send = () => {
    const question = draft.trim();
    if (!question || busy || !runtime.ready) return;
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
          : <button type="submit" className="icon-btn send-btn" title="Send" aria-label="Send" disabled={!draft.trim() || !runtime.ready}><ArrowUp size={15} /></button>}
      </div>
      <BusyElsewhere />
      {!runtime.ready && <p className="ask-state" role="status">{runtime.name} is unavailable{runtime.problem ? `: ${runtime.problem}` : '.'}</p>}
      <p className="ask-state">
        {!chat?.runtime && switcherChoices.length > 1
          ? <select className="ask-runtime" aria-label="Agent" value={runtime.id} disabled={busy} onChange={event => chooseRuntime(event.currentTarget.value)}>{switcherChoices.map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.ready ? '' : ' (unavailable)'}</option>)}</select>
          : runtime.name}{runtime.ready && <ModelMenu runtime={runtime.id} value={model} disabled={busy} onChange={setModel} />} · {loginLabel(runtime)}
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

function ChatBar({ chat, automationNoteId, editing, actions, onMenu }: { chat: AgentChat; automationNoteId?: string | null; editing: Editing | null; actions: ChatActions; onMenu(place: MenuPlace): void }) {
  const copy = useCopy();
  const { fail, sources } = useApp();
  const { openItemById } = useOpenItem();
  const about = aboutLabel(chat, sources);
  const story = chat.context?.kind === 'item' && !chat.context.removed ? chat.context.itemId : null;
  // The story opens in its source's list (or Saved for saved links), where podcasts play and stored article text shows.
  const openStory = (id: string) => void openItemById(id).catch(fail);
  const mine = editing?.chatId === chat.id && editing.where === 'bar' ? editing.kind : null;
  if (mine === 'rename') return <RenameForm chat={chat} className="detail-bar chat-bar" onSave={title => actions.rename(chat, title)} onCancel={actions.stopEditing} />;
  return (
    <div className="detail-bar chat-bar" data-tauri-drag-region>
      {mine === 'delete' ? <DeleteConfirm chat={chat} compact={false} onDelete={() => actions.remove(chat)} onKeep={actions.stopEditing} /> : <>
        <h1 className="chat-title">{chat.title}</h1>
        {about && (story
          ? <button type="button" className="text-btn chat-about" title="Open this story" onClick={() => openStory(story)}>{about}</button>
          : <span className="hint chat-about">{about}</span>)}
        {automationNoteId && <a className="text-btn" href={`#agent/note/${encodeURIComponent(automationNoteId)}`} title="Open the note written by this automation">Open note</a>}
        {chat.automationId && <a className="text-btn" href={`#automations/${encodeURIComponent(chat.automationId)}`} title="This chat is one run of an automation">Automation</a>}
        <button type="button" className="icon-btn" title="Copy chat" aria-label="Copy chat" onClick={() => void copy(actions.words(chat, 'text'), 'Chat copied.')}><Copy size={14} /></button>
        <button type="button" className="icon-btn" title="More" aria-label="Chat actions" aria-haspopup="menu" onClick={event => onMenu({ x: 0, y: 0, under: event.currentTarget.getBoundingClientRect() })}><Ellipsis size={16} /></button>
      </>}
    </div>
  );
}

function Conversation({ chatId, foundMessage, status, reload, editing, actions, onMenu, onSend, onDecided }: { chatId: string; foundMessage: string | null; status: AgentStatus; reload: number; editing: Editing | null; actions: ChatActions; onMenu(chat: AgentChat, place: MenuPlace): void; onSend(question: string, runtime: string, model: string | null): void; /** A card here was decided, so the list's waiting marks change. */ onDecided(): void }) {
  const { epoch, fail, loadStatus, loadSources, navigate } = useApp();
  const { openItem, openCitation } = useOpenItem();
  const [chat, setChat] = useState<AgentChat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [automationNoteId, setAutomationNoteId] = useState<string | null>(null);
  const [pollTick, setPollTick] = useState(0);
  const hadIncomplete = useRef(false);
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
    const onContinued = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string }>).detail;
      if (detail?.chatId && detail.chatId !== chatId) return;
      setPollTick(tick => tick + 1);
    };
    window.addEventListener('fn:chat-continued', onContinued);
    return () => window.removeEventListener('fn:chat-continued', onContinued);
  }, [chatId]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    const poll = (initial: boolean) => {
      void loadChat(chatId).then(found => {
        if (!active) return;
        consecutiveErrors = 0;
        const rows = apply(found);
        // What's on screen is the stored record once a turn has finished.
        if (running) return;
        clearExchanges(threadKey);
        const incomplete = rows.some(message => !message.complete);
        const workingProposal = rows.some(message => message.proposals.some(card => card.status === 'working'));
        if (incomplete || workingProposal) {
          hadIncomplete.current = true;
          timer = setTimeout(() => poll(false), 800);
        } else if (hadIncomplete.current) {
          hadIncomplete.current = false;
          clearBusyElsewhere();
          window.dispatchEvent(new Event('fn:notes-changed'));
        }
      }).catch(error => {
        if (!active) return;
        if (error instanceof Error && error.message === 'Chat not found.') {
          navigate('agent', { replace: true });
          return;
        }
        consecutiveErrors += 1;
        if (initial && consecutiveErrors === 1 && !hadIncomplete.current) fail(error);
        if (consecutiveErrors < 8) {
          timer = setTimeout(() => poll(false), Math.min(2_500, 800 * consecutiveErrors));
        }
      });
    };
    poll(true);
    return () => { active = false; clearTimeout(timer); };
  // A running turn reloads when it ends, by way of `reload`.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, chatId, epoch, pollTick, reload, running, threadKey]);
  const hasIncomplete = messages.some(message => !message.complete);
  useEffect(() => {
    if (!chat?.automationId) { setAutomationNoteId(null); return; }
    let active = true;
    void agentApi<{ automation: Automation }>(`/agent/automations/${encodeURIComponent(chat.automationId)}?limit=1`)
      .then(read => { if (active) setAutomationNoteId(read.automation.lastNoteId ?? null); })
      .catch(() => { if (active) setAutomationNoteId(null); });
    return () => { active = false; };
  }, [chat?.automationId, hasIncomplete, messages.length, reload]);
  const decided = () => {
    onDecided();
    setPollTick(tick => tick + 1);
    void load().catch(fail);
    void loadStatus().catch(() => {});
    void loadSources().catch(() => {});
  };
  const last = useRef<HTMLDivElement>(null);
  const prevExchangeCount = useRef(0);
  const initialScrolledChat = useRef<string | null>(null);
  const exchangeCount = thread?.exchanges.length ?? 0;
  const latest = thread?.exchanges.at(-1);
  const latestProposals = latest?.proposals.length ?? 0;
  const lastStoredTextLen = messages.at(-1)?.text.length ?? 0;
  const nearBottomRef = useStickToBottom(last, chatId);
  useEffect(() => {
    const newTurn = exchangeCount > prevExchangeCount.current;
    prevExchangeCount.current = exchangeCount;
    if (!newTurn && !latest?.running && latestProposals === 0 && !latest?.error && exchangeCount === 0) return;
    if (!newTurn && !nearBottomRef.current) return;
    const frame = requestAnimationFrame(() => {
      const scroller = last.current?.closest('.detail-scroll');
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        nearBottomRef.current = true;
      } else {
        last.current?.scrollIntoView({ block: 'end' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [exchangeCount, latest?.running, latest?.text, latest?.tool, latest?.error, latestProposals, nearBottomRef]);
  useEffect(() => {
    if (foundMessage || !messages.length) return;
    const firstForChat = initialScrolledChat.current !== chatId;
    if (firstForChat) initialScrolledChat.current = chatId;
    if (!firstForChat && !nearBottomRef.current) return;
    const frame = requestAnimationFrame(() => {
      const scroller = last.current?.closest('.detail-scroll');
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        nearBottomRef.current = true;
      } else {
        last.current?.scrollIntoView({ block: 'end' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [chatId, foundMessage, messages.length, lastStoredTextLen, nearBottomRef]);
  return (
    <section className="detail-pane" aria-label="Chat">
      {chat && <ChatBar chat={chat} automationNoteId={automationNoteId} editing={editing} actions={actions} onMenu={place => onMenu(chat, place)} />}
      <div className="detail-scroll">
        <div className="detail chat-log">
          {settledMessages(messages, thread?.exchanges ?? []).map((message, index, all) => {
            const question = message.role === 'assistant' ? all.slice(0, index).reverse().find(entry => entry.role === 'user')?.text : undefined;
            const canAutomate = !chat?.automationId && chat?.origin !== 'item';
            return <Message key={message.id} message={message} chatId={chatId} found={message.id === foundMessage} onDecided={decided} onCited={openCitation} noteTitle={question} automatePrompt={canAutomate ? question : undefined} automateTarget={chat?.origin === 'home' ? 'home' : 'note'} />;
          })}
          <Answers threadKey={threadKey} onOpen={item => openItem(item, item.seconds)} onChanged={decided} />
          <div ref={last} aria-hidden="true" />
        </div>
      </div>
      <Composer status={status} chat={chat} onSend={onSend} />
    </section>
  );
}

/** Renders a note's body with every inline item:ID and item:ID@seconds citation as a clickable local link. */
function NoteBody({ body, onOpen }: { body: string; onOpen(item: Item, seconds?: number): void }) {
  const parts = citationParts(body);
  const ids = [...new Set(parts.flatMap(part => typeof part === 'string' ? [] : [part.id]))].slice(0, 20);
  const idsKey = ids.join(',');
  const [items, setItems] = useState<Map<string, Item>>(new Map());
  const [loaded, setLoaded] = useState(!idsKey);
  useEffect(() => {
    if (!idsKey) { setItems(new Map()); setLoaded(true); return; }
    let current = true;
    setLoaded(false);
    void Promise.all(idsKey.split(',').map(id => api<Item>(`/items/${encodeURIComponent(id)}`).then(item => [id, item] as const, () => null)))
      .then(entries => {
        if (!current) return;
        const found = new Map<string, Item>();
        for (const entry of entries) if (entry) found.set(entry[0], entry[1]);
        setItems(found);
        setLoaded(true);
      });
    return () => { current = false; };
  }, [idsKey]);
  return (
    <p className="answer-text">
      {parts.map((part, index) => {
        if (typeof part === 'string') return part;
        const found = items.get(part.id);
        if (!found) {
          if (!loaded) return <span key={index} className="citation citation-gone">{part.raw}</span>;
          return <span key={index} className="citation citation-gone" title="No longer in your library">{part.raw}</span>;
        }
        const label = part.seconds === undefined ? found.title : `${found.title} · ${excerptTime(part.seconds)}`;
        return <button key={index} type="button" className="citation citation-btn" title={`${found.sourceName}: ${found.title}`} onClick={() => onOpen(found, part.seconds)}>{label}</button>;
      })}
    </p>
  );
}

function NoteEditor({ initial, onSave, onCancel }: { initial: { id?: string; title: string; body: string }; onSave(note: Note): void; onCancel(): void }) {
  const { announce, fail } = useApp();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [busy, run] = useTask();
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle || !cleanBody) return;
    void run(async () => {
      const saved = await api<Note>(initial.id ? `/notes/${encodeURIComponent(initial.id)}` : '/notes', {
        method: initial.id ? 'PATCH' : 'POST',
        body: { title: cleanTitle, body: cleanBody },
      });
      announce(initial.id ? 'Note saved.' : 'Note created.');
      onSave(saved);
    }).catch(fail);
  };
  return (
    <section className="detail-pane" aria-label={initial.id ? 'Edit note' : 'New note'}>
      <form className="note-editor-form" onSubmit={save}>
        <div className="detail-bar chat-bar" data-tauri-drag-region>
          <h1 className="chat-title">{initial.id ? 'Edit note' : 'New note'}</h1>
          <button type="button" className="btn btn-small" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-small" disabled={busy || !title.trim() || !body.trim()}>Save</button>
        </div>
        <div className="detail-scroll">
          <div className="detail note-editor">
            <input type="text" className="note-title-input" value={title} maxLength={200} placeholder="Note title" aria-label="Note title" autoFocus onChange={event => setTitle(event.currentTarget.value)} />
            <textarea className="note-body-input" value={body} maxLength={12_000} placeholder="Write your note…" aria-label="Note body" rows={16} onChange={event => setBody(event.currentTarget.value)} />
            <p className="hint">{body.length.toLocaleString()} / 12,000 characters. You can reference library items with item:ID.</p>
          </div>
        </div>
      </form>
    </section>
  );
}

function NoteAudioBar({ noteId, noteBodyLength, refreshKey }: { noteId: string; noteBodyLength: number; refreshKey: number }) {
  const { fail, announce } = useApp();
  const [status, setStatus] = useState<NoteAudioStatus | null>(null);
  const [busyAction, setBusyAction] = useState<'openai' | 'elevenlabs' | 'remove' | null>(null);
  const [confirmProvider, setConfirmProvider] = useState<'openai' | 'elevenlabs' | null>(null);
  const [revision, setRevision] = useState(0);
  const activeNote = useRef(noteId);
  activeNote.current = noteId;

  const loadMeta = useCallback(() => {
    const target = noteId;
    void api<NoteAudioStatus>(`/notes/${encodeURIComponent(target)}/audio/meta`)
      .then(data => { if (activeNote.current === target) setStatus(data); }, () => { if (activeNote.current === target) setStatus(null); });
  }, [noteId]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta, refreshKey]);

  useEffect(() => {
    const onNotesChanged = () => {
      setRevision(n => n + 1);
      loadMeta();
    };
    window.addEventListener('fn:notes-changed', onNotesChanged);
    return () => window.removeEventListener('fn:notes-changed', onNotesChanged);
  }, [loadMeta]);

  if (!status || (!status.audio && !status.providers.length)) return null;

  const regenerateProvider = status.audio
    ? (status.providers.includes(status.audio.provider) ? status.audio.provider : status.providers[0] ?? null)
    : null;

  const costNote = (provider: 'openai' | 'elevenlabs') => {
    const preview = status.previews?.[provider];
    const company = provider === 'openai' ? 'OpenAI' : 'ElevenLabs';
    if (preview) {
      const trunc = preview.truncated ? ` (truncated to ${preview.maxChars.toLocaleString('en-US')} characters)` : '';
      return `Sends ${preview.chars.toLocaleString('en-US')} characters to ${company}${trunc} (${preview.cost}).`;
    }
    const capped = Math.min(noteBodyLength, provider === 'openai' ? 4_000 : 10_000);
    if (provider === 'openai') {
      const inputTokens = Math.ceil(capped / 3) + 80;
      const outputTokens = Math.min(4_096, Math.max(100, Math.ceil(capped * 2.4)));
      const ceilCents = Math.max(1, Math.ceil((inputTokens * 0.60 + outputTokens * 20) / 10_000));
      return `Sends up to ${capped.toLocaleString('en-US')} characters to OpenAI Realtime (at most $${(ceilCents / 100).toFixed(2)}).`;
    }
    const ceilCents = Math.max(1, Math.ceil((capped / 1_000) * 0.30 * 100));
    return `Sends up to ${capped.toLocaleString('en-US')} characters to ElevenLabs (at most $${(ceilCents / 100).toFixed(2)}).`;
  };

  const generate = async (provider: 'openai' | 'elevenlabs') => {
    const target = noteId;
    const preview = status.previews?.[provider];
    setConfirmProvider(null);
    setBusyAction(provider);
    try {
      const audio = await agentApi<NoteAudioMeta>(`/notes/${encodeURIComponent(target)}/audio`, {
        method: 'POST',
        body: { provider, ...(preview ? { voice: preview.voice, digest: preview.digest } : {}) },
      });
      if (activeNote.current !== target) return;
      setStatus(prev => ({
        audio,
        providers: prev?.providers ?? [provider],
        ...(prev?.previews ? { previews: prev.previews } : {}),
      }));
      setRevision(n => n + 1);
      window.dispatchEvent(new Event('fn:notes-changed'));
      announce('Audio briefing ready.');
    } catch (error) {
      if (activeNote.current === target) fail(error);
    } finally {
      if (activeNote.current === target) setBusyAction(null);
    }
  };

  const remove = async () => {
    const target = noteId;
    setConfirmProvider(null);
    setBusyAction('remove');
    try {
      await agentApi(`/notes/${encodeURIComponent(target)}/audio`, { method: 'DELETE' });
      if (activeNote.current !== target) return;
      setStatus(prev => prev ? { ...prev, audio: null } : null);
      window.dispatchEvent(new Event('fn:notes-changed'));
      announce('Audio briefing removed.');
    } catch (error) {
      if (activeNote.current === target) fail(error);
    } finally {
      if (activeNote.current === target) setBusyAction(null);
    }
  };

  return (
    <div className="note-audio-bar">
      <div className="note-audio-head">
        <span className="note-audio-label"><Headphones size={13} aria-hidden="true" /> Audio briefing</span>
        <div className="note-audio-actions">
          {confirmProvider ? (
            <>
              <span className="hint">{costNote(confirmProvider)}</span>
              <button type="button" className="btn btn-small" disabled={busyAction !== null} onClick={() => void generate(confirmProvider)}>Confirm</button>
              <button type="button" className="btn btn-small" disabled={busyAction !== null} onClick={() => setConfirmProvider(null)}>Cancel</button>
            </>
          ) : status.audio ? (
            <>
              {regenerateProvider && (
                <button type="button" className="btn btn-small" disabled={busyAction !== null} onClick={() => setConfirmProvider(regenerateProvider)}>
                  {busyAction === regenerateProvider ? 'Generating…' : 'Regenerate'}
                </button>
              )}
              <button type="button" className="btn btn-small" disabled={busyAction !== null} onClick={() => void remove()}>
                {busyAction === 'remove' ? 'Removing…' : 'Remove audio'}
              </button>
            </>
          ) : (
            status.providers.map(provider => (
              <button key={provider} type="button" className="btn btn-small" disabled={busyAction !== null} onClick={() => setConfirmProvider(provider)}>
                {busyAction === provider ? 'Generating…' : `Listen with ${provider === 'openai' ? 'OpenAI' : 'ElevenLabs'}`}
              </button>
            ))
          )}
        </div>
      </div>
      {status.audio && (
        <div className="note-audio-player">
          <audio
            key={`${noteId}-${revision}-${status.audio.generatedAt}`}
            aria-label="Audio briefing"
            controls
            crossOrigin="anonymous"
            preload="metadata"
            src={noteAudioUrl(noteId)}
            onError={() => loadMeta()}
          />
          <p className="row-meta">
            {status.audio.provider === 'openai' ? 'OpenAI' : 'ElevenLabs'} · {status.audio.chars.toLocaleString('en-US')} characters · {ago(status.audio.generatedAt)}
          </p>
        </div>
      )}
    </div>
  );
}

function NoteView({ note, status, onUpdated, onDeleted, onChanged }: { note: Note; status: AgentStatus; onUpdated(note: Note): void; onDeleted(): void; onChanged(): void }) {
  const [busy, run] = useTask();
  const copy = useCopy();
  const { openItem } = useOpenItem();
  const { runtime, ready: runtimes } = useChosenRuntime(status);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [audioRefreshKey, setAudioRefreshKey] = useState(0);
  const refreshNote = () => {
    onChanged();
    setAudioRefreshKey(n => n + 1);
    void api<Note>(`/notes/${encodeURIComponent(note.id)}`).then(onUpdated, error => {
      if (isNotFound(error)) onDeleted();
    });
  };
  if (editing) {
    return <NoteEditor initial={note} onSave={saved => { setEditing(false); onUpdated(saved); }} onCancel={() => setEditing(false)} />;
  }
  return (
    <section className="detail-pane" aria-label="Note">
      <div className="detail-bar chat-bar" data-tauri-drag-region>
        <h1 className="chat-title">{note.title}</h1>
        {confirming ? <>
          <span className="hint">Delete this note?</span>
          <button type="button" className="btn btn-small btn-remove" disabled={busy} onClick={() => void run(async () => { await api(`/notes/${encodeURIComponent(note.id)}`, { method: 'DELETE' }); onDeleted(); })}>Delete</button>
          <button type="button" className="btn btn-small" onClick={() => setConfirming(false)}>Keep</button>
        </> : <>
          <button type="button" className="icon-btn" title="Copy note" aria-label="Copy note" onClick={() => void copy(`${note.title}\n\n${note.body}`, 'Note copied.')}><Copy size={14} /></button>
          <button type="button" className="icon-btn" title="Edit note" aria-label="Edit note" onClick={() => setEditing(true)}><Pencil size={14} /></button>
          <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirming(true)}><Trash2 size={14} /></button>
        </>}
      </div>
      <div className="detail-scroll">
        <div className="detail">
          <p className="row-meta">{note.createdBy === 'agent' ? 'Written by the agent' : 'Written by you'} · {ago(note.updatedAt)}</p>
          <NoteAudioBar key={note.id} noteId={note.id} noteBodyLength={note.title.length + note.body.length} refreshKey={audioRefreshKey} />
          <NoteBody body={note.body} onOpen={openItem} />
          <ChatSoFar threadKey={`section:note:${note.id}`} onOpen={openItem} onChanged={refreshNote} />
          <Answers threadKey={`section:note:${note.id}`} onOpen={openItem} onChanged={refreshNote} />
        </div>
      </div>
      {runtime && (
        <AskField key={note.id} runtime={runtime} choices={runtimes} threadKey={`section:note:${note.id}`} scope={{ kind: 'section', section: `note:${note.id}` }} placeholder="Ask about this note…" className="ask-bar" showNotice />
      )}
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
  const { route, navigate, fail, epoch, announce, sources } = useApp();
  const { openItem } = useOpenItem();
  const status = useAgentStatus();
  const { runtime: activeRuntime } = useChosenRuntime(status);
  const starterNoticeSeen = useNoticeSeen(activeRuntime?.id ?? '');
  const agentBusy = useAgentBusy();
  const chatId = route.chatId;
  const routeNoteId = route.noteId;
  const [tab, setTab] = useState<Tab>('chats');
  const [query, setQuery] = useState('');
  const [chats, setChats] = useState<AgentChat[]>([]);
  const [hits, setHits] = useState<ChatSearchHit[] | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [note, setNote] = useState<Note | null>(null);
  const [creatingNote, setCreatingNote] = useState(false);
  const [noteMenu, setNoteMenu] = useState<{ note: Note; place: MenuPlace } | null>(null);
  const [found, setFound] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState<{ chat: AgentChat; place: MenuPlace; where: Editing['where'] } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [intent, setIntent] = useState<ComposerIntent>(() => (chatId || routeNoteId ? 'default' : (composerIntent() ?? 'default')));
  const [, run] = useTask();
  const copy = useCopy();
  const trimmed = query.trim();
  const changed = () => setReload(value => value + 1);
  // Keep note/new-chat state synced with hash navigation (#agent, #agent/<chatId>, #agent/note/<noteId>).
  useEffect(() => {
    if (routeNoteId) {
      let current = true;
      setTab('notes');
      setCreatingNote(false);
      setIntent('default');
      void api<Note>(`/notes/${encodeURIComponent(routeNoteId)}`).then(loaded => {
        if (current) setNote(loaded);
      }, error => {
        if (current) fail(error);
      });
      return () => { current = false; };
    }
    setNote(null);
    setCreatingNote(false);
    if (chatId) setIntent('default');
    else {
      const next = consumeComposerIntent();
      if (next) setIntent(next);
    }
  }, [chatId, fail, routeNoteId]);
  useEffect(() => {
    const onDraft = () => {
      if (chatId || routeNoteId) return;
      const next = consumeComposerIntent();
      if (next) setIntent(next);
    };
    window.addEventListener('fn:composer-draft', onDraft);
    return () => window.removeEventListener('fn:composer-draft', onDraft);
  }, [chatId, routeNoteId]);
  useEffect(() => {
    const refresh = () => setReload(value => value + 1);
    window.addEventListener('fn:notes-changed', refresh);
    window.addEventListener('fn:chats-changed', refresh);
    return () => {
      window.removeEventListener('fn:notes-changed', refresh);
      window.removeEventListener('fn:chats-changed', refresh);
    };
  }, []);
  const unsent = useThread(chatId ? null : NEW_CHAT);
  // Cards waiting under Activity, counted whichever tab is showing, so one a program asked for is never out of sight.
  const [waiting, setWaiting] = useState(0);
  const tabs = TABS.map(([key, text]) => [key, key === 'activity' && waiting ? `${text} ${waiting}` : text] as const);

  useEffect(() => {
    if (tab === 'notes') return;
    let current = true;
    const listed = `/agent/chats?limit=100&archived=${tab === 'archived'}${ORIGINS[tab] ? `&origin=${ORIGINS[tab]}` : ''}`;
    // Under Activity, every chat with a card waiting comes first, however old, then the rest, each newest first.
    void Promise.all([agentApi<Page<AgentChat>>(listed), tab === 'activity' ? agentApi<Page<AgentChat>>(`${listed}&waiting=true`) : null])
      .then(([page, waiting]) => {
        if (!current) return;
        const first = waiting?.items ?? [];
        setChats([...first, ...page.items.filter(chat => !first.some(shown => shown.id === chat.id))]);
      })
      .catch(error => { if (current) fail(error); });
    return () => { current = false; };
  }, [epoch, fail, reload, tab]);
  useEffect(() => {
    let current = true;
    const count = () => void agentApi<Page<AgentChat>>(`/agent/chats?limit=100&origin=${ORIGINS.activity}&waiting=true`)
      .then(page => { if (current) setWaiting(page.items.reduce((sum, chat) => sum + chat.waiting, 0)); })
      .catch(() => { /* The count stays as it was. */ });
    count();
    // A program can ask at any time, with this view already open.
    const timer = setInterval(count, 15_000);
    return () => { current = false; clearInterval(timer); };
  }, [epoch, reload]);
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
      setFound(null);
      setIntent('default');
      if (chatId) await ask(`chat:${chatId}`, null, question, runtime, model);
      else {
        // No chat is made first. The server makes it once it has taken the message, and this opens it then, so a
        // message it refuses leaves no empty chat in the list.
        clearUnsent(NEW_CHAT);
        await ask(NEW_CHAT, null, question, runtime, model, false, id => { navigate(`agent/${encodeURIComponent(id)}`); return `chat:${id}`; });
      }
      changed();
    })().catch(fail);
  };
  const pick = (id: string, message: string | null = null) => { setFound(message); setNote(null); setEditing(null); setIntent('default'); navigate(`agent/${encodeURIComponent(id)}`); };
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
  const presentKinds = new Set(sources.map(source => source.connectorId));
  const starterPrompts = (() => {
    const prompts: string[] = [];
    if (sources.length > 0) prompts.push('Brief me on Today’s top stories');
    if (presentKinds.has('rss') && status.readable.includes('rss')) prompts.push('What unread articles from my websites are worth reading?');
    if (['x', 'bluesky', 'mastodon'].some(id => presentKinds.has(id) && status.readable.includes(id))) prompts.push('What are the people I follow talking about today?');
    if (presentKinds.has('podcast') && status.readable.includes('podcast')) prompts.push('Summarize key ideas from my recent podcast transcripts');
    if (status.readable.includes('saved-page')) prompts.push('Review my Saved links and group them by topic');
    if (sources.length > 0) prompts.push('Which of my sources have been quiet or noisy lately?');
    return prompts.slice(0, 6);
  })();
  const automationPrompts = automationStarterPrompts(presentKinds, status.readable, sources.length > 0);
  const visiblePrompts = intent === 'automation' ? automationPrompts : starterPrompts;
  const sendStarter = (prompt: string) => {
    if (!activeRuntime || agentBusy) return;
    void agentFree().then(free => {
      if (free) send(prompt, activeRuntime.id, null);
    });
  };
  return (
    <div className="reader">
      <section className="list-pane" aria-label="Chats">
        <div className="pane-head" data-tauri-drag-region>
          <div className="pane-title"><h1>Agent</h1></div>
          <button type="button" className="icon-btn" title={onNotes ? 'New note' : 'New chat'} aria-label={onNotes ? 'New note' : 'New chat'} onClick={() => {
            if (onNotes) { setNote(null); setCreatingNote(true); return; }
            setFound(null); setNote(null); setCreatingNote(false); setEditing(null); setIntent('default'); setTab('chats'); navigate('agent');
          }}><Plus size={16} /></button>
        </div>
        <div className="list-tools agent-tabs"><Segmented label="Show" value={tab} options={tabs} onChange={next => { setTab(next); setNote(null); setCreatingNote(false); setEditing(null); if (routeNoteId) navigate('agent', { replace: true }); }} /></div>
        <div className="list-tools"><SearchBox value={query} onChange={setQuery} placeholder={onNotes ? 'Search notes' : 'Search all chats'} /></div>
        <div className="list-scroll">
          {onNotes && notes.map(entry => (
            <button
              key={entry.id}
              type="button"
              className="row"
              aria-current={note?.id === entry.id ? 'true' : undefined}
              onClick={() => { setCreatingNote(false); setNote(entry); navigate(`agent/note/${encodeURIComponent(entry.id)}`); }}
              onContextMenu={event => {
                event.preventDefault();
                setNoteMenu({ note: entry, place: { x: event.clientX, y: event.clientY } });
              }}
            >
              <span className="row-text">
                <span className="row-title">{entry.title}</span>
                <span className="row-excerpt">{entry.body}</span>
                <span className="row-meta">
                  <time dateTime={entry.updatedAt}>{ago(entry.updatedAt)}</time>
                  {entry.hasAudio && <span className="note-audio-badge" title="Saved audio briefing"><Headphones size={12} aria-hidden="true" /> Audio</span>}
                </span>
              </span>
            </button>
          ))}
          {noteMenu && (
            <Menu
              label="Note actions"
              place={noteMenu.place}
              entries={[
                {
                  label: 'Copy as Markdown',
                  icon: <Copy size={14} />,
                  onSelect: () => {
                    void navigator.clipboard?.writeText(`# ${noteMenu.note.title}\n\n${noteMenu.note.body}`)
                      .then(() => announce('Note copied.'), () => fail(new Error('Could not copy note.')));
                  },
                },
                {
                  label: 'Open note',
                  icon: <FileText size={14} />,
                  onSelect: () => {
                    setCreatingNote(false);
                    setNote(noteMenu.note);
                    navigate(`agent/note/${encodeURIComponent(noteMenu.note.id)}`);
                  },
                },
                SEPARATOR,
                {
                  label: 'Delete note',
                  icon: <Trash2 size={14} />,
                  danger: true,
                  onSelect: () => {
                    const target = noteMenu.note;
                    void api(`/notes/${encodeURIComponent(target.id)}`, { method: 'DELETE' })
                      .then(() => {
                        setNotes(current => current.filter(entry => entry.id !== target.id));
                        if (note?.id === target.id) { setNote(null); navigate('agent', { replace: true }); }
                        window.dispatchEvent(new Event('fn:notes-changed'));
                        announce('Note deleted.');
                      })
                      .catch(fail);
                  },
                },
              ]}
              onClose={() => setNoteMenu(null)}
            />
          )}
          {onNotes && !notes.length && <Empty title={trimmed ? 'No matching notes' : 'No notes yet'} detail={trimmed ? undefined : 'Write a note yourself, save an answer as a note, or ask the agent to keep a digest here.'} />}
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
                    {aboutLabel(chat, sources) && <span className="row-excerpt row-about">{aboutLabel(chat, sources)}</span>}
                    <span className="row-meta">{chat.waiting > 0 && <span className="row-waiting">Waiting for you ·</span>}<time dateTime={chat.updatedAt}>{ago(chat.updatedAt)}</time>{chat.messageCount > 0 && <span>· {plural(chat.messageCount, 'message')}</span>}</span>
                  </span>
                </button>
                <button type="button" className="icon-btn row-more" title="More" aria-label={`Actions for ${chat.title}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={event => openMenu(chat, under(event.currentTarget), 'row')}><Ellipsis size={15} /></button>
              </div>
            );
          })}
          {!onNotes && !hits && !chats.length && <Empty {...EMPTY[tab]} />}
        </div>
      </section>
      {creatingNote ? <NoteEditor initial={{ title: '', body: '' }} onSave={saved => { setCreatingNote(false); setNote(saved); navigate(`agent/note/${encodeURIComponent(saved.id)}`); changed(); }} onCancel={() => setCreatingNote(false)} /> : note ? <NoteView key={note.id} note={note} status={status} onUpdated={saved => { setNote(saved); changed(); }} onDeleted={() => { setNote(null); if (routeNoteId) navigate('agent', { replace: true }); changed(); }} onChanged={changed} /> : chatId
        ? <Conversation key={chatId} chatId={chatId} foundMessage={found} status={status} reload={reload} editing={editing} actions={actions} onMenu={(chat, place) => openMenu(chat, place, 'bar')} onSend={send} onDecided={changed} />
        : (
          <section className="detail-pane" aria-label={intent === 'automation' ? 'Create an automation' : 'New chat'}>
            <div className="detail-bar" data-tauri-drag-region><h1 className="chat-title">{intent === 'automation' ? 'Create an automation' : 'New chat'}</h1></div>
            <div className="detail-scroll">{unsent?.exchanges.length
              ? <div className="detail chat-log"><Answers threadKey={NEW_CHAT} onOpen={item => openItem(item, item.seconds)} onChanged={changed} /></div>
              : (
                <Empty
                  title={intent === 'automation' ? 'Describe the automation you want' : 'Ask about your library, or ask it to change something'}
                  detail={intent === 'automation' ? 'Say what to run, which sources or folders to cover, and when. You can review and approve the card before anything is saved.' : 'Type @ for people or # for sources, folders, and notes. Changes wait for confirmation unless explicitly requested with Undo.'}
                >
                  {activeRuntime && starterNoticeSeen && visiblePrompts.length > 0 && (
                    <div className="starter-chips" role="group" aria-label="Suggested prompts">
                      {visiblePrompts.map(prompt => (
                        <button key={prompt} type="button" className="reply" disabled={agentBusy} onClick={() => sendStarter(prompt)}>{prompt}</button>
                      ))}
                    </div>
                  )}
                </Empty>
              )}</div>
            <Composer status={status} chat={null} onSend={send} />
          </section>
        )}
      {menu && <Menu label={`Actions for ${menu.chat.title}`} place={menu.place} entries={entries(menu.chat, menu.where)} onClose={() => setMenu(null)} />}
    </div>
  );
}
