-- The schema of an fn internet library at version 13, as a real one had it. It holds no rows: only table,
-- index, and trigger definitions, which come from the app. Tests fill it with synthetic data and upgrade it.
CREATE TABLE sources (
          id TEXT PRIMARY KEY, connector_id TEXT NOT NULL, name TEXT NOT NULL,
          config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
          weight REAL NOT NULL DEFAULT 1 CHECK(weight >= 0 AND weight <= 10),
          created_at TEXT NOT NULL, last_synced_at TEXT, last_error TEXT, cursor TEXT,
          sync_token TEXT, sync_lease_until TEXT, image_url TEXT, schedule TEXT, last_attempt_at TEXT, retention TEXT, removed_at TEXT, avatar_url TEXT,
          UNIQUE(connector_id, config)
        );
CREATE TABLE items (
          id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
          external_id TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
          summary TEXT, author TEXT, published_at TEXT, fetched_at TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('article', 'video', 'post')),
          is_read INTEGER NOT NULL DEFAULT 0, is_saved INTEGER NOT NULL DEFAULT 0, image_url TEXT, post TEXT, post_words TEXT,
          UNIQUE(source_id, external_id)
        );
CREATE INDEX items_source ON items(source_id);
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
        , imported INTEGER NOT NULL DEFAULT 0, model TEXT);
CREATE TABLE agent_messages (
          id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES agent_chats(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('user', 'assistant')), text TEXT NOT NULL,
          scope TEXT, citations TEXT NOT NULL DEFAULT '[]', tools TEXT NOT NULL DEFAULT '[]', runtime TEXT,
          complete INTEGER NOT NULL DEFAULT 1, error TEXT, created_at TEXT NOT NULL, read_untrusted INTEGER NOT NULL DEFAULT 0, model TEXT,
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
          created_by TEXT NOT NULL CHECK(created_by IN ('person', 'agent')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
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
PRAGMA user_version = 13;
