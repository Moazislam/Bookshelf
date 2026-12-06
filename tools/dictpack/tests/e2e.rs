//! End to end: build packs from `fixtures/sample.jsonl`, then look words up the way SCHEMA.md
//! tells the app to (normalizer keys -> ranked SQL -> German compound fallback).

#[path = "../../../src-tauri/src/dictionary/normalize.rs"]
#[allow(dead_code)]
mod normalize;

use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use flate2::read::GzDecoder;
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/sample.jsonl");

#[derive(Debug, Clone)]
struct Hit {
    entry_id: i64,
    headword: String,
    title: String,
    score: i64,
}

/// Builds the packs once and unpacks them; returns the output directory.
fn packs() -> &'static Path {
    static OUT: OnceLock<PathBuf> = OnceLock::new();
    OUT.get_or_init(|| {
        let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join("dictpack-e2e");
        let _ = fs::remove_dir_all(&out);
        let status = Command::new(env!("CARGO_BIN_EXE_dictpack"))
            .args(["--input", FIXTURE, "--out"])
            .arg(&out)
            .args(["--langs", "en,de,fr,ar", "--limit-mb", "1", "--source-url", "fixture://sample.jsonl"])
            .env("SOURCE_DATE_EPOCH", "1765000000")
            .status()
            .expect("run dictpack");
        assert!(status.success(), "dictpack failed");
        for lang in ["en", "de", "fr", "ar"] {
            let mut gz = GzDecoder::new(File::open(out.join(format!("dict-{lang}-v1.sqlite.gz"))).unwrap());
            let mut db = File::create(out.join(format!("{lang}.sqlite"))).unwrap();
            io::copy(&mut gz, &mut db).unwrap();
        }
        out
    })
}

fn open(lang: &str) -> Connection {
    Connection::open_with_flags(packs().join(format!("{lang}.sqlite")), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
}

/// The lookup query from SCHEMA.md.
fn query(conn: &Connection, keys: &[(String, normalize::Rank)]) -> Vec<Hit> {
    if keys.is_empty() {
        return Vec::new();
    }
    let values = (0..keys.len()).map(|i| format!("(?{}, ?{})", 2 * i + 1, 2 * i + 2)).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "WITH q(key, qrank) AS (VALUES {values}),
         best AS (
           SELECT l.entry_id, MIN((q.qrank * 4 + l.rank) * 4 + l.kind) AS score
           FROM q JOIN lookup AS l ON l.key = q.key
           GROUP BY l.entry_id
         )
         SELECT e.id, e.headword, COALESCE(s.title, e.headword), best.score
         FROM best
         JOIN entry AS e ON e.id = best.entry_id
         LEFT JOIN source AS s ON s.id = e.source_id
         ORDER BY best.score, e.id
         LIMIT 20"
    );
    let mut params: Vec<rusqlite::types::Value> = Vec::new();
    for (key, rank) in keys {
        params.push(key.clone().into());
        params.push(i64::from(*rank).into());
    }
    let mut stmt = conn.prepare(&sql).unwrap();
    stmt.query_map(rusqlite::params_from_iter(params), |r| {
        Ok(Hit { entry_id: r.get(0)?, headword: r.get(1)?, title: r.get(2)?, score: r.get(3)? })
    })
    .unwrap()
    .collect::<Result<_, _>>()
    .unwrap()
}

/// Full app-side lookup: ranked keys, then (German only) compound splitting.
fn lookup(lang: &str, token: &str) -> Vec<Hit> {
    let conn = open(lang);
    let hits = query(&conn, &normalize::lookup_keys(lang, token));
    if !hits.is_empty() || lang != "de" {
        return hits;
    }
    let known = |part: &str| {
        conn.query_row("SELECT EXISTS(SELECT 1 FROM lookup WHERE key = ?1)", [part], |r| r.get::<_, bool>(0)).unwrap()
    };
    let Some(parts) = normalize::split_compound(token, known) else { return Vec::new() };
    parts.iter().flat_map(|part| query(&conn, &normalize::lookup_keys(lang, part)).into_iter().take(1)).collect()
}

fn headwords(hits: &[Hit]) -> Vec<&str> {
    hits.iter().map(|h| h.headword.as_str()).collect()
}

