import type { DatabaseSync } from 'node:sqlite';
import { podcastLinks } from './podcast-audio.js';

/**
 * The library's schema: every table, index, and trigger a new library is made with, in one place.
 *
 * To change it, change it here, add a step to `STEPS` that makes an existing library the same, and raise `SCHEMA_VERSION`
 * to that step's number. `test/upgrade.test.mjs` then upgrades a library at each earlier version and fails unless it ends
 * up with exactly what this file makes, so the two can't drift apart. When a version ships to a real library, save its
 * schema as `test/fixtures/schema-N.sql`, definitions only, so that test keeps upgrading from it.
 */
export const SCHEMA_VERSION = 50;

/**
 * The oldest version this app upgrades. Everything before it was made while the app was being built, before its first
 * release, by 25 steps that are gone. A library older than this opens with the version of the app that made it.
 */
export const OLDEST_UPGRADABLE = 25;

/**
 * Changes a device asked for with an `Idempotency-Key`, so a retry gets the first answer rather than doing it again.
 * `status` is null while the first is still running. `SCHEMA` holds it and step 29 adds it.
 */
const REQUEST_KEYS_SCHEMA = `
CREATE TABLE request_keys (
  caller TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, status INTEGER, body TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (caller, key)
  ) WITHOUT ROWID;
CREATE INDEX request_keys_created ON request_keys(created_at);`;

/** Where removals are kept for a client to learn of, which step 30 makes again to take chats and notes. */
const CHANGES_GONE_TABLE = "CREATE TABLE changes_gone (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('item', 'source', 'chat', 'note')), id TEXT NOT NULL, at TEXT NOT NULL);";
const ITEMS_GONE = `CREATE TRIGGER items_seq_gone AFTER DELETE ON items BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'item', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;
`;
const SOURCES_GONE = `CREATE TRIGGER sources_seq_gone AFTER DELETE ON sources BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'source', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;
`;

/** The columns of `agent_chats` whose changes a syncing client needs to learn of. Step 45 adds where a chat came from. */
const CHATS_SEQ_COLUMNS = ['title', 'named', 'runtime', 'model', 'archived', 'updated_at'];
const CHATS_ORIGIN_COLUMNS = ['origin', 'context', 'context_day'];
const CHATS_SEQ_CHANGED = (columns: string[]) => `CREATE TRIGGER agent_chats_seq_changed AFTER UPDATE OF ${columns.join(', ')} ON agent_chats
  WHEN ${columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')} BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;`;

/** Chats and notes in the change sequence, which `SCHEMA` holds and step 30 adds. A chat's messages are read with the chat. */
const chatsChangesSchema = (version: 30 | 45) => `
CREATE INDEX agent_chats_seq ON agent_chats(seq);
CREATE INDEX notes_seq ON notes(seq);
CREATE TRIGGER agent_chats_seq_added AFTER INSERT ON agent_chats BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
${CHATS_SEQ_CHANGED(version === 45 ? [...CHATS_SEQ_COLUMNS, ...CHATS_ORIGIN_COLUMNS] : CHATS_SEQ_COLUMNS)}
CREATE TRIGGER agent_chats_seq_gone AFTER DELETE ON agent_chats BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'chat', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;
CREATE TRIGGER notes_seq_added AFTER INSERT ON notes BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE notes SET seq = (SELECT seq FROM library_changes) WHERE pk = NEW.pk;
  END;
CREATE TRIGGER notes_seq_changed AFTER UPDATE OF title, body, updated_at ON notes
  WHEN OLD.title IS NOT NEW.title OR OLD.body IS NOT NEW.body OR OLD.updated_at IS NOT NEW.updated_at BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE notes SET seq = (SELECT seq FROM library_changes) WHERE pk = NEW.pk;
  END;
CREATE TRIGGER notes_seq_gone AFTER DELETE ON notes BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'note', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;`;

/** The columns of `items` whose changes a syncing client needs to learn of. Step 44 adds `comments_url`. */
const ITEMS_SEQ_COLUMNS = ['url', 'title', 'summary', 'author', 'published_at', 'kind', 'is_read', 'is_saved', 'image_url', 'post', 'podcast'];
const ITEMS_SEQ_CHANGED = (columns: string[]) => `CREATE TRIGGER items_seq_changed AFTER UPDATE OF ${columns.join(', ')} ON items
  WHEN ${columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')} BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE items SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;`;

/** The columns of `sources` whose changes a syncing client needs to learn of. Step 43 adds `folder`. */
const SOURCES_SEQ_COLUMNS = ['name', 'config', 'enabled', 'weight', 'image_url', 'avatar_url', 'favorite', 'removed_at', 'schedule', 'retention'];
const SOURCES_SEQ_CHANGED = (columns: string[]) => `CREATE TRIGGER sources_seq_changed AFTER UPDATE OF ${columns.join(', ')} ON sources
  WHEN ${columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')} BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;`;

/** The change sequence's tables, indexes, and triggers, which `SCHEMA` holds and step 28 adds. */
const changesSchema = (version: 28 | 44) => `
CREATE TABLE library_changes (id INTEGER PRIMARY KEY CHECK(id = 1), seq INTEGER NOT NULL, horizon INTEGER NOT NULL);
${CHANGES_GONE_TABLE}
CREATE INDEX items_seq ON items(seq);
CREATE INDEX sources_seq ON sources(seq);
CREATE INDEX podcast_episodes_seq ON podcast_episodes(seq);
CREATE TRIGGER items_seq_added AFTER INSERT ON items BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE items SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
${ITEMS_SEQ_CHANGED(version === 44 ? [...ITEMS_SEQ_COLUMNS, 'comments_url'] : ITEMS_SEQ_COLUMNS)}
${ITEMS_GONE}CREATE TRIGGER sources_seq_added AFTER INSERT ON sources BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
${SOURCES_SEQ_CHANGED(version === 44 ? [...SOURCES_SEQ_COLUMNS, 'folder'] : SOURCES_SEQ_COLUMNS)}
${SOURCES_GONE}CREATE TRIGGER podcast_episodes_seq_added AFTER INSERT ON podcast_episodes BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;
CREATE TRIGGER podcast_episodes_seq_changed AFTER UPDATE OF position, duration, completed, pinned, file, blocked ON podcast_episodes
  WHEN OLD.position IS NOT NEW.position OR OLD.duration IS NOT NEW.duration OR OLD.completed IS NOT NEW.completed
  OR OLD.pinned IS NOT NEW.pinned OR OLD.file IS NOT NEW.file OR OLD.blocked IS NOT NEW.blocked BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;
`;

