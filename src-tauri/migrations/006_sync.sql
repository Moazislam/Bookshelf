-- One local sequence orders exports. Clocks order edits across devices.
CREATE TABLE sync_state (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  device_id           TEXT NOT NULL,
  epoch               TEXT NOT NULL,
  seq                 INTEGER NOT NULL DEFAULT 0,
  clock               INTEGER NOT NULL DEFAULT 0,
  mode                TEXT NOT NULL DEFAULT 'user' CHECK (mode IN ('user', 'derived', 'applying')),
  trigger_fingerprint TEXT NOT NULL DEFAULT ''
);
INSERT INTO sync_state (id, device_id, epoch) VALUES (1, lower(hex(randomblob(16))), lower(hex(randomblob(16))));

CREATE TABLE sync_clock (
  tbl    TEXT NOT NULL,
  key    TEXT NOT NULL,
  field  TEXT NOT NULL,
  clock  INTEGER NOT NULL,
  origin TEXT NOT NULL,
  seq    INTEGER NOT NULL,
  PRIMARY KEY (tbl, key, field)
) WITHOUT ROWID;
CREATE INDEX idx_sync_clock_seq ON sync_clock(seq);

CREATE TABLE sync_tombstones (
  tbl    TEXT NOT NULL,
  key    TEXT NOT NULL,
  clock  INTEGER NOT NULL,
  origin TEXT NOT NULL,
  seq    INTEGER NOT NULL,
  PRIMARY KEY (tbl, key)
) WITHOUT ROWID;
CREATE INDEX idx_sync_tombstones_seq ON sync_tombstones(seq);