fn glosses(lang: &str, entry_id: i64) -> Vec<String> {
    let conn = open(lang);
    let mut stmt = conn.prepare("SELECT gloss FROM sense WHERE entry_id = ?1 ORDER BY ordinal").unwrap();
    stmt.query_map([entry_id], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
}

fn sha256_file(path: &Path) -> String {
    let mut bytes = Vec::new();
    File::open(path).unwrap().read_to_end(&mut bytes).unwrap();
    Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn english_forms_resolve_to_lemmas() {
    let hits = lookup("en", "houses");
    assert_eq!(headwords(&hits), ["house", "house"], "noun and verb lemmas");
    // Sentence-initial capital and trailing punctuation.
    assert_eq!(headwords(&lookup("en", "Houses,"))[0], "house");
    // Alt-of: color points at colour; colors -> color -> colour is followed one hop.
    assert_eq!(headwords(&lookup("en", "color")), ["colour"]);
    assert_eq!(headwords(&lookup("en", "colors")), ["colour"]);
    assert_eq!(headwords(&lookup("en", "cafe")), ["café"]);
    assert_eq!(headwords(&lookup("en", "house's"))[0], "house");
}

#[test]
fn english_glosses_are_trimmed_to_three_without_examples() {
    let house = &lookup("en", "house")[0];
    let g = glosses("en", house.entry_id);
    assert_eq!(g, [
        "A structure built or serving as an abode of human beings.",
        "A dwelling for a single family.",
        "The people who live in a house; a household.",
    ]);
    let conn = open("en");
    let ipa: Option<String> = conn.query_row("SELECT ipa FROM entry WHERE id = ?1", [house.entry_id], |r| r.get(0)).unwrap();
    assert_eq!(ipa.as_deref(), Some("/haʊs/"));
    // Pure form-of and alt-of records do not become entries; phrases, affixes and other languages are dropped.
    let headwords: Vec<String> =
        conn.prepare("SELECT headword FROM entry ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(headwords, ["house", "house", "colour", "café"]);
    assert!(lookup("en", "casa").is_empty());
}

#[test]
fn german_exact_forms_and_aliases() {
    assert_eq!(headwords(&lookup("de", "Häuser"))[0], "Haus");
    assert_eq!(headwords(&lookup("de", "häuser"))[0], "Haus");
    assert_eq!(headwords(&lookup("de", "Haeuser"))[0], "Haus");
    // Maße and Masse each keep their own result first.
    assert_eq!(headwords(&lookup("de", "Maße")), ["Maß", "Masse"]);
    assert_eq!(headwords(&lookup("de", "Masse")), ["Masse", "Maß"]);
}

#[test]
fn german_compound_falls_back_to_parts() {
    assert_eq!(headwords(&lookup("de", "Bahnhofsuhr")), ["Bahnhof", "Uhr"]);
    assert_eq!(headwords(&lookup("de", "Bahnhofsuhren")), ["Bahnhof", "Uhr"]);
}

#[test]
fn french_elision_and_accents() {
    assert_eq!(headwords(&lookup("fr", "l'eau")), ["eau"]);
    assert_eq!(headwords(&lookup("fr", "L’eau")), ["eau"]);
    assert_eq!(headwords(&lookup("fr", "d'eaux")), ["eau"]);
    assert_eq!(headwords(&lookup("fr", "aujourd’hui")), ["aujourd'hui"]);
    assert_eq!(headwords(&lookup("fr", "qu'il")), ["il"]);
    assert_eq!(headwords(&lookup("fr", "l'homme")), ["homme"]);
    // Exact first; then the folded key, where plain "cote" is an exact entry and "côte" an alias.
    assert_eq!(headwords(&lookup("fr", "côté")), ["côté", "cote", "côte"]);
    assert_eq!(headwords(&lookup("fr", "cote")), ["cote", "côte", "côté"]);
    let title = &lookup("fr", "aujourd'hui")[0].title;
    assert_eq!(title, "aujourd'hui");
}

#[test]
fn arabic_clitics_harakat_and_hamza() {
    let hits = lookup("ar", "والكتاب");
    assert_eq!(hits[0].title, "كتاب");
    assert_eq!(hits[0].headword, "كِتَاب", "display headword is the vocalised canonical form");
    assert_eq!(lookup("ar", "كِتَابٌ")[0].title, "كتاب");
    assert_eq!(lookup("ar", "وَالْكِتَابِ")[0].title, "كتاب");
    // Exact vowelled form of the plural, and the bare skeleton (book plural vs. verb "to write").
    assert_eq!(lookup("ar", "كُتُب")[0].title, "كتاب");
    let bare: Vec<String> = lookup("ar", "كتب").into_iter().map(|h| h.title).collect();
    assert_eq!(bare, ["كتب", "كتاب"]);
    assert_eq!(lookup("ar", "أكل")[0].title, "أكل");
    let alias = lookup("ar", "اكل");
    assert_eq!(alias[0].title, "أكل");
    assert!(alias[0].score > 0, "alias hits rank below exact hits");
    // fa- + the vowelled non-past form يَأْكُلُ listed under أكل.
    assert_eq!(lookup("ar", "فيأكل")[0].title, "أكل");
    assert!(lookup("ar", "يكتاب").is_empty(), "ya- is not a proclitic");
}

#[test]
fn manifest_and_meta_describe_the_packs() {
    let out = packs();
    let manifest: serde_json::Value = serde_json::from_str(&fs::read_to_string(out.join("manifest.json")).unwrap()).unwrap();
    let source_sha = manifest["source"]["sha256"].as_str().unwrap();
    assert_eq!(source_sha, sha256_file(Path::new(FIXTURE)));
    assert_eq!(manifest["build_date"], "2025-12-06");
    let packs = manifest["packs"].as_array().unwrap();
    assert_eq!(packs.len(), 4);
    for pack in packs {
        let lang = pack["lang"].as_str().unwrap();
        assert_eq!(pack["gloss_lang"], "en");
        assert_eq!(pack["schema_version"], 1);
        assert_eq!(pack["normalize_version"], normalize::NORMALIZE_VERSION);
        assert_eq!(pack["id"], format!("wiktionary-{lang}-en"));
        let gz = out.join(pack["file"].as_str().unwrap());
        assert_eq!(pack["compressed_sha256"].as_str().unwrap(), sha256_file(&gz));
        assert_eq!(pack["compressed_bytes"].as_u64().unwrap(), fs::metadata(&gz).unwrap().len());
        let db = out.join(format!("{lang}.sqlite"));
        assert_eq!(pack["installed_sha256"].as_str().unwrap(), sha256_file(&db));
        assert_eq!(pack["installed_bytes"].as_u64().unwrap(), fs::metadata(&db).unwrap().len());

        let conn = open(lang);
        let meta = |key: &str| -> String {
            conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).unwrap()
        };
        assert_eq!(meta("license"), "CC BY-SA 4.0");
        assert!(meta("credit").starts_with("From English Wiktionary contributors"));
        assert_eq!(meta("source"), format!("fixture://sample.jsonl sha256:{source_sha}"));
        assert_eq!(meta("build_date"), "2025-12-06");
        assert_eq!(meta("lang"), lang);
        assert_eq!(meta("normalize_version"), normalize::NORMALIZE_VERSION.to_string());
        let entries: i64 = conn.query_row("SELECT COUNT(*) FROM entry", [], |r| r.get(0)).unwrap();
        assert_eq!(pack["entry_count"].as_i64().unwrap(), entries);
        assert_eq!(meta("entry_count"), entries.to_string());
        let user_version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(user_version, 1);
        let staging: i64 =
            conn.query_row("SELECT COUNT(*) FROM sqlite_schema WHERE name LIKE 'stage%'", [], |r| r.get(0)).unwrap();
        assert_eq!(staging, 0);
    }
    let section: String =
        open("de").query_row("SELECT value FROM meta WHERE key = 'wiktionary_section'", [], |r| r.get(0)).unwrap();
    assert_eq!(section, "German");
}

#[test]
fn truncated_gzip_needs_allow_truncated() {
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("dictpack-truncated");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    io::Write::write_all(&mut encoder, &fs::read(FIXTURE).unwrap()).unwrap();
    let gz = encoder.finish().unwrap();
    let partial = dir.join("partial.jsonl.gz");
    fs::write(&partial, &gz[..gz.len() * 2 / 3]).unwrap();

    let run = |extra: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_dictpack"))
            .args(["--input"])
            .arg(&partial)
            .args(["--gz", "--out"])
            .arg(dir.join("out"))
            .args(extra)
            .output()
            .unwrap()
    };
    let strict = run(&[]);
    assert!(!strict.status.success(), "a truncated download must fail by default");
    let lenient = run(&["--allow-truncated"]);
    assert!(lenient.status.success(), "{}", String::from_utf8_lossy(&lenient.stderr));
    assert!(String::from_utf8_lossy(&lenient.stderr).contains("warning: input ended with a read error"));
    let manifest = fs::read_to_string(dir.join("out/manifest.json")).unwrap();
    assert!(manifest.contains("\"truncated\": true"));
}