// Queue membership travels with the episode's existing change record, including moves and removals.
const UP_NEXT_SCHEMA = `
CREATE INDEX podcast_up_next ON podcast_episodes(queue_position) WHERE queue_position IS NOT NULL;
CREATE TRIGGER podcast_queue_changed AFTER UPDATE OF queue_position ON podcast_episodes
  WHEN OLD.queue_position IS NOT NEW.queue_position BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;`;

// A phone can reread the episode when its transcript arrives, changes, or goes away. An episode without any
// previous playback state gets its first sequence from the normal podcast_episodes insert trigger.
const TRANSCRIPT_CHANGES = ['INSERT', 'UPDATE OF body, audio_file', 'DELETE'].map(event => {
  const action = event.split(' ')[0]!;
  const id = action === 'DELETE' ? 'OLD.item_id' : 'NEW.item_id';
  return `CREATE TRIGGER podcast_transcript_seq_${action.toLowerCase()} AFTER ${event} ON podcast_transcripts
    WHEN EXISTS (SELECT 1 FROM items WHERE id = ${id}) BEGIN
    UPDATE library_changes SET seq = seq + 1 WHERE EXISTS (SELECT 1 FROM podcast_episodes WHERE item_id = ${id});
    UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = ${id};
    INSERT INTO podcast_episodes(item_id) SELECT ${id} WHERE NOT EXISTS (SELECT 1 FROM podcast_episodes WHERE item_id = ${id});
    END;`;
}).join('\n');

const DISCOVERY_SCHEMA = `
CREATE TRIGGER podcast_discovery_changed AFTER UPDATE OF podcast_discovery, podcast_notify ON sources
WHEN OLD.podcast_discovery IS NOT NEW.podcast_discovery OR OLD.podcast_notify IS NOT NEW.podcast_notify BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
END;
CREATE TABLE podcast_feed_aliases (url TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE);
CREATE INDEX podcast_alias_source ON podcast_feed_aliases(source_id);
CREATE TRIGGER podcast_alias_removed AFTER UPDATE OF removed_at ON sources WHEN NEW.removed_at IS NOT NULL BEGIN
  DELETE FROM podcast_feed_aliases WHERE source_id = NEW.id;
END;
CREATE TABLE podcast_release_alerts (
  refresh_id TEXT NOT NULL, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, episodes INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (refresh_id, source_id)
);
CREATE INDEX podcast_alerts_due ON podcast_release_alerts(ready, created_at);
CREATE TRIGGER podcast_alerts_off AFTER UPDATE OF enabled, podcast_notify, removed_at ON sources
WHEN NEW.enabled = 0 OR NEW.podcast_notify = 0 OR NEW.removed_at IS NOT NULL BEGIN
  DELETE FROM podcast_release_alerts WHERE source_id = NEW.id;
END;
`;

// Writing a show's playback overrides also signals a change to its inherited defaults. Each affected show gets its own position.
const PLAYBACK_SCHEMA = `
CREATE TRIGGER podcast_playback_changed AFTER UPDATE OF podcast_playback ON sources BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
END;
CREATE TABLE podcast_silences (
  item_id TEXT PRIMARY KEY REFERENCES podcast_episodes(item_id) ON DELETE CASCADE, file TEXT NOT NULL,
  token TEXT, lease_until INTEGER, spans TEXT, failed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX podcast_silences_token ON podcast_silences(token) WHERE token IS NOT NULL;
CREATE INDEX podcast_silences_pending ON podcast_silences(lease_until) WHERE spans IS NULL AND failed = 0;
CREATE TRIGGER podcast_silences_file AFTER UPDATE OF file ON podcast_episodes WHEN OLD.file IS NOT NEW.file BEGIN
  DELETE FROM podcast_silences WHERE item_id = NEW.item_id;
END;
CREATE TRIGGER podcast_silences_changed AFTER UPDATE OF spans, failed ON podcast_silences
  WHEN OLD.spans IS NOT NEW.spans OR OLD.failed IS NOT NEW.failed BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
END;`;

const MARKER_SCHEMA = `
CREATE TRIGGER podcast_markers_file AFTER UPDATE OF file ON podcast_episodes
WHEN OLD.file IS NOT NEW.file AND NEW.reviewed_markers IS NOT NULL BEGIN
  UPDATE podcast_episodes SET reviewed_markers = NULL WHERE item_id = NEW.item_id;
END;
CREATE TRIGGER podcast_markers_changed AFTER UPDATE OF reviewed_markers ON podcast_episodes
WHEN OLD.reviewed_markers IS NOT NEW.reviewed_markers BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
END;`;
const CHAPTER_SCHEMA = `
CREATE INDEX podcast_chapters_pending ON podcast_episodes(chapter_lease_until)
  WHERE file IS NOT NULL AND embedded_chapters IS NULL;
CREATE UNIQUE INDEX podcast_chapter_lease ON podcast_episodes(chapter_token) WHERE chapter_token IS NOT NULL;
CREATE TRIGGER podcast_chapter_file AFTER UPDATE OF file ON podcast_episodes WHEN OLD.file IS NOT NEW.file BEGIN
  UPDATE podcast_episodes SET embedded_chapters = NULL, chapter_token = NULL, chapter_lease_until = NULL WHERE item_id = NEW.item_id;
END;
CREATE TRIGGER podcast_embedded_changed AFTER UPDATE OF embedded_chapters ON podcast_episodes WHEN OLD.embedded_chapters IS NOT NEW.embedded_chapters BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
END;
${['INSERT', 'UPDATE OF body, publisher_url', 'DELETE'].map(event => {
  const op = event.split(' ')[0]!, id = op === 'DELETE' ? 'OLD.item_id' : 'NEW.item_id';
  return `CREATE TRIGGER podcast_publisher_chapters_${op.toLowerCase()} AFTER ${event} ON podcast_chapters
    WHEN EXISTS (SELECT 1 FROM podcast_episodes WHERE item_id = ${id}) BEGIN
    UPDATE library_changes SET seq = seq + 1;
    UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = ${id};
    END;`;
}).join('\n')}`;

/**
 * An item's whole text, when a feed gave more than the summary holds, kept beside the item and never in its summary, so
 * lists, Today, and Home don't carry it. It goes when its item goes. The search index holds it in place of the summary,
 * and a change to it moves its item in the change sequence, so a phone reads the item again. `SCHEMA` holds this and
 * step 39 adds it. `item_search_changed` is here because it has to index the whole text too when a title changes.
 *
 * `whole` came with step 41. It's 1 only when whatever kept the text is sure it's the whole article, because a feed
 * often carries an excerpt. The default says nothing is sure, so a client offers the article itself until it is.
 */
