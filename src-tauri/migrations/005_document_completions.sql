-- Completion dates cannot be recovered from documents.updated_at, which also
-- changes when metadata, covers or favorites change.
CREATE TABLE document_completions (
  id INTEGER PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  completed_at INTEGER NOT NULL
);
CREATE INDEX idx_document_completions_date ON document_completions(completed_at);
CREATE INDEX idx_document_completions_document ON document_completions(document_id);

-- Both reaching the end in the reader and marking a book complete update status.
CREATE TRIGGER documents_record_completion AFTER UPDATE OF status ON documents
WHEN NEW.status = 'completed' AND OLD.status <> 'completed'
BEGIN
  INSERT INTO document_completions (document_id, completed_at)
  VALUES (NEW.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
