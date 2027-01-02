//! Only names from this specification are interpolated into trigger SQL.

use Field::{Column, Reference, Unit};
use Key::{Document, DocumentChild, Event, Id, Link, Position, Queue};

pub(super) enum Key {
    Id,
    Document,
    DocumentChild,
    Link { left: &'static str, right: &'static str, parent: &'static str },
    Event,
    Position,
    Queue,
}

pub(super) enum Field {
    Column(&'static str),
    Reference(&'static str, &'static str),
    Unit(&'static str, &'static [&'static str]),
}

impl Field {
    pub(super) fn name(&self) -> &'static str {
        match self {
            Self::Column(name) | Self::Reference(name, _) | Self::Unit(name, _) => name,
        }
    }

    fn columns(&self) -> &[&str] {
        match self {
            Self::Column(name) | Self::Reference(name, _) => std::slice::from_ref(name),
            Self::Unit(_, columns) => columns,
        }
    }
}

pub(super) struct Table {
    pub(super) name: &'static str,
    pub(super) key: Key,
    pub(super) fields: &'static [Field],
}

pub(super) const TABLES: &[Table] = &[
    Table {
        name: "documents",
        key: Document,
        fields: &[
            Column("title"),
            Column("author"),
            Column("description"),
            Column("publisher"),
            Column("published"),
            Column("language"),
            Column("status"),
            Column("favorite"),
            Column("added_at"),
            Column("opened_at"),
            Unit("content", &["hash", "sync_hash", "file_size", "format", "file_name", "page_count"]),
            Unit("position", &["progress"]),
        ],
    },
    Table { name: "reading_positions", key: Position, fields: &[Unit("position", &["locator", "progress"])] },
    Table {
        name: "collections",
        key: Id,
        fields: &[
            Reference("parent_id", "collections"),
            Column("name"),
            Column("description"),
            Column("icon"),
            Column("color"),
            Column("sort_order"),
        ],
    },
    Table { name: "tags", key: Id, fields: &[Column("name"), Column("color")] },
    Table { name: "highlights", key: DocumentChild, fields: &[Column("color"), Column("comment"), Column("text"), Column("updated_at")] },
    Table {
        name: "notes",
        key: Id,
        fields: &[
            Reference("document_id", "documents"),
            Reference("highlight_id", "highlights"),
            Column("title"),
            Column("body"),
            Column("pinned"),
            Column("updated_at"),
        ],
    },
    Table {
        name: "bookmarks",
        key: DocumentChild,
        fields: &[Column("label"), Column("description"), Column("locator"), Column("sort_key")],
    },
    Table { name: "document_collections", key: Link { left: "document_id", right: "collection_id", parent: "collections" }, fields: &[] },
    Table { name: "document_tags", key: Link { left: "document_id", right: "tag_id", parent: "tags" }, fields: &[] },
    Table { name: "note_tags", key: Link { left: "note_id", right: "tag_id", parent: "tags" }, fields: &[] },
    Table { name: "reading_sessions", key: Event, fields: &[] },
    Table { name: "document_completions", key: Event, fields: &[] },
    Table { name: "settings", key: Queue, fields: &[Column("value")] },
];

const TRACKING: &str = "(SELECT mode FROM sync_state) <> 'applying'";
const NEXT_CLOCK: &str = "max(CAST(unixepoch('subsec') * 1000 AS INTEGER), clock + 1)";

impl Table {
    pub(super) fn immutable(&self) -> &'static [&'static str] {
        match self.name {
            "collections" | "notes" => &["created_at"],
            "highlights" => &["document_id", "locator", "label", "anchor", "sort_key", "created_at"],
            "bookmarks" => &["document_id", "created_at"],
            "document_collections" => &["added_at"],
            "reading_sessions" => &["document_id", "started_at", "ended_at", "active_seconds", "pages_read"],
            "document_completions" => &["document_id", "completed_at"],
            _ => &[],
        }
    }

    fn target(&self) -> &str {
        match self.key {
            Position => "documents",
            _ => self.name,
        }
    }

    fn key(&self, row: &str) -> String {
        let document = format!("(SELECT sync_key FROM documents WHERE id = {row}.document_id)");
        match self.key {
            Id | DocumentChild => format!("{row}.id"),
            Document => format!("{row}.sync_key"),
            Event => format!("{row}.sync_id"),
            Queue => format!("{row}.key"),
            Position => document,
            Link { left, right, .. } => {
                let first = if left == "document_id" { document } else { format!("{row}.{left}") };
                format!("{first} || '|' || {row}.{right}")
            }
        }
    }

    fn filter(&self, row: &str) -> String {
        match self.key {
            Queue => format!("{row}.key = 'library.queue'"),
            _ => "1".into(),
        }
    }

    fn record(&self, key: &str, field: &str) -> String {
        let tbl = self.target();
        // Presence must beat any earlier deletion, even during a derived write.
        let (advance, stamp) = if field.is_empty() {
            (format!("UPDATE sync_state SET seq = seq + 1, clock = {NEXT_CLOCK} WHERE mode <> 'applying';"), "clock")
        } else {
            (
                format!(
                    "UPDATE sync_state SET seq = seq + 1,
                        clock = CASE WHEN mode = 'derived' THEN max(clock, 1) ELSE {NEXT_CLOCK} END
                     WHERE mode = 'user' OR (mode = 'derived' AND NOT EXISTS (
                        SELECT 1 FROM sync_clock WHERE tbl = '{tbl}' AND key = {key} AND field = '{field}' AND clock > 1
                     ));"
                ),
                "CASE WHEN mode = 'derived' THEN 1 ELSE clock END",
            )
        };
        // changes() is local to this trigger. Only stamp a row if we advanced seq.
        format!(
            "{advance}
             INSERT INTO sync_clock (tbl, key, field, clock, origin, seq)
             SELECT '{tbl}', {key}, '{field}', {stamp}, device_id, seq FROM sync_state WHERE changes() = 1
             ON CONFLICT(tbl, key, field) DO UPDATE SET clock = excluded.clock, origin = excluded.origin, seq = excluded.seq;"
        )
    }

    fn insert(&self) -> String {
        let table = self.name;
        let filter = self.filter("NEW");
        // NEW still contains the unassigned key after our UPDATE. Read it back
        // in this same trigger, independent of SQLite's trigger execution order.
        let (assign, key) = match self.key {
            Document => (
                "UPDATE documents SET sync_key = CASE WHEN EXISTS (SELECT 1 FROM documents WHERE sync_key = NEW.hash)
                    OR EXISTS (SELECT 1 FROM sync_aliases WHERE tbl = 'documents' AND alias_key = NEW.hash)
                    THEN lower(hex(randomblob(16))) ELSE NEW.hash END WHERE id = NEW.id AND sync_key IS NULL;"
                    .into(),
                "(SELECT sync_key FROM documents WHERE id = NEW.id)".into(),
            ),
            Event => (
                format!("UPDATE {table} SET sync_id = lower(hex(randomblob(16))) WHERE id = NEW.id AND sync_id IS NULL;"),
                format!("(SELECT sync_id FROM {table} WHERE id = NEW.id)"),
            ),
            _ => (String::new(), self.key("NEW")),
        };
        let field = match self.key {
            Position | Queue => self.fields[0].name(),
            _ => "",
        };
        let revive = if field.is_empty() {
            format!("DELETE FROM sync_tombstones WHERE tbl = '{table}' AND key = {key} AND {TRACKING};")
        } else {
            String::new()
        };
        let record = self.record(&key, field);
        format!("CREATE TRIGGER sync_{table}_insert AFTER INSERT ON {table} WHEN {filter} BEGIN {assign} {revive} {record} END;")
    }

    fn update(&self, field: &Field) -> String {
        let table = self.name;
        let key = self.key("NEW");
        let filter = self.filter("NEW");
        let name = field.name();
        let columns = field.columns();
        // tags.name has NOCASE uniqueness, but capitalisation is still an edit.
        let changed = columns.iter().map(|col| format!("OLD.{col} IS NOT NEW.{col} COLLATE BINARY")).collect::<Vec<_>>().join(" OR ");
        // Relinks write the hash even when only the name changes. Background
        // extraction can update page counts without making a user edit.
        let watched = if name == "content" { "hash, sync_hash".to_owned() } else { columns.join(", ") };
        let event = format!("AFTER UPDATE OF {watched} ON {table} WHEN {TRACKING} AND {filter} AND ({changed})");
        let mut sql = String::new();
        let mut guard = String::new();
        if let Reference(_, parent) = field {
            // A cascaded SET NULL runs after the referenced row has disappeared.
            let cascade = format!("NEW.{name} IS NULL AND NOT EXISTS (SELECT 1 FROM {parent} WHERE id = OLD.{name})");
            sql.push_str(&format!(
                "CREATE TRIGGER sync_{table}_{name}_clear {event} AND {cascade} BEGIN
                   DELETE FROM sync_clock WHERE tbl = '{table}' AND key = {key} AND field = '{name}';
                 END;"
            ));
            guard = format!("AND NOT ({cascade})");
        }
        let record = self.record(&key, name);
        sql.push_str(&format!("CREATE TRIGGER sync_{table}_{name} {event} {guard} BEGIN {record} END;"));
        sql
    }

    fn delete(&self) -> String {
        let table = self.name;
        let key = self.key("OLD");
        let filter = self.filter("OLD");
        let parent = match self.key {
            Position => return String::new(),
            Event | Queue => None,
            DocumentChild => Some("EXISTS (SELECT 1 FROM documents WHERE id = OLD.document_id)".into()),
            Link { left, right, parent } => {
                let first = if left == "document_id" { "documents" } else { "notes" };
                Some(format!(
                    "EXISTS (SELECT 1 FROM {first} WHERE id = OLD.{left}) AND EXISTS (SELECT 1 FROM {parent} WHERE id = OLD.{right})"
                ))
            }
            Id | Document => Some("1".into()),
        };
        let mut sql = format!(
            "CREATE TRIGGER sync_{table}_delete AFTER DELETE ON {table} WHEN {TRACKING} AND {filter} BEGIN
               DELETE FROM sync_clock WHERE tbl = '{table}' AND key = {key};"
        );
        if let Some(parent) = parent {
            sql.push_str(&format!(
                "UPDATE sync_state SET seq = seq + 1, clock = {NEXT_CLOCK} WHERE {parent};
                 INSERT INTO sync_tombstones (tbl, key, clock, origin, seq)
                 SELECT '{table}', {key}, clock, device_id, seq FROM sync_state WHERE changes() = 1
                 ON CONFLICT(tbl, key) DO UPDATE SET clock = excluded.clock, origin = excluded.origin, seq = excluded.seq;"
            ));
        }
        sql.push_str("END;");
        sql
    }
}

pub(super) fn triggers() -> String {
    let mut sql = String::from(
        "CREATE TRIGGER sync_state_keep BEFORE DELETE ON sync_state BEGIN SELECT raise(ABORT, 'Cannot delete sync state'); END;
         CREATE TRIGGER sync_documents_keep_key BEFORE UPDATE OF sync_key ON documents
         WHEN OLD.sync_key IS NOT NULL AND NEW.sync_key IS NOT OLD.sync_key AND (SELECT mode FROM sync_state) <> 'applying'
         BEGIN SELECT raise(ABORT, 'Cannot change document sync key'); END;",
    );
    // Cascaded document links can no longer look up the book's stable key.
    let mut links = String::new();
    for table in TABLES {
        sql.push_str(&table.insert());
        for field in table.fields {
            sql.push_str(&table.update(field));
        }
        sql.push_str(&table.delete());
        if let Link { left: "document_id", right, .. } = table.key {
            let name = table.name;
            links.push_str(&format!(
                "DELETE FROM sync_clock WHERE tbl = '{name}' AND key IN (
                    SELECT OLD.sync_key || '|' || {right} FROM {name} WHERE document_id = OLD.id
                 );"
            ));
        }
    }
    sql.push_str(&format!("CREATE TRIGGER sync_documents_links BEFORE DELETE ON documents WHEN {TRACKING} BEGIN {links} END;"));
    sql
}