const ITEM_TEXT_REINDEX = (id: string, body: string) => `DELETE FROM item_search WHERE rowid = (SELECT doc FROM item_search_docs WHERE item_id = ${id});
  INSERT INTO item_search(rowid, title, body) SELECT d.doc, i.title, ${body} FROM item_search_docs d JOIN items i ON i.id = d.item_id WHERE d.item_id = ${id};
  UPDATE library_changes SET seq = seq + 1;
  UPDATE items SET seq = (SELECT seq FROM library_changes) WHERE id = ${id};`;
const ITEM_TEXT_CHANGED = (columns: string[]) => `CREATE TRIGGER item_text_changed AFTER UPDATE OF ${columns.join(', ')} ON item_texts
  WHEN ${columns.map(column => `OLD.${column} IS NOT NEW.${column}`).join(' OR ')} BEGIN
  ${ITEM_TEXT_REINDEX('NEW.item_id', 'NEW.text')}
  END;`;
const ITEM_TEXT_WHOLE = 'whole INTEGER NOT NULL DEFAULT 0';
const ITEM_TEXT_COLUMNS = ['text', 'truncated', 'origin'];
/** The table and its triggers as a version made them: 39 as step 39 has to keep making them, and 41 as they are now. */
const itemTextSchema = (version: 39 | 41) => `
CREATE TABLE item_texts (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, text TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL CHECK(origin IN ('feed', 'site', 'saved', 'private_feed', 'mail')), kept_at TEXT NOT NULL${version === 41 ? `, ${ITEM_TEXT_WHOLE}` : ''}
  );
CREATE TRIGGER item_search_changed AFTER UPDATE OF title, summary, post_words ON items
  WHEN OLD.title IS NOT NEW.title OR OLD.summary IS NOT NEW.summary OR OLD.post_words IS NOT NEW.post_words BEGIN
  DELETE FROM item_search WHERE rowid = (SELECT doc FROM item_search_docs WHERE item_id = NEW.id);
  INSERT INTO item_search(rowid, title, body) SELECT doc, NEW.title, COALESCE((SELECT text FROM item_texts WHERE item_id = NEW.id), NEW.post_words, NEW.summary, '') FROM item_search_docs WHERE item_id = NEW.id;
  END;
CREATE TRIGGER item_text_added AFTER INSERT ON item_texts BEGIN
  ${ITEM_TEXT_REINDEX('NEW.item_id', 'NEW.text')}
  END;
${ITEM_TEXT_CHANGED(version === 41 ? [...ITEM_TEXT_COLUMNS, 'whole'] : ITEM_TEXT_COLUMNS)}
CREATE TRIGGER item_text_removed AFTER DELETE ON item_texts WHEN EXISTS (SELECT 1 FROM items WHERE id = OLD.item_id) BEGIN
  ${ITEM_TEXT_REINDEX('OLD.item_id', "COALESCE(i.post_words, i.summary, '')")}
  END;`;

const COLLECTION_SCHEMA = `
CREATE TABLE collection_events (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, source_id TEXT NOT NULL, section TEXT NOT NULL, started_by TEXT NOT NULL, scope TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT, reason TEXT NOT NULL, found INTEGER NOT NULL DEFAULT 0, inserted INTEGER NOT NULL DEFAULT 0,
  existing INTEGER NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0,
  outside_retention INTEGER NOT NULL DEFAULT 0, excluded INTEGER NOT NULL DEFAULT 0, UNIQUE(run_id, source_id)
);
CREATE INDEX collection_events_time ON collection_events(started_at DESC,id);
CREATE INDEX collection_events_source ON collection_events(source_id,started_at DESC,id);
CREATE INDEX collection_events_run ON collection_events(run_id,started_at DESC,id);`;

/**
 * Sites a person reads with their own sign-in. Each of a site's sections is a source whose connector is `site`, found
 * by its address's host, so a site has no rows of its own in `sources`. `state` is what the last collection learned
 * about the sign-in, and `share_text` is the site's own switch for the agent, which only a person turns on. The
 * sign-in itself is never here: it lives in the app's Chrome profile, outside the library. `SCHEMA` holds this and
 * step 42 adds it.
 */
const SITES_SCHEMA = `
CREATE TABLE sites (
  id TEXT PRIMARY KEY, host TEXT NOT NULL UNIQUE, name TEXT NOT NULL, sign_in_url TEXT NOT NULL,
  recipe TEXT NOT NULL DEFAULT 'general', state TEXT NOT NULL DEFAULT 'unchecked', share_text INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT, added_at TEXT NOT NULL
  );`;

/**
 * Sorts the chats a library had before step 45. A run of an automation is one. A chat whose first message a program
 * sent, or that holds only a program's card, is a program's. Any other goes by what its first message was asked about.
 */
/**
 * A chat's count of waiting cards changes when a card is made, claimed, decided, or runs out, with no change to the chat
 * itself, so each of those moves the chat in the change sequence. Step 45 adds these.
 */
const PROPOSALS_SEQ = `CREATE TRIGGER agent_proposals_seq_added AFTER INSERT ON agent_proposals WHEN NEW.status = 'open' BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.chat_id;
  END;
CREATE TRIGGER agent_proposals_seq_changed AFTER UPDATE OF status ON agent_proposals
  WHEN OLD.status IS NOT NEW.status AND (OLD.status = 'open' OR NEW.status = 'open') BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.chat_id;
  END;`;

const CHATS_ORIGIN_BACKFILL = `
UPDATE agent_chats SET origin = 'automation' WHERE automation_id IS NOT NULL;
UPDATE agent_chats SET origin = 'program' WHERE automation_id IS NULL AND imported = 0 AND (
  (SELECT m.read_untrusted = 1 FROM agent_messages m WHERE m.chat_id = agent_chats.id ORDER BY m.seq LIMIT 1) IS 1
  OR (NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user')
    AND EXISTS (SELECT 1 FROM agent_proposals p WHERE p.chat_id = agent_chats.id)));
UPDATE agent_chats SET origin = 'home' WHERE origin = 'chat'
  AND (SELECT json_extract(m.scope, '$.kind') FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) IS 'home';
UPDATE agent_chats SET origin = 'item',
  context = (SELECT json_extract(m.scope, '$.itemId') FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user' ORDER BY m.seq LIMIT 1)
  WHERE origin = 'chat'
  AND (SELECT json_extract(m.scope, '$.kind') FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) IS 'item';
UPDATE agent_chats SET origin = 'section',
  context = (SELECT json_extract(m.scope, '$.section') FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user' ORDER BY m.seq LIMIT 1),
  context_day = date(created_at, 'localtime')
  WHERE origin = 'chat'
  AND (SELECT json_extract(m.scope, '$.kind') FROM agent_messages m WHERE m.chat_id = agent_chats.id AND m.role = 'user' ORDER BY m.seq LIMIT 1) IS 'section';`;

