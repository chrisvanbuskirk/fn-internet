-- Version 31 definitions from the application. Tests populate an empty library before upgrading it.
CREATE TABLE sources (
  id TEXT PRIMARY KEY, connector_id TEXT NOT NULL, name TEXT NOT NULL,
  config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
  weight REAL NOT NULL DEFAULT 1 CHECK(weight >= 0 AND weight <= 10),
  created_at TEXT NOT NULL, last_synced_at TEXT, last_error TEXT, cursor TEXT,
  sync_token TEXT, sync_lease_until TEXT, image_url TEXT, schedule TEXT, last_attempt_at TEXT, retention TEXT, removed_at TEXT, avatar_url TEXT, favorite INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  UNIQUE(connector_id, config)
  );
CREATE TABLE items (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
  external_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
  summary TEXT, author TEXT, published_at TEXT, fetched_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('article', 'video', 'post')),
  is_read INTEGER NOT NULL DEFAULT 0, is_saved INTEGER NOT NULL DEFAULT 0, image_url TEXT, post TEXT, post_words TEXT, podcast TEXT, provider_ref TEXT,
  seq INTEGER NOT NULL DEFAULT 0, read_at TEXT, saved_at TEXT,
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
  , imported INTEGER NOT NULL DEFAULT 0, model TEXT, automation_id TEXT, seq INTEGER NOT NULL DEFAULT 0);
CREATE TABLE agent_messages (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('user', 'assistant')), text TEXT NOT NULL,
  scope TEXT, citations TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]', runtime TEXT,
  complete INTEGER NOT NULL DEFAULT 1, error TEXT, created_at TEXT NOT NULL, read_untrusted INTEGER NOT NULL DEFAULT 0, model TEXT, chosen INTEGER NOT NULL DEFAULT 0, feeds TEXT NOT NULL DEFAULT '[]',
  shows TEXT NOT NULL DEFAULT '[]',
  UNIQUE(chat_id, seq)
  );
CREATE TABLE agent_proposals (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL, tool TEXT NOT NULL, input TEXT NOT NULL, digest TEXT NOT NULL,
  level TEXT NOT NULL, title TEXT NOT NULL, changes TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('open', 'working', 'applied', 'declined', 'failed', 'expired')),
  outcome TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT
  , after_reading INTEGER NOT NULL DEFAULT 0);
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
  blocked INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0, progress_at TEXT, queue_position INTEGER, queue_added_at TEXT
  );
CREATE TABLE podcast_transcripts (
  item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, body TEXT NOT NULL, words TEXT NOT NULL
  );
CREATE TABLE podcast_chapters (item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, body TEXT NOT NULL);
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
  error TEXT, token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, automatic INTEGER NOT NULL DEFAULT 0,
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
CREATE TRIGGER item_search_changed AFTER UPDATE OF title, summary, post_words ON items
  WHEN OLD.title IS NOT NEW.title OR OLD.summary IS NOT NEW.summary OR OLD.post_words IS NOT NEW.post_words BEGIN
  DELETE FROM item_search WHERE rowid = (SELECT doc FROM item_search_docs WHERE item_id = NEW.id);
  INSERT INTO item_search(rowid, title, body) SELECT doc, NEW.title, COALESCE(NEW.post_words, NEW.summary, '') FROM item_search_docs WHERE item_id = NEW.id;
  END;
CREATE TRIGGER item_search_removed AFTER DELETE ON items BEGIN
  DELETE FROM item_search WHERE rowid = (SELECT doc FROM item_search_docs WHERE item_id = OLD.id);
  DELETE FROM item_search_docs WHERE item_id = OLD.id;
  END;
CREATE TABLE passed_items (source_id TEXT NOT NULL, external_id TEXT NOT NULL, passed_at TEXT NOT NULL, PRIMARY KEY (source_id, external_id)) WITHOUT ROWID;
CREATE TABLE automations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, instruction TEXT NOT NULL, target TEXT NOT NULL CHECK(target IN ('chat', 'home')),
  hours TEXT NOT NULL, days TEXT NOT NULL, enabled INTEGER NOT NULL, runtime TEXT, armed_at TEXT NOT NULL,
  last_run_at TEXT, last_chat_id TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
CREATE INDEX agent_chats_automation ON agent_chats(automation_id, created_at DESC);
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

