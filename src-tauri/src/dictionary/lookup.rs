//! Offline dictionary lookup against one installed pack. The procedure is the one in
//! `tools/dictpack/SCHEMA.md`: normaliser keys, one ranked SQL query, and for German a compound
//! fallback. Pure functions over a `Connection`, so tests can run them on fixture packs.

use super::normalize::{self, NORMALIZE_VERSION};
use crate::error::{AppError, AppResult};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use rusqlite::{Connection, OpenFlags, params_from_iter, types::Value};
use serde::Serialize;
use std::path::Path;

/// The pack schema version this build understands (`PRAGMA user_version`).
pub const SCHEMA_VERSION: i64 = 1;
const MAX_SENSES: usize = 3;
const MAX_ENTRIES: usize = 5;
/// Everything but unreserved characters, as for a URL path segment.
const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub headword: String,
    pub pos: String,
    pub ipa: Option<String>,
    /// At most three glosses, in Wiktionary order.
    pub senses: Vec<String>,
    pub wiktionary_url: String,
    /// For a German compound fallback: the part of the word this entry explains, as split (it can
    /// still carry a linking `s`).
    pub part: Option<String>,
}

/// Opens a pack read-only and refuses versions this build does not support.
pub fn open_pack(path: &Path) -> AppResult<Connection> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let user_version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if user_version != SCHEMA_VERSION {
        return Err(AppError::Invalid(format!(
            "This dictionary uses format {user_version}, but this version of BookShelf reads format {SCHEMA_VERSION}. Update the app or download the dictionary again."
        )));
    }
    let normalize_version: Option<String> =
        conn.query_row("SELECT value FROM meta WHERE key = 'normalize_version'", [], |r| r.get(0)).ok();
    if normalize_version.as_deref() != Some(&NORMALIZE_VERSION.to_string()) {
        return Err(AppError::Invalid(format!(
            "This dictionary was built with word rules version {}, but this version of BookShelf uses version {NORMALIZE_VERSION}. Update the app or download the dictionary again.",
            normalize_version.as_deref().unwrap_or("unknown")
        )));
    }
    Ok(conn)
}

struct Hit {
    id: i64,
    headword: String,
    pos: String,
    ipa: Option<String>,
    title: String,
}

