const READS_LIBRARY = new Set(['items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'catalog_search', 'chat_list', 'chat_read', 'chat_search', 'notes_list', 'note_read', 'library_status']);

/** What the agent is doing, from the last tool it used. A model writing a page streams nothing for a minute, so this is all there is to go on. */
export function workingLabel(tool: string | null): string {
  if (tool === 'home_publish' || tool === 'home_patch' || tool === 'home_undo') return 'Changing the page';
  if (tool?.startsWith('home_')) return 'Working on the page';
  if (tool === 'page_read' || tool === 'item_article' || tool === 'firecrawl_read') return 'Reading a page';
  if (tool === 'web_search') return 'Searching the web';
  if (tool === 'podcast_search') return 'Searching podcasts';
  if (tool === 'youtube_search') return 'Searching YouTube';
  if (tool && READS_LIBRARY.has(tool)) return 'Reading your library';
  return 'Working';
}

export interface LiveTurn { question: string; running: boolean; started: boolean }

/**
 * A chat's stored record, without the turn that's still showing live. The server stores a question as soon as it starts
 * answering, so reloading the chat during a turn brings it back beside the copy being streamed. Once the turn ends and
 * the live copy goes, this hands back the whole record.
 */
export function settledMessages<Message extends { role: string; text: string }>(messages: readonly Message[], turns: readonly LiveTurn[]): readonly Message[] {
  let end = messages.length;
  for (const turn of [...turns].reverse()) {
    if (!turn.running && !turn.started) continue;
    let index = end - 1;
    while (index >= 0 && messages[index]!.role !== 'user') index -= 1;
    if (index < 0 || messages[index]!.text.trim() !== turn.question.trim()) break;
    // Not started yet means the server may not have stored it, so one with an answer is an earlier time they asked this.
    if (!turn.started && index !== end - 1) break;
    end = index;
  }
  return end === messages.length ? messages : messages.slice(0, end);
}

const ended = new Set<() => void>();

/** Runs after each of the agent's turns, because it can add, change, or remove sources without a card. Returns how to stop. */
export function onTurnEnded(listener: () => void): () => void {
  ended.add(listener);
  return () => { ended.delete(listener); };
}

/** Tells each listener that a turn ended. One that throws doesn't stop the rest. */
export function turnEnded(): void {
  for (const listener of [...ended]) {
    try { listener(); } catch { /* The next one still runs. */ }
  }
}
