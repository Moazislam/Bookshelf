use crate::error::{AppError, AppResult};
use rusqlite::{Connection, OptionalExtension};

struct Migration {
    sql: &'static str,
    rebuild: bool,
}

/// Ordered list of migrations. Never edit a shipped migration; append a new one.
const MIGRATIONS: &[Migration] = &[
    Migration { sql: include_str!("../../migrations/001_init.sql"), rebuild: false },
    Migration { sql: include_str!("../../migrations/002_text_source.sql"), rebuild: false },
    Migration { sql: include_str!("../../migrations/003_office_formats.sql"), rebuild: true },
    Migration { sql: include_str!("../../migrations/004_ocr_lines.sql"), rebuild: false },
    Migration { sql: include_str!("../../migrations/005_document_completions.sql"), rebuild: false },
    Migration { sql: include_str!("../../migrations/006_sync.sql"), rebuild: false },
];

pub fn run(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if current == latest_version() {
        return crate::sync::check_triggers(conn);
    }
    for (i, migration) in MIGRATIONS.iter().enumerate() {
        let version = (i + 1) as i64;
        if version <= current {
            continue;
        }
        if migration.rebuild {
            // SQLite ignores changes to foreign_keys inside a transaction. A
            // rebuild drops the old parent table without cascading that drop.
            conn.pragma_update(None, "foreign_keys", false)?;
            let result = apply(conn, migration, version);
            let restore = conn.pragma_update(None, "foreign_keys", true);
            result.and(restore.map_err(AppError::from))?;
        } else {
            apply(conn, migration, version)?;
        }
    }
    Ok(())
}

fn apply(conn: &mut Connection, migration: &Migration, version: i64) -> AppResult<()> {
    let tx = conn.transaction()?;
    tx.execute_batch(migration.sql)?;
    if migration.rebuild {
        let violation: Option<(String, String)> =
            tx.query_row("PRAGMA foreign_key_check", [], |row| Ok((row.get(0)?, row.get(2)?))).optional()?;
        if let Some((table, parent)) = violation {
            return Err(AppError::Invalid(format!("Migration {version} left a broken reference from {table} to {parent}")));
        }
    }
    if version == latest_version() {
        crate::sync::install_triggers(&tx)?;
    }
    tx.pragma_update(None, "user_version", version)?;
    tx.commit()?;
    Ok(())
}

pub fn latest_version() -> i64 {
    MIGRATIONS.len() as i64
}