export const SCHEMA = `
CREATE TABLE sources (
  id TEXT PRIMARY KEY, connector_id TEXT NOT NULL, name TEXT NOT NULL,
  config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  weight REAL NOT NULL DEFAULT 1 CHECK(weight >= 0 AND weight <= 10),
  created_at TEXT NOT NULL, last_synced_at TEXT, last_error TEXT, cursor TEXT,
  sync_token TEXT, sync_lease_until TEXT, image_url TEXT, schedule TEXT, last_attempt_at TEXT, retention TEXT, removed_at TEXT, avatar_url TEXT, favorite INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0, podcast_playback TEXT, podcast_discovery TEXT, podcast_notify INTEGER NOT NULL DEFAULT 0, folder TEXT,
  UNIQUE(connector_id, config)
  );
CREATE TABLE items (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
  summary TEXT, author TEXT, published_at TEXT, fetched_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('article', 'video', 'post')),
  is_read INTEGER NOT NULL DEFAULT 0, is_saved INTEGER NOT NULL DEFAULT 0, image_url TEXT, post TEXT, post_words TEXT, podcast TEXT, provider_ref TEXT,
  seq INTEGER NOT NULL DEFAULT 0, read_at TEXT, saved_at TEXT, comments_url TEXT,
  UNIQUE(source_id, external_id)
  );
CREATE INDEX items_source_date ON items(source_id, published_at DESC);
CREATE INDEX items_date ON items(published_at DESC);
CREATE TABLE daily_editions (
  date TEXT PRIMARY KEY,
  selection TEXT NOT NULL
  );
CREATE TABLE account_reconciliation (
  provider TEXT NOT NULL, account_id TEXT NOT NULL,
  last_checked_at TEXT, last_attempt_at TEXT, next_check_at TEXT, last_error TEXT,
  PRIMARY KEY(provider, account_id)
  );
CREATE TABLE account_reconcile_leases (
  provider TEXT PRIMARY KEY, account_id TEXT NOT NULL, token TEXT NOT NULL, lease_until TEXT NOT NULL
  );
CREATE TABLE account_sources (
  source_id TEXT PRIMARY KEY REFERENCES sources(id), provider TEXT NOT NULL, account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL, present INTEGER NOT NULL DEFAULT 1,
  restore_enabled INTEGER, UNIQUE(provider, account_id, remote_id)
  );
CREATE TABLE x_feed_state(account_id TEXT PRIMARY KEY, settings TEXT NOT NULL, cursor TEXT, last_checked_at TEXT, last_attempt_at TEXT, last_error TEXT, lease_token TEXT, lease_until TEXT);
CREATE TABLE x_post_budget(account_id TEXT NOT NULL, day TEXT NOT NULL, used_micros INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account_id,day));
CREATE TABLE public_connections(provider TEXT PRIMARY KEY,account_id TEXT NOT NULL,username TEXT NOT NULL,name TEXT NOT NULL,connected_at TEXT NOT NULL);
CREATE TABLE agent_chats (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, named INTEGER NOT NULL DEFAULT 0, runtime TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, turn_token TEXT, turn_until TEXT
  , imported INTEGER NOT NULL DEFAULT 0, model TEXT, automation_id TEXT, seq INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'chat', context TEXT, context_day TEXT);
CREATE TABLE agent_messages (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('user', 'assistant')), text TEXT NOT NULL,
  scope TEXT, citations TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]', runtime TEXT,
  complete INTEGER NOT NULL DEFAULT 1, error TEXT, created_at TEXT NOT NULL, read_untrusted INTEGER NOT NULL DEFAULT 0, model TEXT, chosen INTEGER NOT NULL DEFAULT 0, feeds TEXT NOT NULL DEFAULT '[]',
  shows TEXT NOT NULL DEFAULT '[]',
  links TEXT NOT NULL DEFAULT '[]',
  timing TEXT,
  help TEXT NOT NULL DEFAULT '[]',
  UNIQUE(chat_id, seq)
  );
CREATE TABLE agent_proposals (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL, digest TEXT NOT NULL,
  level TEXT NOT NULL, title TEXT NOT NULL, changes TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open', 'working', 'applied', 'declined', 'failed', 'expired')),
  outcome TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT
  , after_reading INTEGER NOT NULL DEFAULT 0, stop_asking TEXT);
CREATE INDEX agent_chats_updated ON agent_chats(updated_at DESC);
CREATE INDEX agent_proposals_chat ON agent_proposals(chat_id, created_at);
CREATE TABLE agent_search_docs (
  doc INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('title', 'message', 'proposal')), ref_id TEXT NOT NULL,
  chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  role TEXT, created_at TEXT NOT NULL,
  UNIQUE(kind, ref_id)
  );
CREATE INDEX agent_search_docs_chat ON agent_search_docs(chat_id, created_at);
CREATE VIRTUAL TABLE agent_search USING fts5(text, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE TRIGGER agent_search_docs_gone AFTER DELETE ON agent_search_docs BEGIN
  DELETE FROM agent_search WHERE rowid = OLD.doc;
  END;
CREATE TRIGGER agent_chats_named AFTER INSERT ON agent_chats WHEN NEW.named = 1 BEGIN
  INSERT INTO agent_search_docs(kind, ref_id, chat_id, created_at) VALUES ('title', NEW.id, NEW.id, NEW.created_at);
  INSERT INTO agent_search(rowid, text) SELECT doc, NEW.title FROM agent_search_docs WHERE kind = 'title' AND ref_id = NEW.id;
  END;
CREATE TRIGGER agent_chats_renamed AFTER UPDATE OF title, named ON agent_chats WHEN NEW.named = 1 BEGIN
  INSERT OR IGNORE INTO agent_search_docs(kind, ref_id, chat_id, created_at) VALUES ('title', NEW.id, NEW.id, NEW.created_at);
  DELETE FROM agent_search WHERE rowid = (SELECT doc FROM agent_search_docs WHERE kind = 'title' AND ref_id = NEW.id);
  INSERT INTO agent_search(rowid, text) SELECT doc, NEW.title FROM agent_search_docs WHERE kind = 'title' AND ref_id = NEW.id;
  END;
CREATE TRIGGER agent_messages_added AFTER INSERT ON agent_messages BEGIN
  INSERT INTO agent_search_docs(kind, ref_id, chat_id, role, created_at) VALUES ('message', NEW.id, NEW.chat_id, NEW.role, NEW.created_at);
  INSERT INTO agent_search(rowid, text) SELECT doc, NEW.text || char(10) || COALESCE((SELECT group_concat(json_extract(value, '$.title'), char(10)) FROM json_each(NEW.citations)), '')
  FROM agent_search_docs WHERE kind = 'message' AND ref_id = NEW.id;
  END;
CREATE TRIGGER agent_messages_changed AFTER UPDATE OF text, citations ON agent_messages BEGIN
  DELETE FROM agent_search WHERE rowid = (SELECT doc FROM agent_search_docs WHERE kind = 'message' AND ref_id = NEW.id);
  INSERT INTO agent_search(rowid, text) SELECT doc, NEW.text || char(10) || COALESCE((SELECT group_concat(json_extract(value, '$.title'), char(10)) FROM json_each(NEW.citations)), '')
  FROM agent_search_docs WHERE kind = 'message' AND ref_id = NEW.id;
  END;
CREATE TRIGGER agent_proposals_added AFTER INSERT ON agent_proposals BEGIN
  INSERT INTO agent_search_docs(kind, ref_id, chat_id, created_at) VALUES ('proposal', NEW.id, NEW.chat_id, NEW.created_at);
  INSERT INTO agent_search(rowid, text) SELECT doc, NEW.title || char(10) || COALESCE((SELECT group_concat(value, char(10)) FROM json_each(NEW.changes)), '')
  FROM agent_search_docs WHERE kind = 'proposal' AND ref_id = NEW.id;
  END;
CREATE TABLE library_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE notes (
  pk INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, title TEXT NOT NULL, body TEXT NOT NULL,
  created_by TEXT NOT NULL CHECK(created_by IN ('person', 'agent')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0
  );
CREATE INDEX notes_updated ON notes(updated_at DESC);
CREATE VIRTUAL TABLE notes_search USING fts5(title, body, content = 'notes', content_rowid = 'pk', tokenize = 'porter unicode61 remove_diacritics 2');
CREATE TRIGGER notes_added AFTER INSERT ON notes BEGIN
  INSERT INTO notes_search(rowid, title, body) VALUES (NEW.pk, NEW.title, NEW.body);
  END;
CREATE TRIGGER notes_removed AFTER DELETE ON notes BEGIN
  INSERT INTO notes_search(notes_search, rowid, title, body) VALUES ('delete', OLD.pk, OLD.title, OLD.body);
  END;
CREATE TRIGGER notes_changed AFTER UPDATE OF title, body ON notes BEGIN
  INSERT INTO notes_search(notes_search, rowid, title, body) VALUES ('delete', OLD.pk, OLD.title, OLD.body);
  INSERT INTO notes_search(rowid, title, body) VALUES (NEW.pk, NEW.title, NEW.body);
  END;
CREATE TABLE removed_items (
  source_id TEXT NOT NULL REFERENCES sources(id), external_id TEXT NOT NULL, removed_at TEXT NOT NULL,
  PRIMARY KEY(source_id, external_id)
  ) WITHOUT ROWID;
CREATE INDEX items_external ON items(external_id);
CREATE INDEX removed_items_external ON removed_items(external_id);
CREATE TABLE home_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, page_id TEXT NOT NULL, source TEXT NOT NULL, author TEXT NOT NULL, label TEXT NOT NULL,
  based_on INTEGER, after_reading INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
CREATE INDEX home_versions_page ON home_versions(page_id, id);
CREATE TABLE home_pages (
  page_id TEXT PRIMARY KEY, current_version INTEGER, draw_version INTEGER, draw_started_at TEXT, refused_version INTEGER, refused_reason TEXT
  ) WITHOUT ROWID;
CREATE TABLE home_fills (page_id TEXT NOT NULL, date TEXT NOT NULL, assignments TEXT NOT NULL, PRIMARY KEY(page_id, date)) WITHOUT ROWID;
CREATE TABLE podcast_episodes (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  position REAL NOT NULL DEFAULT 0, duration REAL NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0, file TEXT, bytes INTEGER NOT NULL DEFAULT 0, mime TEXT, downloaded_at TEXT,
  blocked INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0, progress_at TEXT, queue_position INTEGER, queue_added_at TEXT,
  embedded_chapters TEXT, chapter_token TEXT, chapter_lease_until INTEGER, reviewed_markers TEXT
  );
CREATE TABLE podcast_transcripts (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, body TEXT NOT NULL, words TEXT NOT NULL, audio_file TEXT
  );
CREATE TABLE podcast_chapters (item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, body TEXT NOT NULL, publisher_url TEXT);
CREATE VIRTUAL TABLE podcast_search USING fts5(item_id UNINDEXED, words, tokenize = 'unicode61');
CREATE TRIGGER podcast_transcript_insert AFTER INSERT ON podcast_transcripts BEGIN
  INSERT INTO podcast_search(item_id, words) VALUES(new.item_id, new.words); END;
CREATE TRIGGER podcast_transcript_update AFTER UPDATE ON podcast_transcripts BEGIN
  DELETE FROM podcast_search WHERE item_id = old.item_id;
  INSERT INTO podcast_search(item_id, words) VALUES(new.item_id, new.words); END;
CREATE TRIGGER podcast_transcript_delete AFTER DELETE ON podcast_transcripts BEGIN
  DELETE FROM podcast_search WHERE item_id = old.item_id; END;
CREATE TABLE podcast_jobs (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, kind TEXT NOT NULL, state TEXT NOT NULL,
  error TEXT, token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, automatic INTEGER NOT NULL DEFAULT 0, local_file TEXT,
  PRIMARY KEY(item_id, kind)
  );
CREATE TABLE podcast_garbage (file TEXT PRIMARY KEY);
CREATE TRIGGER podcast_episode_delete AFTER DELETE ON podcast_episodes WHEN old.file IS NOT NULL BEGIN
  INSERT OR IGNORE INTO podcast_garbage(file) VALUES(old.file); END;
CREATE TRIGGER podcast_episode_file AFTER UPDATE OF file ON podcast_episodes WHEN old.file IS NOT NULL AND old.file IS NOT new.file BEGIN
  INSERT OR IGNORE INTO podcast_garbage(file) VALUES(old.file); END;
CREATE TABLE item_search_docs (doc INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL UNIQUE);
CREATE VIRTUAL TABLE item_search USING fts5(title, body, content = '', contentless_delete = 1, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE TRIGGER item_search_added AFTER INSERT ON items BEGIN
  INSERT INTO item_search_docs(item_id) VALUES (NEW.id);
  INSERT INTO item_search(rowid, title, body) SELECT doc, NEW.title, COALESCE(NEW.post_words, NEW.summary, '') FROM item_search_docs WHERE item_id = NEW.id;
  END;
CREATE TRIGGER item_search_removed AFTER DELETE ON items BEGIN
  DELETE FROM item_search WHERE rowid = (SELECT doc FROM item_search_docs WHERE item_id = OLD.id);
  DELETE FROM item_search_docs WHERE item_id = OLD.id;
  END;
CREATE TABLE passed_items (source_id TEXT NOT NULL, external_id TEXT NOT NULL, passed_at TEXT NOT NULL, PRIMARY KEY (source_id, external_id)) WITHOUT ROWID;
CREATE TABLE automations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, instruction TEXT NOT NULL, target TEXT NOT NULL CHECK(target IN ('chat', 'home', 'note')),
  hours TEXT NOT NULL, days TEXT NOT NULL, enabled INTEGER NOT NULL, runtime TEXT, armed_at TEXT NOT NULL,
  last_run_at TEXT, last_success_at TEXT, last_chat_id TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, podcast_shows TEXT,
  model TEXT, scope TEXT, destination_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL, last_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL
  );
CREATE TABLE note_citations (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  PRIMARY KEY (note_id, item_id)
  ) WITHOUT ROWID;
CREATE INDEX note_citations_item ON note_citations(item_id, note_id);
CREATE TABLE chat_citations (
  chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, item_id)
  ) WITHOUT ROWID;
CREATE INDEX chat_citations_item ON chat_citations(item_id, chat_id);
CREATE TRIGGER items_citations_gone AFTER DELETE ON items BEGIN
  DELETE FROM note_citations WHERE item_id = OLD.id;
  DELETE FROM chat_citations WHERE item_id = OLD.id;
  END;
CREATE TABLE item_links (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  canonical_url TEXT NOT NULL,
  host TEXT NOT NULL,
  PRIMARY KEY (item_id, canonical_url)
  ) WITHOUT ROWID;
CREATE INDEX item_links_url ON item_links(canonical_url, item_id);
CREATE INDEX item_links_host ON item_links(host, item_id);
CREATE INDEX agent_chats_automation ON agent_chats(automation_id, created_at DESC);
CREATE INDEX agent_chats_origin ON agent_chats(origin, context, updated_at DESC);
CREATE TABLE refresh_runs (
  id TEXT PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT NOT NULL, started_by TEXT NOT NULL, scope TEXT NOT NULL,
  ok INTEGER NOT NULL, failed INTEGER NOT NULL, inserted INTEGER NOT NULL, waited TEXT NOT NULL
  );
CREATE INDEX refresh_runs_started ON refresh_runs(started_at DESC);
CREATE TABLE refresh_failures (
  run_id TEXT NOT NULL REFERENCES refresh_runs(id) ON DELETE CASCADE, position INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('source', 'follows')), source_id TEXT, name TEXT NOT NULL, section TEXT NOT NULL, error TEXT NOT NULL,
  PRIMARY KEY (run_id, position)
  ) WITHOUT ROWID;
CREATE TABLE home_designs (page_id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE inbox_events (
  account TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('mention', 'reply')), actor TEXT NOT NULL,
  external_id TEXT NOT NULL, ref TEXT NOT NULL, url TEXT NOT NULL, post TEXT NOT NULL, event_at TEXT NOT NULL, collected_at TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0, is_done INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account, id)
  ) WITHOUT ROWID;
CREATE INDEX inbox_events_order ON inbox_events(account, event_at DESC, id DESC);
CREATE TABLE inbox_state (account TEXT PRIMARY KEY, newest_id TEXT, last_checked_at TEXT, last_attempt_at TEXT, last_error TEXT, more_waiting INTEGER NOT NULL DEFAULT 0);
${changesSchema(44)}
${REQUEST_KEYS_SCHEMA}
${chatsChangesSchema(45)}
${PROPOSALS_SEQ}
${UP_NEXT_SCHEMA}
${TRANSCRIPT_CHANGES}
${PLAYBACK_SCHEMA}
${DISCOVERY_SCHEMA}
${CHAPTER_SCHEMA}
${MARKER_SCHEMA}
${itemTextSchema(41)}
${COLLECTION_SCHEMA}
${SITES_SCHEMA}`;