CREATE TABLE library_changes (id INTEGER PRIMARY KEY CHECK(id = 1), seq INTEGER NOT NULL, horizon INTEGER NOT NULL);
CREATE TABLE changes_gone (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('item', 'source', 'chat', 'note')), id TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX items_seq ON items(seq);
CREATE INDEX sources_seq ON sources(seq);
CREATE INDEX podcast_episodes_seq ON podcast_episodes(seq);
CREATE TRIGGER items_seq_added AFTER INSERT ON items BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE items SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
CREATE TRIGGER items_seq_changed AFTER UPDATE OF url, title, summary, author, published_at, kind, is_read, is_saved, image_url, post, podcast ON items
  WHEN OLD.url IS NOT NEW.url OR OLD.title IS NOT NEW.title OR OLD.summary IS NOT NEW.summary OR OLD.author IS NOT NEW.author
  OR OLD.published_at IS NOT NEW.published_at OR OLD.kind IS NOT NEW.kind OR OLD.is_read IS NOT NEW.is_read OR OLD.is_saved IS NOT NEW.is_saved
  OR OLD.image_url IS NOT NEW.image_url OR OLD.post IS NOT NEW.post OR OLD.podcast IS NOT NEW.podcast BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE items SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
CREATE TRIGGER items_seq_gone AFTER DELETE ON items BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'item', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;
CREATE TRIGGER sources_seq_added AFTER INSERT ON sources BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
CREATE TRIGGER sources_seq_changed AFTER UPDATE OF name, config, enabled, weight, image_url, avatar_url, favorite, removed_at, schedule, retention ON sources
  WHEN OLD.name IS NOT NEW.name OR OLD.config IS NOT NEW.config OR OLD.enabled IS NOT NEW.enabled OR OLD.weight IS NOT NEW.weight
  OR OLD.image_url IS NOT NEW.image_url OR OLD.avatar_url IS NOT NEW.avatar_url OR OLD.favorite IS NOT NEW.favorite
  OR OLD.removed_at IS NOT NEW.removed_at OR OLD.schedule IS NOT NEW.schedule OR OLD.retention IS NOT NEW.retention BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE sources SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
CREATE TRIGGER sources_seq_gone AFTER DELETE ON sources BEGIN
  UPDATE library_changes SET seq = seq + 1;
  INSERT INTO changes_gone(seq, kind, id, at) VALUES ((SELECT seq FROM library_changes), 'source', OLD.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
  END;
CREATE TRIGGER podcast_episodes_seq_added AFTER INSERT ON podcast_episodes BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;
CREATE TRIGGER podcast_episodes_seq_changed AFTER UPDATE OF position, duration, completed, pinned, file, blocked ON podcast_episodes
  WHEN OLD.position IS NOT NEW.position OR OLD.duration IS NOT NEW.duration OR OLD.completed IS NOT NEW.completed
  OR OLD.pinned IS NOT NEW.pinned OR OLD.file IS NOT NEW.file OR OLD.blocked IS NOT NEW.blocked BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;


CREATE TABLE request_keys (
  caller TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, status INTEGER, body TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (caller, key)
  ) WITHOUT ROWID;
CREATE INDEX request_keys_created ON request_keys(created_at);

CREATE INDEX agent_chats_seq ON agent_chats(seq);
CREATE INDEX notes_seq ON notes(seq);
CREATE TRIGGER agent_chats_seq_added AFTER INSERT ON agent_chats BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
CREATE TRIGGER agent_chats_seq_changed AFTER UPDATE OF title, named, runtime, model, archived, updated_at ON agent_chats
  WHEN OLD.title IS NOT NEW.title OR OLD.named IS NOT NEW.named OR OLD.runtime IS NOT NEW.runtime OR OLD.model IS NOT NEW.model
  OR OLD.archived IS NOT NEW.archived OR OLD.updated_at IS NOT NEW.updated_at BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE agent_chats SET seq = (SELECT seq FROM library_changes) WHERE id = NEW.id;
  END;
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
  END;

CREATE INDEX podcast_up_next ON podcast_episodes(queue_position) WHERE queue_position IS NOT NULL;
CREATE TRIGGER podcast_queue_changed AFTER UPDATE OF queue_position ON podcast_episodes
  WHEN OLD.queue_position IS NOT NEW.queue_position BEGIN
  UPDATE library_changes SET seq = seq + 1;
  UPDATE podcast_episodes SET seq = (SELECT seq FROM library_changes) WHERE item_id = NEW.item_id;
  END;
PRAGMA user_version = 31;