fn query(conn: &Connection, keys: &[(String, normalize::Rank)]) -> AppResult<Vec<Hit>> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let values = (0..keys.len()).map(|i| format!("(?{}, ?{})", 2 * i + 1, 2 * i + 2)).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "WITH q(key, qrank) AS (VALUES {values}),
         best AS (
           SELECT l.entry_id, MIN((q.qrank * 4 + l.rank) * 4 + l.kind) AS score
           FROM q JOIN lookup AS l ON l.key = q.key
           GROUP BY l.entry_id
         )
         SELECT e.id, e.headword, e.pos, e.ipa, COALESCE(s.title, e.headword)
         FROM best
         JOIN entry AS e ON e.id = best.entry_id
         LEFT JOIN source AS s ON s.id = e.source_id
         ORDER BY best.score, e.id
         LIMIT 20"
    );
    let mut params: Vec<Value> = Vec::with_capacity(keys.len() * 2);
    for (key, rank) in keys {
        params.push(key.clone().into());
        params.push(i64::from(*rank).into());
    }
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |r| {
        Ok(Hit { id: r.get(0)?, headword: r.get(1)?, pos: r.get(2)?, ipa: r.get(3)?, title: r.get(4)? })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn wiktionary_url(title: &str, section: &str) -> String {
    let title = title.replace(' ', "_");
    format!("https://en.wiktionary.org/wiki/{}#{section}", utf8_percent_encode(&title, PATH_SEGMENT))
}

fn to_entries(conn: &Connection, hits: Vec<Hit>, section: &str, part: Option<&str>) -> AppResult<Vec<Entry>> {
    let mut stmt = conn.prepare_cached("SELECT gloss FROM sense WHERE entry_id = ?1 ORDER BY ordinal LIMIT ?2")?;
    hits.into_iter()
        .map(|hit| {
            let senses = stmt
                .query_map(rusqlite::params![hit.id, MAX_SENSES as i64], |r| r.get::<_, String>(0))?
                .collect::<Result<_, _>>()?;
            Ok(Entry {
                wiktionary_url: wiktionary_url(&hit.title, section),
                headword: hit.headword,
                pos: hit.pos,
                ipa: hit.ipa,
                senses,
                part: part.map(str::to_owned),
            })
        })
        .collect()
}

/// Looks `word` up in the pack for `lang`. An empty result means the word is not in the pack.
pub fn lookup(conn: &Connection, lang: &str, word: &str) -> AppResult<Vec<Entry>> {
    let section: String = conn
        .query_row("SELECT value FROM meta WHERE key = 'wiktionary_section'", [], |r| r.get(0))
        .map_err(|_| AppError::Invalid("This dictionary is missing its Wiktionary section name.".into()))?;
    let mut hits = query(conn, &normalize::lookup_keys(lang, word))?;
    if !hits.is_empty() {
        hits.truncate(MAX_ENTRIES);
        return to_entries(conn, hits, &section, None);
    }
    if lang != "de" {
        return Ok(Vec::new());
    }
    let mut known = conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM lookup WHERE key = ?1)")?;
    let Some(parts) = normalize::split_compound(word, |part| known.query_row([part], |r| r.get::<_, bool>(0)).unwrap_or(false))
    else {
        return Ok(Vec::new());
    };
    let mut entries = Vec::new();
    for part in &parts {
        let mut hits = query(conn, &normalize::lookup_keys(lang, part))?;
        hits.truncate(1);
        entries.extend(to_entries(conn, hits, &section, Some(part))?);
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::GzDecoder;
    use std::io;

    // The fixture packs are the real builder's output for `tools/dictpack/fixtures/sample.jsonl`,
    // committed (about 1.5 KB each) so the app never depends on the builder. To regenerate after
    // changing the builder or `NORMALIZE_VERSION`, from `tools/dictpack`:
    //   SOURCE_DATE_EPOCH=1765000000 cargo run --release -- --input fixtures/sample.jsonl \
    //     --out ../../src-tauri/tests/fixtures --langs en,de,fr,ar --limit-mb 1 \
    //     --source-url fixture://sample.jsonl
    // and delete the `manifest.json` it also writes. A stale fixture fails `fixture_packs_open`.
    fn fixture(lang: &str) -> (tempfile::TempDir, Connection) {
        let gz = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/fixtures/dict-{lang}-v1.sqlite.gz"));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(format!("dict-{lang}-v1.sqlite"));
        io::copy(&mut GzDecoder::new(std::fs::File::open(gz).unwrap()), &mut std::fs::File::create(&path).unwrap()).unwrap();
        let conn = open_pack(&path).expect("fixture pack opens; regenerate it if the builder changed");
        (dir, conn)
    }

    fn headwords(entries: &[Entry]) -> Vec<&str> {
        entries.iter().map(|e| e.headword.as_str()).collect()
    }

    #[test]
    fn fixture_packs_open() {
        for lang in ["en", "de", "fr", "ar"] {
            fixture(lang);
        }
    }

    #[test]
    fn english_forms_and_alt_of() {
        let (_dir, conn) = fixture("en");
        let houses = lookup(&conn, "en", "houses").unwrap();
        assert_eq!(headwords(&houses), ["house", "house"]);
        assert_eq!(houses[0].ipa.as_deref(), Some("/haʊs/"));
        assert_eq!(houses[0].senses.len(), 3);
        assert_eq!(houses[0].wiktionary_url, "https://en.wiktionary.org/wiki/house#English");
        assert_eq!(headwords(&lookup(&conn, "en", "colour").unwrap()), ["colour"]);
        assert_eq!(headwords(&lookup(&conn, "en", "color").unwrap()), ["colour"]);
        assert_eq!(headwords(&lookup(&conn, "en", "colors").unwrap()), ["colour"]);
        assert!(lookup(&conn, "en", "zzzz").unwrap().is_empty());
        assert!(lookup(&conn, "en", "...").unwrap().is_empty());
    }

    #[test]
    fn german_forms_and_compound_fallback() {
        let (_dir, conn) = fixture("de");
        assert_eq!(headwords(&lookup(&conn, "de", "Häuser").unwrap())[0], "Haus");
        let compound = lookup(&conn, "de", "Bahnhofsuhr").unwrap();
        assert_eq!(headwords(&compound), ["Bahnhof", "Uhr"]);
        assert_eq!(compound[0].part.as_deref(), Some("bahnhofs"));
        assert!(lookup(&conn, "de", "Haus").unwrap()[0].part.is_none());
    }

    #[test]
    fn french_elision() {
        let (_dir, conn) = fixture("fr");
        assert_eq!(headwords(&lookup(&conn, "fr", "l'eau").unwrap()), ["eau"]);
        assert_eq!(headwords(&lookup(&conn, "fr", "L’eau").unwrap()), ["eau"]);
    }

    #[test]
    fn arabic_clitics_and_link() {
        let (_dir, conn) = fixture("ar");
        let hits = lookup(&conn, "ar", "والكتاب").unwrap();
        assert_eq!(hits[0].headword, "كِتَاب");
        assert_eq!(hits[0].wiktionary_url, "https://en.wiktionary.org/wiki/%D9%83%D8%AA%D8%A7%D8%A8#Arabic");
    }

    #[test]
    fn refuses_unsupported_versions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("p.sqlite");
        let make = |user_version: i64, normalize_version: &str| {
            let _ = std::fs::remove_file(&path);
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(&format!(
                "CREATE TABLE meta(key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) WITHOUT ROWID;
                 INSERT INTO meta VALUES ('normalize_version', '{normalize_version}');
                 PRAGMA user_version = {user_version};"
            ))
            .unwrap();
        };
        make(1, "1");
        assert!(open_pack(&path).is_ok());
        make(2, "1");
        assert!(open_pack(&path).unwrap_err().to_string().contains("format 2"));
        make(1, "99");
        assert!(open_pack(&path).unwrap_err().to_string().contains("version 99"));
    }

    #[test]
    fn wiktionary_url_encodes_titles() {
        assert_eq!(wiktionary_url("ice cream", "English"), "https://en.wiktionary.org/wiki/ice_cream#English");
        assert_eq!(wiktionary_url("aujourd'hui", "French"), "https://en.wiktionary.org/wiki/aujourd%27hui#French");
    }
}