/**
 * What each version after the oldest changed, keyed by the version it makes. The store runs the ones a library is
 * missing, in order, each in a transaction of its own with its version number, after copying the library first. A step
 * has to leave a library exactly as `SCHEMA` would have made it.
 */
export const STEPS: Readonly<Record<number, (db: DatabaseSync) => void>> = {
  // Lists read one source newest first, which sorted every time without an index that holds both. The index on the
  // source alone is the first half of this one, so it goes.
  26: db => db.exec('DROP INDEX IF EXISTS items_source; CREATE INDEX IF NOT EXISTS items_source_date ON items(source_id, published_at DESC);'),
  // Podcasts and channels an answer named, kept with it so their add buttons are there when the chat is read again.
  27: db => db.exec("ALTER TABLE agent_messages ADD COLUMN shows TEXT NOT NULL DEFAULT '[]'"),
  // What a phone needs to stay in step: a number every change moves forward, kept by triggers, what was removed, and
  // when read, saved, and a podcast's position last changed, so an older change can't undo a newer one. Everything
  // already there is numbered in the order it was made, so a client can also start from the beginning.
  28: db => {
    db.exec(`ALTER TABLE sources ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE items ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE items ADD COLUMN read_at TEXT;
      ALTER TABLE items ADD COLUMN saved_at TEXT;
      ALTER TABLE podcast_episodes ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE podcast_episodes ADD COLUMN progress_at TEXT;
      UPDATE sources SET seq = n.n FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM sources) AS n WHERE sources.id = n.id;
      UPDATE items SET seq = n.n + (SELECT COUNT(*) FROM sources) FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM items) AS n WHERE items.id = n.id;
      UPDATE podcast_episodes SET seq = n.n + (SELECT COUNT(*) FROM sources) + (SELECT COUNT(*) FROM items) FROM (SELECT item_id, ROW_NUMBER() OVER (ORDER BY rowid) AS n FROM podcast_episodes) AS n WHERE podcast_episodes.item_id = n.item_id;`);
    db.exec(`${changesSchema(28)}
      INSERT INTO library_changes(id, seq, horizon) VALUES (1, (SELECT COUNT(*) FROM sources) + (SELECT COUNT(*) FROM items) + (SELECT COUNT(*) FROM podcast_episodes), 0);`);
  },
  // A phone that lost an answer sends the same change again. This keeps the first answer for a day, so a chat message
  // isn't answered twice on the person's plan.
  29: db => db.exec(REQUEST_KEYS_SCHEMA),
  // Chats and notes join the change sequence, so a phone keeps up with them as it does with items. Removals can now be
  // a chat or a note, which the table's check didn't allow, so it's made again with what it held. Chats and notes already
  // there are numbered after everything else, so a client carrying on from before sees them all once.
  30: db => {
    db.exec(`DROP TRIGGER items_seq_gone; DROP TRIGGER sources_seq_gone;
      ALTER TABLE changes_gone RENAME TO changes_gone_before;
      ${CHANGES_GONE_TABLE}
      INSERT INTO changes_gone(seq, kind, id, at) SELECT seq, kind, id, at FROM changes_gone_before;
      DROP TABLE changes_gone_before;
      ${ITEMS_GONE}${SOURCES_GONE}
      ALTER TABLE agent_chats ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE notes ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
      UPDATE agent_chats SET seq = n.n + (SELECT seq FROM library_changes) FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS n FROM agent_chats) AS n WHERE agent_chats.id = n.id;
      UPDATE notes SET seq = n.n + (SELECT seq FROM library_changes) + (SELECT COUNT(*) FROM agent_chats) FROM (SELECT pk, ROW_NUMBER() OVER (ORDER BY pk) AS n FROM notes) AS n WHERE notes.pk = n.pk;
      UPDATE library_changes SET seq = seq + (SELECT COUNT(*) FROM agent_chats) + (SELECT COUNT(*) FROM notes);`);
    db.exec(chatsChangesSchema(30));
  },
  31: db => db.exec(`ALTER TABLE podcast_episodes ADD COLUMN queue_position INTEGER;
    ALTER TABLE podcast_episodes ADD COLUMN queue_added_at TEXT; ${UP_NEXT_SCHEMA}`),
  32: db => db.exec(`ALTER TABLE podcast_transcripts ADD COLUMN audio_file TEXT;
    ALTER TABLE podcast_jobs ADD COLUMN local_file TEXT; ${TRANSCRIPT_CHANGES}`),
  33: db => db.exec(`ALTER TABLE sources ADD COLUMN podcast_playback TEXT; ${PLAYBACK_SCHEMA}`),
  34: db => db.exec(`ALTER TABLE podcast_episodes ADD COLUMN embedded_chapters TEXT;
    ALTER TABLE podcast_episodes ADD COLUMN chapter_token TEXT;
    ALTER TABLE podcast_episodes ADD COLUMN chapter_lease_until INTEGER;
    ALTER TABLE podcast_chapters ADD COLUMN publisher_url TEXT;
    UPDATE podcast_chapters SET publisher_url = (SELECT json_extract(podcast, '$.chaptersUrl') FROM items
      WHERE items.id = podcast_chapters.item_id AND json_valid(podcast));
    ${CHAPTER_SCHEMA}`),
  35: db => db.exec(`ALTER TABLE sources ADD COLUMN podcast_discovery TEXT;
    ALTER TABLE sources ADD COLUMN podcast_notify INTEGER NOT NULL DEFAULT 0; ${DISCOVERY_SCHEMA}`),
  36: db => db.exec(`ALTER TABLE automations ADD COLUMN podcast_shows TEXT`),
  37: db => db.exec(`ALTER TABLE podcast_episodes ADD COLUMN reviewed_markers TEXT; ${MARKER_SCHEMA}`),
  38: db => {
    // A phone may have cached an enclosure as its episode link. Updating the row also publishes it in changes.
    const rows = db.prepare(`SELECT i.id, i.url, i.podcast, i.image_url, json_extract(s.config, '$.url') AS feed
      FROM items i JOIN sources s ON s.id = i.source_id WHERE s.connector_id = 'podcast' AND json_valid(s.config) ORDER BY i.rowid`);
    const update = db.prepare('UPDATE items SET url = ?, image_url = ?, podcast = ? WHERE id = ?');
    for (const row of rows.iterate()) {
      if (typeof row.feed !== 'string') continue;
      const stored = typeof row.podcast === 'string' ? row.podcast : null;
      let podcast;
      try { podcast = stored && JSON.parse(stored); } catch { /* An old episode can have only its link. */ }
      const before = { url: String(row.url), imageUrl: typeof row.image_url === 'string' ? row.image_url : undefined, podcast };
      const after = podcastLinks(before);
      if (after !== before) update.run(after.url, after.imageUrl ?? null, after.podcast === podcast ? stored : JSON.stringify(after.podcast), String(row.id));
    }
  },
  // Whole articles, for feeds that carry them. Nothing is filled in here: a library gets an item's text the next time
  // its feed is read, so what's already indexed stays as it is until then.
  39: db => db.exec(`DROP TRIGGER item_search_changed; ${itemTextSchema(39)}`),
  40: db => db.exec(COLLECTION_SCHEMA),
  // Whether the text beside an item is surely the whole article. Text already kept says it isn't sure, and each
  // item's feed says again the next time it's read. A change to it moves the item, as a change to the text does.
  41: db => db.exec(`ALTER TABLE item_texts ADD COLUMN ${ITEM_TEXT_WHOLE};
    DROP TRIGGER item_text_changed;
    ${ITEM_TEXT_CHANGED([...ITEM_TEXT_COLUMNS, 'whole'])}`),
  // Sites a person signs in to. Nothing is filled in: a site exists only once a person adds it on this computer.
  42: db => db.exec(SITES_SCHEMA),
  // Optional folder name on a source, such as for organizing websites in the sidebar and OPML.
  43: db => db.exec(`ALTER TABLE sources ADD COLUMN folder TEXT;
    DROP TRIGGER IF EXISTS sources_seq_changed;
    ${SOURCES_SEQ_CHANGED([...SOURCES_SEQ_COLUMNS, 'folder'])}`),
  // Optional comments/discussion URL on an item, such as from an RSS <comments> element (Hacker News, Lobsters, etc.).
  44: db => db.exec(`ALTER TABLE items ADD COLUMN comments_url TEXT;
    DROP TRIGGER IF EXISTS items_seq_changed;
    ${ITEMS_SEQ_CHANGED([...ITEMS_SEQ_COLUMNS, 'comments_url'])}`),
  // Where each chat came from, so a story has one chat and the list can tell a conversation from a Home request or a
  // program's. Chats already there are sorted by their first message, the way a new one is by the message that makes it,
  // and a section's chat belongs to the local day it was started on. Each chat this sorts moves in the change sequence.
  45: db => db.exec(`ALTER TABLE agent_chats ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat';
    ALTER TABLE agent_chats ADD COLUMN context TEXT;
    ALTER TABLE agent_chats ADD COLUMN context_day TEXT;
    CREATE INDEX agent_chats_origin ON agent_chats(origin, context, updated_at DESC);
    DROP TRIGGER IF EXISTS agent_chats_seq_changed;
    ${CHATS_SEQ_CHANGED([...CHATS_SEQ_COLUMNS, ...CHATS_ORIGIN_COLUMNS])}
    ${PROPOSALS_SEQ}
    ${CHATS_ORIGIN_BACKFILL}`),
  // Research automations (note target, model, structured scope, living dossier, last_success_at) and indexed note/chat -> item citation backlinks.
  46: db => {
    db.exec(`CREATE TABLE automations_v46 (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, instruction TEXT NOT NULL, target TEXT NOT NULL CHECK(target IN ('chat', 'home', 'note')),
      hours TEXT NOT NULL, days TEXT NOT NULL, enabled INTEGER NOT NULL, runtime TEXT, armed_at TEXT NOT NULL,
      last_run_at TEXT, last_success_at TEXT, last_chat_id TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, podcast_shows TEXT,
      model TEXT, scope TEXT, destination_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL, last_note_id TEXT REFERENCES notes(id) ON DELETE SET NULL
      );
      INSERT INTO automations_v46(id, name, instruction, target, hours, days, enabled, runtime, armed_at, last_run_at, last_success_at, last_chat_id, last_error, created_at, updated_at, podcast_shows)
      SELECT id, name, instruction, target, hours, days, enabled, runtime, armed_at, last_run_at, CASE WHEN last_run_at IS NOT NULL AND last_error IS NULL THEN last_run_at ELSE NULL END, last_chat_id, last_error, created_at, updated_at, podcast_shows FROM automations;
      DROP TABLE automations;
      ALTER TABLE automations_v46 RENAME TO automations;
      CREATE TABLE note_citations (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        PRIMARY KEY (note_id, item_id)
        ) WITHOUT ROWID;
      CREATE INDEX note_citations_item ON note_citations(item_id, note_id);
      CREATE TABLE chat_citations (
        chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        PRIMARY KEY (chat_id, item_id)
        ) WITHOUT ROWID;
      CREATE INDEX chat_citations_item ON chat_citations(item_id, chat_id);
      CREATE TRIGGER items_citations_gone AFTER DELETE ON items BEGIN
        DELETE FROM note_citations WHERE item_id = OLD.id;
        DELETE FROM chat_citations WHERE item_id = OLD.id;
        END;`);
    const v46Citation = /\bitem:([A-Za-z0-9_-]{1,200})(?:@\d+)?\b/g;
    const noteRows = db.prepare('SELECT id, body FROM notes').all() as { id: string; body: string }[];
    const addNoteCite = db.prepare('INSERT OR IGNORE INTO note_citations(note_id, item_id) VALUES (?, ?)');
    for (const row of noteRows) {
      for (const match of String(row.body).matchAll(v46Citation)) {
        if (match[1]) addNoteCite.run(String(row.id), match[1]);
      }
    }
    const msgRows = db.prepare("SELECT chat_id, citations FROM agent_messages WHERE citations IS NOT NULL AND citations != '[]'").all() as { chat_id: string; citations: string }[];
    const addChatCite = db.prepare('INSERT OR IGNORE INTO chat_citations(chat_id, item_id) VALUES (?, ?)');
    for (const row of msgRows) {
      try {
        const parsed = JSON.parse(String(row.citations)) as unknown;
        if (!Array.isArray(parsed)) continue;
        for (const entry of parsed) {
          if (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string') {
            addChatCite.run(String(row.chat_id), (entry as { id: string }).id);
          }
        }
      } catch { /* Ignore malformed historical citations JSON. */ }
    }
  },
  // Cross-medium link graph: indexed normalized URLs and hosts across articles, comments, and social posts.
  47: db => {
    db.exec(`CREATE TABLE item_links (
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      canonical_url TEXT NOT NULL,
      host TEXT NOT NULL,
      PRIMARY KEY (item_id, canonical_url)
      ) WITHOUT ROWID;
      CREATE INDEX item_links_url ON item_links(canonical_url, item_id);
      CREATE INDEX item_links_host ON item_links(host, item_id);`);
    const globalTracking = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref_src']);
    const xTracking = new Set(['s', 't']);
    const privateTlds = ['.local', '.internal', '.lan', '.localhost', '.home.arpa'];
    const norm = (raw: unknown): { canonical: string; host: string } | null => {
      if (typeof raw !== 'string' || !raw.trim()) return null;
      let url: URL;
      try { url = new URL(raw.trim()); } catch { return null; }
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
      const rawHost = url.hostname.toLowerCase();
      if (!rawHost || rawHost.endsWith('.') || !rawHost.includes('.') || rawHost === 'localhost' || /^(\d+\.){3}\d+$/.test(rawHost) || rawHost.includes(':')) return null;
      if (privateTlds.some(suffix => rawHost.endsWith(suffix))) return null;
      const host = rawHost.replace(/^www\./, '');
      if (!host.includes('.')) return null;
      url.protocol = 'https:';
      url.hostname = host;
      url.hash = '';
      const isX = host === 'x.com' || host === 'twitter.com';
      for (const key of [...url.searchParams.keys()]) {
        const lower = key.toLowerCase();
        if (lower.startsWith('utm_') || globalTracking.has(lower) || (isX && xTracking.has(lower))) url.searchParams.delete(key);
      }
      url.searchParams.sort();
      if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '') || '/';
      return { canonical: url.href, host };
    };
    const addLink = db.prepare('INSERT OR IGNORE INTO item_links(item_id, canonical_url, host) VALUES (?, ?, ?)');
    for (const row of db.prepare('SELECT id, url, comments_url, post FROM items').iterate() as Iterable<{ id: string; url: string; comments_url: string | null; post: string | null }>) {
      const id = String(row.id);
      const urls: unknown[] = [row.url, row.comments_url];
      if (typeof row.post === 'string') {
        try {
          const post = JSON.parse(row.post) as { links?: { href?: unknown; kind?: unknown }[]; card?: { url?: unknown }; quote?: { links?: { href?: unknown; kind?: unknown }[]; url?: unknown } };
          if (Array.isArray(post.links)) for (const entry of post.links) if (entry?.kind === 'link') urls.push(entry.href);
          urls.push(post.card?.url);
          if (Array.isArray(post.quote?.links)) for (const entry of post.quote.links) if (entry?.kind === 'link') urls.push(entry.href);
          urls.push(post.quote?.url);
        } catch { /* Ignore malformed post JSON. */ }
      }
      for (const raw of urls) {
        const parsed = norm(raw);
        if (parsed) addLink.run(id, parsed.canonical, parsed.host);
      }
    }
  },
  // Verified web search result URLs kept with the message that found them (never populated on chat import).
  48: db => db.exec("ALTER TABLE agent_messages ADD COLUMN links TEXT NOT NULL DEFAULT '[]'"),
  // How long an answer took and where the time went. Answers from before have none.
  49: db => db.exec('ALTER TABLE agent_messages ADD COLUMN timing TEXT'),
  // The settings and user guide sections an answer pointed to, and the confirmation switch a card can offer to turn off.
  50: db => db.exec(`ALTER TABLE agent_messages ADD COLUMN help TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE agent_proposals ADD COLUMN stop_asking TEXT;`),
};
