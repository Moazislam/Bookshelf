use super::*;

const MAX_SEQUENCE: i64 = (1 << 53) - 1;
const TEXT_LIMIT: usize = 1024 * 1024;
const LONG_TEXT_LIMIT: usize = 16 * TEXT_LIMIT;

fn identifier(s: &str) -> bool {
    !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
}

fn valid_key(spec: &Table, key: &str) -> bool {
    match spec.key {
        Key::Queue => key == "library.queue",
        Key::Link { .. } => key.split_once('|').is_some_and(|(a, b)| identifier(a) && identifier(b)),
        Key::Event => key.len() <= 512 && key.split('|').all(identifier),
        _ => identifier(key),
    }
}

enum Problem {
    Invalid,
    TooLarge,
}

fn text(v: &Value, limit: usize) -> Result<(), Problem> {
    let s = v.as_str().ok_or(Problem::Invalid)?;
    (s.len() <= limit).then_some(()).ok_or(Problem::TooLarge)
}

fn finite(v: &Value) -> bool {
    v.as_f64().is_some_and(f64::is_finite)
}

// Units have fixed slots, including explicit nulls for absent optional values.
fn check_value(tbl: &str, name: &str, v: &Value) -> Result<(), Problem> {
    if v.is_null() {
        let nullable = matches!(
            name,
            "author" | "description" | "publisher" | "published" | "language" | "opened_at" | "parent_id" | "comment" | "highlight_id"
        ) || (name == "document_id" && tbl == "notes")
            || (name == "label" && tbl == "highlights");
        return nullable.then_some(()).ok_or(Problem::Invalid);
    }
    let valid = match name {
        "document_id" | "parent_id" | "highlight_id" => v.as_str().is_some_and(identifier),
        "value" => {
            let queue = v.as_array().ok_or(Problem::Invalid)?;
            if queue.len() > 100_000 {
                return Err(Problem::TooLarge);
            }
            queue.iter().all(|k| k.as_str().is_some_and(identifier))
        }
        "content" => {
            let Some([hash, size, format, file, pages]) = v.as_array().map(Vec::as_slice) else { return Err(Problem::Invalid) };
            // The file name is for display only. Never use it to build a path.
            text(file, TEXT_LIMIT)?;
            hash.as_str().is_some_and(identifier)
                && size.is_i64()
                && matches!(format.as_str(), Some("pdf" | "epub" | "txt" | "md" | "cbz" | "docx" | "pptx"))
                && (pages.is_null() || pages.is_i64())
        }
        "position" => {
            let Some([p, locator, position, updated]) = v.as_array().map(Vec::as_slice) else { return Err(Problem::Invalid) };
            if locator.is_null() {
                finite(p) && position.is_null() && updated.is_null()
            } else {
                text(locator, TEXT_LIMIT)?;
                finite(p) && finite(position) && updated.is_i64()
            }
        }
        "status" => matches!(v.as_str(), Some("unread" | "reading" | "completed" | "on_hold" | "abandoned")),
        "sort_key" => finite(v),
        "pinned" | "favorite" | "sort_order" | "added_at" | "updated_at" | "created_at" | "opened_at" | "completed_at" | "started_at"
        | "ended_at" | "active_seconds" | "pages_read" => v.is_i64(),
        "anchor" | "body" | "text" | "comment" | "description" => return text(v, LONG_TEXT_LIMIT),
        _ => return text(v, TEXT_LIMIT),
    };
    valid.then_some(()).ok_or(Problem::Invalid)
}

fn check_row(row: &Row) -> Result<(), Problem> {
    let Some(spec) = table(&row.tbl) else { return Ok(()) };
    if !valid_key(spec, &row.key) || row.fields.len() != spec.fields.len() || row.immutable.len() != spec.immutable().len() {
        return Err(Problem::Invalid);
    }
    for f in spec.fields {
        let field = row.fields.get(f.name()).ok_or(Problem::Invalid)?;
        check_value(spec.name, f.name(), &field.value)?;
    }
    for &name in spec.immutable() {
        check_value(spec.name, name, row.immutable.get(name).ok_or(Problem::Invalid)?)?;
    }
    Ok(())
}

pub(super) fn check_export(row: &Row) -> AppResult<()> {
    check_row(row).map_err(|problem| {
        let item = match row.tbl.as_str() {
            "documents" => "A book",
            "collections" => "A collection",
            "tags" => "A tag",
            "highlights" => "A highlight",
            "notes" => "A note",
            "bookmarks" => "A bookmark",
            "reading_sessions" => "A reading session",
            "document_completions" => "A book completion",
            "settings" => "The reading queue",
            _ => "A library link",
        };
        AppError::Invalid(match problem {
            Problem::TooLarge => format!("{item} is too large to sync."),
            Problem::Invalid => format!("{item} contains invalid data and cannot sync."),
        })
    })
}

pub(super) fn check(delta: &Delta, device: &str) -> AppResult<i64> {
    let invalid = || AppError::Invalid("The other device sent invalid library data.".into());
    if delta.protocol != 1 {
        return Err(AppError::Invalid("The devices use different sync versions.".into()));
    }
    if device == delta.device_id {
        return Err(AppError::Invalid("This library cannot sync with itself.".into()));
    }
    if !identifier(&delta.device_id)
        || !identifier(&delta.epoch)
        || !(0..=MAX_SEQUENCE).contains(&delta.to_seq)
        || !(0..=delta.to_seq).contains(&delta.from_seq)
        || delta.rows.len().saturating_add(delta.tombstones.len()).saturating_add(delta.aliases.len()) > 1_000_000
    {
        return Err(invalid());
    }
    let mut clock = 0;
    let limit = now_ms() + 86_400_000;
    for s in delta.rows.iter().flat_map(Row::stamps).chain(delta.tombstones.iter().map(|t| &t.stamp)) {
        if s.clock > limit {
            return Err(AppError::Invalid("Check the date on the other device.".into()));
        }
        if s.clock < 0 || !(identifier(&s.origin) || (s.clock <= 1 && s.origin.is_empty())) {
            return Err(invalid());
        }
        clock = clock.max(s.clock);
    }
    for row in &delta.rows {
        check_row(row).map_err(|_| invalid())?;
    }
    for t in &delta.tombstones {
        if let Some(spec) = table(&t.tbl)
            && (!valid_key(spec, &t.key) || matches!(spec.key, Key::Queue | Key::Event))
        {
            return Err(invalid());
        }
    }
    for a in &delta.aliases {
        if table(&a.tbl).is_some()
            && (!matches!(a.tbl.as_str(), "documents" | "tags") || !identifier(&a.key) || !identifier(&a.alias_key) || a.key >= a.alias_key)
        {
            return Err(invalid());
        }
    }
    Ok(clock)
}
