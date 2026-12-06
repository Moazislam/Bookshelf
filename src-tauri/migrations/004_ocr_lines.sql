CREATE TABLE ocr_lines (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page        INTEGER NOT NULL CHECK (page > 0),
  lines       TEXT NOT NULL,
  PRIMARY KEY (document_id, page)
);