ALTER TABLE documents ADD COLUMN sync_key TEXT;
ALTER TABLE documents ADD COLUMN remote_only INTEGER NOT NULL DEFAULT 0;
ALTER TABLE documents ADD COLUMN sync_hash TEXT;
CREATE TABLE sync_cursors (
  peer_device TEXT PRIMARY KEY,
  peer_epoch TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE TABLE sync_aliases (
  tbl TEXT NOT NULL,
  alias_key TEXT NOT NULL,
  key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (tbl, alias_key)
) WITHOUT ROWID;
CREATE INDEX idx_sync_aliases_seq ON sync_aliases(seq);
CREATE TABLE sync_kept_files (path TEXT PRIMARY KEY);
ALTER TABLE reading_sessions ADD COLUMN sync_id TEXT;
ALTER TABLE document_completions ADD COLUMN sync_id TEXT;
UPDATE documents SET sync_key = hash;

-- Two copies of the same history must agree even if local integer ids differ.
-- Number only otherwise indistinguishable events within a book.
WITH sessions AS (
  SELECT s.id, d.sync_key || '|' || started_at || '|' || ended_at || '|' || active_seconds || '|' || pages_read || '|' ||
    row_number() OVER (PARTITION BY d.sync_key, started_at, ended_at, active_seconds, pages_read ORDER BY s.id) AS identity
  FROM reading_sessions s JOIN documents d ON d.id = s.document_id
)
UPDATE reading_sessions SET sync_id = sessions.identity FROM sessions WHERE reading_sessions.id = sessions.id;

WITH completions AS (
  SELECT c.id, d.sync_key || '|' || completed_at || '|' ||
    row_number() OVER (PARTITION BY d.sync_key, completed_at ORDER BY c.id) AS identity
  FROM document_completions c JOIN documents d ON d.id = c.document_id
)
UPDATE document_completions SET sync_id = completions.identity FROM completions WHERE document_completions.id = completions.id;

CREATE UNIQUE INDEX idx_documents_sync_key ON documents(sync_key);
CREATE UNIQUE INDEX idx_reading_sessions_sync_id ON reading_sessions(sync_id);
CREATE UNIQUE INDEX idx_document_completions_sync_id ON document_completions(sync_id);

DROP TRIGGER documents_record_completion;
CREATE TRIGGER documents_record_completion AFTER UPDATE OF status ON documents
WHEN NEW.status = 'completed' AND OLD.status <> 'completed' AND (SELECT mode FROM sync_state) <> 'applying'
BEGIN
  INSERT INTO document_completions (document_id, completed_at)
  VALUES (NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- Missing field clocks are zero. Import defaults must not beat edits on another device.
WITH history(tbl, key, field, stamp) AS (
  SELECT 'documents', sync_key, '', added_at FROM documents
  -- Pending PDFs still need their filename replaced with the embedded title.
  UNION ALL SELECT 'documents', sync_key, 'title',
    CASE WHEN format = 'pdf' AND metadata_ready = 0 THEN 1 ELSE updated_at END FROM documents
  UNION ALL SELECT 'documents', sync_key, 'author', updated_at FROM documents WHERE author IS NOT NULL
  UNION ALL SELECT 'documents', sync_key, 'description', updated_at FROM documents WHERE description IS NOT NULL
  UNION ALL SELECT 'documents', sync_key, 'publisher', updated_at FROM documents WHERE publisher IS NOT NULL
  UNION ALL SELECT 'documents', sync_key, 'published', updated_at FROM documents WHERE published IS NOT NULL
  UNION ALL SELECT 'documents', sync_key, 'language', updated_at FROM documents WHERE language IS NOT NULL
  UNION ALL SELECT 'documents', sync_key, 'status', updated_at FROM documents WHERE status <> 'unread'
  UNION ALL SELECT 'documents', sync_key, 'favorite', updated_at FROM documents WHERE favorite <> 0
  UNION ALL SELECT 'documents', sync_key, 'opened_at', opened_at FROM documents WHERE opened_at IS NOT NULL
  UNION ALL SELECT 'documents', d.sync_key, 'position', coalesce(p.updated_at, d.updated_at)
    FROM documents d LEFT JOIN reading_positions p ON p.document_id = d.id
    WHERE d.progress <> 0 OR p.document_id IS NOT NULL
  UNION ALL SELECT 'collections', id, '', created_at FROM collections
  UNION ALL SELECT 'tags', id, '', 1 FROM tags
  UNION ALL SELECT 'highlights', id, '', created_at FROM highlights
  UNION ALL SELECT 'highlights', id, field, updated_at FROM highlights
    CROSS JOIN (SELECT 'color' AS field UNION ALL SELECT 'comment' UNION ALL SELECT 'text' UNION ALL SELECT 'updated_at')
    WHERE updated_at > created_at
  UNION ALL SELECT 'notes', id, '', created_at FROM notes
  UNION ALL SELECT 'notes', id, field, updated_at FROM notes
    CROSS JOIN (SELECT 'document_id' AS field UNION ALL SELECT 'highlight_id' UNION ALL SELECT 'title'
                UNION ALL SELECT 'body' UNION ALL SELECT 'pinned' UNION ALL SELECT 'updated_at')
    WHERE updated_at > created_at
  UNION ALL SELECT 'bookmarks', id, '', created_at FROM bookmarks
  UNION ALL SELECT 'document_collections', d.sync_key || '|' || l.collection_id, '', l.added_at
    FROM document_collections l JOIN documents d ON d.id = l.document_id
  UNION ALL SELECT 'document_tags', d.sync_key || '|' || l.tag_id, '', 1
    FROM document_tags l JOIN documents d ON d.id = l.document_id
  UNION ALL SELECT 'note_tags', note_id || '|' || tag_id, '', 1 FROM note_tags
  UNION ALL SELECT 'reading_sessions', sync_id, '', started_at FROM reading_sessions
  UNION ALL SELECT 'document_completions', sync_id, '', completed_at FROM document_completions
  UNION ALL SELECT 'settings', key, 'value', 1 FROM settings WHERE key = 'library.queue' AND value <> '[]'
)
INSERT INTO sync_clock (tbl, key, field, clock, origin, seq)
-- Historical dates (including user-supplied session times) are signed integers.
-- Bound only the initial sync clocks, leaving the dates and event IDs intact.
SELECT tbl, key, field, max(0, min(stamp, CAST(unixepoch('subsec') * 1000 AS INTEGER))), device_id, row_number() OVER ()
FROM history CROSS JOIN sync_state;

UPDATE sync_state SET seq = coalesce((SELECT max(seq) FROM sync_clock), 0),
                      clock = coalesce((SELECT max(clock) FROM sync_clock), 0);
