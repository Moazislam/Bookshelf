-- Rebuild with foreign keys suspended by the migration runner, so existing
-- references and search rows survive the replacement of the parent table.
CREATE TABLE documents_new (
  id              TEXT PRIMARY KEY,
  path            TEXT NOT NULL,
  hash            TEXT NOT NULL UNIQUE,
  format          TEXT NOT NULL CHECK (format IN ('pdf','epub','txt','md','cbz','docx','pptx')),
  file_name       TEXT NOT NULL,
  title           TEXT NOT NULL,
  author          TEXT,
  description     TEXT,
  publisher       TEXT,
  published       TEXT,
  language        TEXT,
  file_size       INTEGER NOT NULL DEFAULT 0,
  page_count      INTEGER,
  cover_path      TEXT,
  status          TEXT NOT NULL DEFAULT 'unread'
                  CHECK (status IN ('unread','reading','completed','on_hold','abandoned')),
  favorite        INTEGER NOT NULL DEFAULT 0,
  progress        REAL NOT NULL DEFAULT 0,
  added_at        INTEGER NOT NULL,
  opened_at       INTEGER,
  updated_at      INTEGER NOT NULL,
  missing         INTEGER NOT NULL DEFAULT 0,
  metadata_ready  INTEGER NOT NULL DEFAULT 0,
  text_indexed    INTEGER NOT NULL DEFAULT 0,
  text_source     TEXT CHECK (text_source IN ('native', 'ocr', 'none'))
);

INSERT INTO documents_new (
  id, path, hash, format, file_name, title, author, description, publisher, published, language,
  file_size, page_count, cover_path, status, favorite, progress, added_at, opened_at, updated_at,
  missing, metadata_ready, text_indexed, text_source
)
SELECT
  id, path, hash, format, file_name, title, author, description, publisher, published, language,
  file_size, page_count, cover_path, status, favorite, progress, added_at, opened_at, updated_at,
  missing, metadata_ready, text_indexed, text_source
FROM documents;

DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;

CREATE INDEX idx_documents_added    ON documents(added_at DESC);
CREATE INDEX idx_documents_opened   ON documents(opened_at DESC);
CREATE INDEX idx_documents_title    ON documents(title COLLATE NOCASE);
CREATE INDEX idx_documents_author   ON documents(author COLLATE NOCASE);
CREATE INDEX idx_documents_status   ON documents(status);
CREATE INDEX idx_documents_path     ON documents(path);

CREATE TRIGGER documents_ai AFTER INSERT ON documents BEGIN
  INSERT INTO documents_fts(id, title, author, description)
  VALUES (new.id, new.title, coalesce(new.author,''), coalesce(new.description,''));
END;
CREATE TRIGGER documents_au AFTER UPDATE OF title, author, description ON documents BEGIN
  DELETE FROM documents_fts WHERE id = old.id;
  INSERT INTO documents_fts(id, title, author, description)
  VALUES (new.id, new.title, coalesce(new.author,''), coalesce(new.description,''));
END;
CREATE TRIGGER documents_ad AFTER DELETE ON documents BEGIN
  DELETE FROM documents_fts WHERE id = old.id;
  DELETE FROM doc_text WHERE document_id = old.id;
END;
