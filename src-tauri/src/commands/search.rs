use crate::commands::documents::{DOC_SELECT, row_to_document};
use crate::error::{AppError, AppResult};
use crate::models::Document;
use crate::state::AppState;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::collections::HashSet;
use tauri::State;

/// Snippet markers. The frontend splits on these instead of rendering HTML,
/// so document text can never inject markup.
const MARK_START: &str = "\u{1}";
const MARK_END: &str = "\u{2}";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentHit {
    pub document_id: String,
    pub document_title: String,
    pub format: String,
    pub locator: String,
    pub label: Option<String>,
    pub snippet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightHit {
    pub id: String,
    pub document_id: String,
    pub document_title: String,
    pub locator: String,
    pub label: Option<String>,
    pub color: String,
    pub snippet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteHit {
    pub id: String,
    pub title: String,
    pub document_title: Option<String>,
    pub snippet: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub documents: Vec<Document>,
    pub content: Vec<ContentHit>,
    pub highlights: Vec<HighlightHit>,
    pub notes: Vec<NoteHit>,
}

/// Turn free text into a safe FTS5 query: every token is quoted and prefix-matched.
pub fn fts_query(input: &str) -> Option<String> {
    let tokens: Vec<String> = input
        .split(|c: char| c.is_whitespace() || "\"'()*:^{}[],;!?".contains(c))
        .map(|t| t.trim_matches(|c: char| c == '-' || c == '+' || c == '.'))
        .filter(|t| !t.is_empty())
        .take(12)
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();
    (!tokens.is_empty()).then(|| tokens.join(" "))
}

#[cfg(test)]
pub fn search_inner(conn: &Connection, query: &str, limit: i64) -> AppResult<SearchResults> {
    search_filtered(conn, query, limit, None)
}

pub(crate) fn search_filtered(conn: &Connection, query: &str, limit: i64, ids: Option<Vec<String>>) -> AppResult<SearchResults> {
    let scope = ids.map(|ids| serde_json::to_string(&ids)).transpose()?;
    let empty = SearchResults { documents: vec![], content: vec![], highlights: vec![], notes: vec![] };
    let Some(q) = fts_query(query) else { return Ok(empty) };
    let like = format!("%{}%", query.trim().replace(['%', '_'], ""));

    // Documents: metadata FTS + tag / collection name matches.
    let documents = conn
        .prepare(&format!(
            "{DOC_SELECT} WHERE d.id IN (
                SELECT id FROM documents_fts WHERE documents_fts MATCH ?1
                UNION SELECT dt.document_id FROM document_tags dt JOIN tags t ON t.id = dt.tag_id WHERE t.name LIKE ?2
                UNION SELECT dc.document_id FROM document_collections dc JOIN collections c ON c.id = dc.collection_id WHERE c.name LIKE ?2
            ) AND (?4 IS NULL OR d.id IN (SELECT value FROM json_each(?4))) ORDER BY d.opened_at DESC NULLS LAST LIMIT ?3"
        ))?
        .query_map(params![q, like, limit, scope], row_to_document)?
        .collect::<Result<Vec<_>, _>>()?;

    let content = conn
        .prepare(&format!(
            "SELECT t.document_id, d.title, d.format, t.locator, t.label,
                snippet(doc_text, 3, '{MARK_START}', '{MARK_END}', '…', 18)
             FROM doc_text t JOIN documents d ON d.id = t.document_id
             WHERE doc_text MATCH ?1 AND (?3 IS NULL OR d.id IN (SELECT value FROM json_each(?3))) ORDER BY rank LIMIT ?2"
        ))?
        .query_map(params![q, limit * 2, scope], |r| {
            Ok(ContentHit {
                document_id: r.get(0)?,
                document_title: r.get(1)?,
                format: r.get(2)?,
                locator: r.get(3)?,
                label: r.get(4)?,
                snippet: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let highlights = conn
        .prepare(&format!(
            "SELECT h.id, h.document_id, d.title, h.locator, h.label, h.color,
                snippet(highlights_fts, -1, '{MARK_START}', '{MARK_END}', '…', 24)
             FROM highlights_fts f JOIN highlights h ON h.id = f.id JOIN documents d ON d.id = h.document_id
             WHERE highlights_fts MATCH ?1 AND (?3 IS NULL OR d.id IN (SELECT value FROM json_each(?3))) ORDER BY rank LIMIT ?2"
        ))?
        .query_map(params![q, limit, scope], |r| {
            Ok(HighlightHit {
                id: r.get(0)?,
                document_id: r.get(1)?,
                document_title: r.get(2)?,
                locator: r.get(3)?,
                label: r.get(4)?,
                color: r.get(5)?,
                snippet: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let notes = conn
        .prepare(&format!(
            "SELECT n.id, n.title, d.title, snippet(notes_fts, -1, '{MARK_START}', '{MARK_END}', '…', 20)
             FROM notes_fts f JOIN notes n ON n.id = f.id LEFT JOIN documents d ON d.id = n.document_id
             WHERE notes_fts MATCH ?1 AND (?3 IS NULL OR d.id IN (SELECT value FROM json_each(?3))) ORDER BY rank LIMIT ?2"
        ))?
        .query_map(params![q, limit, scope], |r| {
            Ok(NoteHit { id: r.get(0)?, title: r.get(1)?, document_title: r.get(2)?, snippet: r.get(3)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(SearchResults { documents, content, highlights, notes })
}

#[tauri::command]
pub fn search(state: State<AppState>, query: String, limit: Option<i64>, document_ids: Option<Vec<String>>) -> AppResult<SearchResults> {
    search_filtered(&state.db.conn(), &query, limit.unwrap_or(20).clamp(1, 200), document_ids)
}

/// Search inside one document (used by the reader's find bar for EPUB/text).
#[tauri::command]
pub fn search_in_document(state: State<AppState>, document_id: String, query: String) -> AppResult<Vec<ContentHit>> {
    let Some(q) = fts_query(&query) else { return Ok(vec![]) };
    let conn = state.db.conn();
    let v = conn
        .prepare(&format!(
            "SELECT t.document_id, d.title, d.format, t.locator, t.label,
                snippet(doc_text, 3, '{MARK_START}', '{MARK_END}', '…', 14)
             FROM doc_text t JOIN documents d ON d.id = t.document_id
             WHERE doc_text MATCH ?1 AND t.document_id = ?2 ORDER BY rank LIMIT 200"
        ))?
        .query_map(params![q, document_id], |r| {
            Ok(ContentHit {
                document_id: r.get(0)?,
                document_title: r.get(1)?,
                format: r.get(2)?,
                locator: r.get(3)?,
                label: r.get(4)?,
                snippet: r.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(v)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassageHit {
    pub document_id: String,
    pub document_title: String,
    pub format: String,
    pub locator: String,
    pub label: Option<String>,
    pub text: String,
    pub score: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentTextChunk {
    pub locator: String,
    pub label: Option<String>,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentTextSlice {
    pub chunks: Vec<DocumentTextChunk>,
    pub total_chunks: usize,
    pub total_words: usize,
    pub slice_words: usize,
    pub truncated: bool,
}

const MAX_PASSAGE_CHARS: usize = 8_000;
const MAX_SLICE_TOTAL_CHARS: usize = 120_000;
const MAX_SLICE_CHUNK_CHARS: usize = 12_000;

const ENGLISH_STOP_WORDS: &[&str] = &[
    "a",
    "about",
    "after",
    "all",
    "also",
    "an",
    "and",
    "any",
    "are",
    "as",
    "at",
    "be",
    "been",
    "being",
    "but",
    "by",
    "can",
    "could",
    "did",
    "do",
    "does",
    "explain",
    "find",
    "for",
    "from",
    "had",
    "has",
    "have",
    "he",
    "her",
    "him",
    "his",
    "how",
    "i",
    "if",
    "in",
    "into",
    "is",
    "it",
    "its",
    "just",
    "me",
    "might",
    "must",
    "my",
    "no",
    "not",
    "of",
    "on",
    "or",
    "our",
    "page",
    "pages",
    "section",
    "shall",
    "she",
    "should",
    "show",
    "so",
    "summarise",
    "summarize",
    "summary",
    "tell",
    "than",
    "that",
    "the",
    "their",
    "them",
    "these",
    "they",
    "this",
    "those",
    "to",
    "too",
    "very",
    "was",
    "we",
    "were",
    "what",
    "when",
    "where",
    "which",
    "who",
    "whom",
    "whose",
    "why",
    "will",
    "with",
    "would",
    "you",
    "your",
    "book",
    "chapter",
];

fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    match text.char_indices().nth(max_chars) {
        Some((idx, _)) => (text[..idx].to_string(), true),
        None => (text.to_string(), false),
    }
}

/// Turn a natural-language question into a safe OR-joined FTS5 query, dropping common English stop words.
pub(crate) fn fts_any_query(input: &str) -> Option<String> {
    let raw: Vec<String> = input
        .split(|c: char| c.is_whitespace() || "\"'()*:^{}[],;!?".contains(c))
        .map(|t| t.trim_matches(|c: char| c == '-' || c == '+' || c == '.'))
        .filter(|t| !t.is_empty())
        .map(|t| t.to_lowercase())
        .collect();
    if raw.is_empty() {
        return None;
    }

    let mut seen = HashSet::new();
    let mut content: Vec<String> = raw
        .iter()
        .filter(|t| !ENGLISH_STOP_WORDS.contains(&t.as_str()))
        .filter(|t| seen.insert((*t).clone()))
        .take(12)
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();

    if content.is_empty() {
        seen.clear();
        content = raw.into_iter().filter(|t| seen.insert(t.clone())).take(12).map(|t| format!("\"{}\"*", t.replace('"', ""))).collect();
    }

    (!content.is_empty()).then(|| content.join(" OR "))
}

pub(crate) fn search_passages_inner(conn: &Connection, query: &str, document_id: Option<&str>, limit: i64) -> AppResult<Vec<PassageHit>> {
    let Some(q) = fts_any_query(query) else { return Ok(vec![]) };
    let limit = limit.clamp(1, 30);
    let mut stmt = conn.prepare(
        "SELECT t.document_id, d.title, d.format, t.locator, t.label, t.text, bm25(doc_text) AS score
         FROM doc_text t JOIN documents d ON d.id = t.document_id
         WHERE doc_text MATCH ?1 AND (?2 IS NULL OR t.document_id = ?2)
         ORDER BY score ASC LIMIT ?3",
    )?;
    let hits = stmt
        .query_map(params![q, document_id, limit], |r| {
            let full: String = r.get(5)?;
            let (text, _) = truncate_chars(&full, MAX_PASSAGE_CHARS);
            Ok(PassageHit {
                document_id: r.get(0)?,
                document_title: r.get(1)?,
                format: r.get(2)?,
                locator: r.get(3)?,
                label: r.get(4)?,
                text,
                score: r.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(hits)
}

#[tauri::command]
pub fn search_passages(
    state: State<AppState>,
    query: String,
    document_id: Option<String>,
    limit: Option<i64>,
) -> AppResult<Vec<PassageHit>> {
    search_passages_inner(&state.db.conn(), &query, document_id.as_deref(), limit.unwrap_or(12))
}

fn parse_int_locator(loc: &str) -> Option<i64> {
    let head = loc.split(['@', '#', ':']).next().unwrap_or(loc).trim();
    head.parse::<i64>().ok()
}

fn parse_text_offset(loc: &str) -> Option<i64> {
    let trimmed = loc.trim().strip_prefix('c').unwrap_or(loc.trim());
    trimmed.parse::<i64>().ok().filter(|&offset| offset >= 0)
}

fn parse_docx_para(loc: &str) -> Option<i64> {
    let head = loc.trim().split('@').next().unwrap_or("");
    head.strip_prefix('p')?.parse::<i64>().ok().filter(|&paragraph| paragraph >= 0)
}

fn strip_fragment(loc: &str) -> &str {
    loc.split('#').next().unwrap_or(loc).trim()
}

fn resolve_epub_index(chunks: &[DocumentTextChunk], spine_len: Option<usize>, locator: &str) -> Option<usize> {
    if chunks.is_empty() {
        return None;
    }
    if let Some(step) = locator
        .strip_prefix("epubcfi(/")
        .and_then(|cfi| cfi.split_once('!'))
        .and_then(|(base, _)| base.split_once('/'))
        .and_then(|(_, step)| step.split('[').next())
        .and_then(|step| step.parse::<usize>().ok())
        .filter(|step| *step >= 2 && *step % 2 == 0)
    {
        // Empty or image-only spine items have no index row. A CFI ordinal
        // only maps directly when every spine item contributed a row.
        let index = step / 2 - 1;
        return (spine_len == Some(chunks.len()) && index < chunks.len()).then_some(index);
    }
    let target = strip_fragment(locator);
    if target.is_empty() {
        return None;
    }
    let mut matches = chunks.iter().enumerate().filter(|(_, c)| {
        let cand = strip_fragment(&c.locator);
        cand == target || cand.ends_with(&format!("/{target}")) || target.ends_with(&format!("/{cand}"))
    });
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

// An unresolvable boundary must never turn a scoped request into a whole-book query.
fn boundary<T>(locator: Option<&str>, parse: impl FnOnce(&str) -> Option<T>) -> AppResult<Option<T>> {
    locator.map(|loc| parse(loc).ok_or_else(|| AppError::Invalid("Cannot match the reading position to indexed text".into()))).transpose()
}

fn truncate_utf16(text: &mut String, limit: usize) {
    let mut units = 0;
    for (i, ch) in text.char_indices() {
        units += ch.len_utf16();
        if units > limit {
            text.truncate(i);
            break;
        }
    }
}

fn slice_interval_indices(starts: &[i64], from: Option<i64>, to: Option<i64>) -> (usize, usize) {
    let n = starts.len();
    if n == 0 {
        return (0, 0);
    }
    let start_idx = match from {
        Some(f) => {
            // Find the last chunk whose start offset is <= f.
            starts.iter().rposition(|&s| s <= f).unwrap_or(0)
        }
        None => 0,
    };
    let end_idx = match to {
        Some(t) => {
            if let Some(f) = from {
                if t <= f { (start_idx + 1).min(n) } else { starts.iter().position(|&s| s >= t).unwrap_or(n).max((start_idx + 1).min(n)) }
            } else {
                // Only `to` given (recap so far): include the chunk containing `t`.
                starts.iter().rposition(|&s| s <= t).map(|i| (i + 1).min(n)).unwrap_or(1)
            }
        }
        None => n,
    };
    (start_idx.min(n), end_idx.min(n))
}

pub(crate) fn get_document_text_inner(
    conn: &Connection,
    document_id: &str,
    from_locator: Option<&str>,
    to_locator: Option<&str>,
    sample: bool,
    max_chunks: usize,
) -> AppResult<DocumentTextSlice> {
    let (format, page_count): (String, Option<i64>) = conn
        .query_row("SELECT format, page_count FROM documents WHERE id = ?1", [document_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| AppError::NotFound("Document not found".into()))?;

    let numeric_pages = matches!(format.as_str(), "pdf" | "cbz" | "pptx");
    let sql = if numeric_pages {
        "SELECT locator, label, text FROM doc_text WHERE document_id = ?1 ORDER BY CAST(locator AS INTEGER), rowid"
    } else {
        "SELECT locator, label, text FROM doc_text WHERE document_id = ?1 ORDER BY rowid"
    };

    let all: Vec<DocumentTextChunk> = conn
        .prepare(sql)?
        .query_map([document_id], |r| Ok(DocumentTextChunk { locator: r.get(0)?, label: r.get(1)?, text: r.get(2)? }))?
        .collect::<Result<Vec<_>, _>>()?;

    let total_chunks = all.len();
    let total_words: usize = all.iter().map(|c| c.text.split_whitespace().count()).sum();

    if all.is_empty() {
        return Ok(DocumentTextSlice { chunks: vec![], total_chunks: 0, total_words: 0, slice_words: 0, truncated: false });
    }

    let range: Vec<DocumentTextChunk> = if from_locator.is_none() && to_locator.is_none() {
        all
    } else if numeric_pages {
        // Only a half-open chapter range can end one page beyond the book.
        let page = |loc: &str, exclusive: bool| {
            parse_int_locator(loc).filter(|&p| p >= 1 && page_count.is_none_or(|count| p <= count.saturating_add(i64::from(exclusive))))
        };
        let from = boundary(from_locator, |loc| page(loc, false))?;
        let to = boundary(to_locator, |loc| page(loc, from.is_some()))?;
        // Without metadata, a stale saved page beyond the index would expose every page in a recap.
        if let (None, Some(end), None) = (from, to, page_count)
            && !all.iter().rev().any(|chunk| parse_int_locator(&chunk.locator).is_some_and(|p| p >= end))
        {
            return Err(AppError::Invalid("Cannot match the reading position to indexed text".into()));
        }
        all.into_iter()
            .filter(|c| {
                let Some(p) = parse_int_locator(&c.locator) else { return false };
                match (from, to) {
                    (Some(f), Some(t)) if t <= f => p == f,
                    (Some(f), Some(t)) => p >= f && p < t,
                    (Some(f), None) => p >= f,
                    (None, Some(t)) => p <= t,
                    (None, None) => true,
                }
            })
            .collect()
    } else if matches!(format.as_str(), "txt" | "md") {
        let starts: Vec<i64> = all.iter().map(|c| parse_text_offset(&c.locator).unwrap_or(0)).collect();
        let from = boundary(from_locator, parse_text_offset)?;
        let to = boundary(to_locator, |loc| {
            let last = total_chunks - 1;
            parse_text_offset(loc)
                .filter(|&offset| from.is_some() || offset <= starts[last].saturating_add(all[last].text.encode_utf16().count() as i64))
        })?;
        let (s, e) = slice_interval_indices(&starts, from, to);
        let mut chunks: Vec<_> = all.into_iter().skip(s).take(e.saturating_sub(s)).collect();
        if let (None, Some(offset), Some(last)) = (from, to, chunks.last_mut()) {
            // A recap ends at the reader's UTF-16 caret, even inside a long indexed line.
            truncate_utf16(&mut last.text, (offset - starts[e - 1]).max(0) as usize);
            if last.text.trim().is_empty() {
                chunks.pop();
            }
        }
        chunks
    } else if format == "docx" {
        let starts: Vec<i64> = all.iter().map(|c| parse_docx_para(&c.locator).unwrap_or(0)).collect();
        let from = boundary(from_locator, parse_docx_para)?;
        let to = boundary(to_locator, parse_docx_para)?;
        let (s, mut e) = slice_interval_indices(&starts, from, to);
        // Word groups paragraphs and skips blank ones. Only earlier groups
        // are known to end before the active paragraph.
        if from.is_none() && to.is_some() {
            e = e.saturating_sub(1);
        }
        all.into_iter().skip(s).take(e.saturating_sub(s)).collect()
    } else {
        // EPUB spine order
        let n = all.len();
        let spine_len = page_count.and_then(|count| usize::try_from(count).ok());
        let section = |loc: &str| resolve_epub_index(&all, spine_len, loc);
        let from_idx = boundary(from_locator, section)?;
        let to_idx = boundary(to_locator, section)?;
        let (s, e) = match (from_idx, to_idx) {
            (Some(f), Some(t)) if t <= f => (f, (f + 1).min(n)),
            (Some(f), Some(t)) => (f, t.min(n)),
            (Some(f), None) => (f, n),
            // The active section can contain unread pages.
            (None, Some(t)) => (0, t),
            (None, None) => (0, n),
        };
        all.into_iter().skip(s).take(e.saturating_sub(s)).collect()
    };

    let slice_words: usize = range.iter().map(|c| c.text.split_whitespace().count()).sum();
    let cap = max_chunks.clamp(1, 60);
    let mut truncated = false;

    let selected: Vec<DocumentTextChunk> = if range.len() > cap {
        truncated = true;
        if sample {
            let len = range.len();
            let mut indices = Vec::with_capacity(cap);
            for i in 0..cap {
                let idx = if cap == 1 { 0 } else { (i * (len - 1)) / (cap - 1) };
                if indices.last().copied() != Some(idx) {
                    indices.push(idx);
                }
            }
            let mut picked = Vec::with_capacity(indices.len());
            let mut by_idx: Vec<Option<DocumentTextChunk>> = range.into_iter().map(Some).collect();
            for idx in indices {
                if let Some(chunk) = by_idx[idx].take() {
                    picked.push(chunk);
                }
            }
            picked
        } else {
            range.into_iter().take(cap).collect()
        }
    } else {
        range
    };

    let mut remaining_chars = MAX_SLICE_TOTAL_CHARS;
    let mut chunks = Vec::with_capacity(selected.len());
    for chunk in selected {
        if remaining_chars == 0 {
            truncated = true;
            break;
        }
        let allowed = remaining_chars.min(MAX_SLICE_CHUNK_CHARS);
        let (text, cut) = truncate_chars(&chunk.text, allowed);
        if cut {
            truncated = true;
        }
        remaining_chars = remaining_chars.saturating_sub(text.chars().count());
        chunks.push(DocumentTextChunk { locator: chunk.locator, label: chunk.label, text });
    }

    Ok(DocumentTextSlice { chunks, total_chunks, total_words, slice_words, truncated })
}

#[tauri::command]
pub fn get_document_text(
    state: State<AppState>,
    document_id: String,
    from_locator: Option<String>,
    to_locator: Option<String>,
    sample: Option<bool>,
    max_chunks: Option<usize>,
) -> AppResult<DocumentTextSlice> {
    get_document_text_inner(
        &state.db.conn(),
        &document_id,
        from_locator.as_deref(),
        to_locator.as_deref(),
        sample.unwrap_or(false),
        max_chunks.unwrap_or(32),
    )
}

#[cfg(test)]
mod tests {
    use super::{fts_any_query, fts_query, truncate_chars};
    #[test]
    fn sanitises_queries() {
        assert_eq!(fts_query("hello world").as_deref(), Some("\"hello\"* \"world\"*"));
        assert_eq!(fts_query("\"x\" OR (y)").as_deref(), Some("\"x\"* \"OR\"* \"y\"*"));
        assert_eq!(fts_query("  ** "), None);
    }

    #[test]
    fn fts_any_strips_stop_words_and_falls_back() {
        assert_eq!(
            fts_any_query("Why did the old man go out so far?").as_deref(),
            Some("\"old\"* OR \"man\"* OR \"go\"* OR \"out\"* OR \"far\"*")
        );
        assert_eq!(fts_any_query("the of and").as_deref(), Some("\"the\"* OR \"of\"* OR \"and\"*"));
        assert_eq!(fts_any_query("whale whale Whale!").as_deref(), Some("\"whale\"*"));
        assert_eq!(fts_any_query("  ?! ").as_deref(), None);
    }

    #[test]
    fn truncates_on_utf8_boundaries() {
        let (out, cut) = truncate_chars("héllo 🌍 world", 7);
        assert!(cut);
        assert_eq!(out, "héllo 🌍");
        let (full, cut2) = truncate_chars("short", 10);
        assert!(!cut2);
        assert_eq!(full, "short");
    }
}
