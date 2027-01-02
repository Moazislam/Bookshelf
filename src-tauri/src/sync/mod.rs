#[cfg(windows)]
pub(crate) mod firewall;
pub(crate) mod merge;
pub(crate) mod net;
mod schema;
pub(crate) mod service;
#[cfg(test)]
mod tests;

use crate::error::{AppResult, new_id};
use rusqlite::{Connection, Transaction, params};

/// Keep mode changes inside the caller's transaction. Dropping the savepoint
/// on an error also restores user mode if the caller continues the transaction.
pub(crate) fn with_mode<T>(tx: &mut Transaction<'_>, mode: &str, write: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
    let scope = tx.savepoint()?;
    scope.execute("UPDATE sync_state SET mode = ?1", [mode])?;
    let result = write(&scope)?;
    scope.execute("UPDATE sync_state SET mode = 'user'", [])?;
    scope.commit()?;
    Ok(result)
}

// Include the generator as well as the field list without building SQL at startup.
fn fingerprint() -> String {
    blake3::hash(include_bytes!("schema.rs")).to_hex().to_string()
}

pub(crate) fn check_triggers(conn: &mut Connection) -> AppResult<()> {
    let (stored, missing_ids): (String, bool) =
        conn.query_row("SELECT trigger_fingerprint, device_id = '' OR epoch = '' FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if missing_ids {
        conn.execute(
            "UPDATE sync_state SET device_id = coalesce(nullif(device_id, ''), ?1), epoch = coalesce(nullif(epoch, ''), ?2)",
            params![new_id(), new_id()],
        )?;
    }
    if stored != fingerprint() {
        let tx = conn.transaction()?;
        install_triggers(&tx)?;
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn install_triggers(tx: &Transaction<'_>) -> AppResult<()> {
    // Drop obsolete triggers too, including those for fields removed from the spec.
    let names: Vec<String> = tx
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name GLOB 'sync_*'")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    for name in names {
        tx.execute(&format!("DROP TRIGGER \"{}\"", name.replace('"', "\"\"")), [])?;
    }
    tx.execute_batch(&schema::triggers())?;
    tx.execute("UPDATE sync_state SET trigger_fingerprint = ?1", [fingerprint()])?;
    Ok(())
}
