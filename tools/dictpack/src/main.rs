//! dictpack: builds BookShelf's offline dictionary packs from Kaikki's raw English Wiktionary
//! extract (wiktextract JSONL). One SQLite pack per headword language, all with English glosses.
//! The output format is specified in `SCHEMA.md`; keep the two in sync.
//!
//! Pass 1 streams the input once and writes entries, senses and staging rows into one build
//! database per language. Pass 2 resolves form-of/alt-of links to lemma entries inside each
//! database, folds the staged keys into `lookup`, then `VACUUM INTO` the final pack, checks it,
//! gzips it and records sizes and hashes in `manifest.json`. Memory stays bounded: everything
//! large lives in SQLite on disk.

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use flate2::Compression;
use flate2::read::MultiGzDecoder;
use flate2::write::GzEncoder;
use rusqlite::{Connection, params};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[path = "../../../src-tauri/src/dictionary/normalize.rs"]
#[allow(dead_code)]
mod normalize;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const SCHEMA_VERSION: u32 = 1;
const DEFAULT_SOURCE_URL: &str = "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz";
const LICENSE: &str = "CC BY-SA 4.0";
const CREDIT: &str = "From English Wiktionary contributors, extracted by Wiktextract via Kaikki. \
BookShelf selected and reformatted entries and generated lookup keys. Licensed under CC BY-SA 4.0.";
const GLOSS_LANG: &str = "en";
const LINK_FORMAT: &str = "https://en.wiktionary.org/wiki/{title}#{section}";

/// `lookup.kind` values (see SCHEMA.md).
const KIND_HEADWORD: i64 = 0;
const KIND_FORM: i64 = 1;
const KIND_ALT: i64 = 2;

/// Glosses longer than this many characters are cut at a word boundary and end with "…".
const MAX_GLOSS_CHARS: usize = 300;
/// Parts of speech a reader never taps as a whole word.
const SKIP_POS: &[&str] = &[
    "prefix", "suffix", "infix", "interfix", "circumfix", "affix", "character", "symbol", "punct",
    "romanization",
];
/// `forms[]` entries that are table metadata or transliterations, not spellings of the word.
/// `canonical` is handled separately (it becomes the display headword).
const SKIP_FORM_TAGS: &[&str] = &[
    "table-tags", "inflection-template", "class", "romanization", "transliteration", "canonical",
    "auxiliary",
];

const SCHEMA_SQL: &str = "
CREATE TABLE meta(
  key   TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE source(
  id    INTEGER PRIMARY KEY,
  title TEXT NOT NULL
);
CREATE TABLE entry(
  id        INTEGER PRIMARY KEY,
  headword  TEXT NOT NULL,
  pos       TEXT NOT NULL,
  ipa       TEXT,
  source_id INTEGER REFERENCES source(id)
);
CREATE TABLE sense(
  entry_id INTEGER NOT NULL REFERENCES entry(id),
  ordinal  INTEGER NOT NULL,
  gloss    TEXT NOT NULL,
  PRIMARY KEY(entry_id, ordinal)
) WITHOUT ROWID;
CREATE TABLE lookup(
  key      TEXT NOT NULL,
  entry_id INTEGER NOT NULL REFERENCES entry(id),
  kind     INTEGER NOT NULL CHECK(kind IN (0, 1, 2)),
  rank     INTEGER NOT NULL CHECK(rank IN (0, 1, 2)),
  PRIMARY KEY(key, entry_id, kind)
) WITHOUT ROWID;
";

/// Build-only tables, dropped before the pack is vacuumed.
const STAGING_SQL: &str = "
CREATE TABLE stage_lookup(key TEXT NOT NULL, entry_id INTEGER NOT NULL, kind INTEGER NOT NULL, rank INTEGER NOT NULL);
CREATE TABLE stage_head(key0 TEXT NOT NULL, key1 TEXT NOT NULL, pos TEXT NOT NULL, entry_id INTEGER NOT NULL);
CREATE TABLE stage_link(form TEXT NOT NULL, lemma TEXT NOT NULL, kind INTEGER NOT NULL, pos TEXT NOT NULL);
";

const USAGE: &str = "\
usage: dictpack --input <path|-> [--gz] --out <dir> [--langs en,de,fr,ar] [--max-glosses 3]
                [--limit-mb 80] [--skip-pos name,...] [--source-url <url>] [--allow-truncated]

  --input <path|->     wiktextract JSONL (one object per line); - reads stdin
  --gz                 input is gzip-compressed
  --out <dir>          output directory for dict-<lang>-v1.sqlite.gz and manifest.json
  --langs <list>       comma-separated lang_code values to build (default en,de,fr,ar)
  --max-glosses <n>    glosses kept per entry (default 3)
  --skip-pos <list>    extra parts of speech to drop (wiktextract pos values, e.g. name)
  --limit-mb <n>       fail when a pack's installed (uncompressed) size exceeds n MiB (default 80)
  --source-url <url>   recorded in each pack's meta (default the Kaikki raw extract URL)
  --allow-truncated    on a gzip/read error, warn and build from what was read so far
                       (for smoke tests on a partial download; never use in CI)";

struct Args {
    input: String,
    gz: bool,
    out: PathBuf,
    langs: Vec<String>,
    max_glosses: usize,
    skip_pos: Vec<String>,
    limit_mb: u64,
    source_url: String,
    allow_truncated: bool,
}

fn parse_args(mut it: impl Iterator<Item = String>) -> Result<Args> {
    let mut input = None;
    let mut out = None;
    let mut args = Args {
        input: String::new(),
        gz: false,
        out: PathBuf::new(),
        langs: ["en", "de", "fr", "ar"].map(String::from).to_vec(),
        max_glosses: 3,
        skip_pos: Vec::new(),
        limit_mb: 80,
        source_url: DEFAULT_SOURCE_URL.to_string(),
        allow_truncated: false,
    };
    while let Some(arg) = it.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_string(), Some(v.to_string())),
            _ => (arg, None),
        };
        let mut value = || -> Result<String> {
            inline.clone().or_else(|| it.next()).ok_or_else(|| format!("{name} needs a value").into())
        };
        match name.as_str() {
            "--input" => input = Some(value()?),
            "--out" => out = Some(PathBuf::from(value()?)),
            "--langs" => {
                let mut langs: Vec<String> = Vec::new();
                for lang in value()?.split(',').map(str::trim).filter(|l| !l.is_empty()) {
                    if !lang.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
                        return Err(format!("bad language code {lang:?}").into());
                    }
                    if !langs.iter().any(|l| l == lang) {
                        langs.push(lang.to_string());
                    }
                }
                if langs.is_empty() {
                    return Err("--langs is empty".into());
                }
                args.langs = langs;
            }
            "--max-glosses" => args.max_glosses = value()?.parse().map_err(|_| "--max-glosses must be a number")?,
            "--skip-pos" => {
                args.skip_pos = value()?.split(',').map(str::trim).filter(|p| !p.is_empty()).map(String::from).collect()
            }
            "--limit-mb" => args.limit_mb = value()?.parse().map_err(|_| "--limit-mb must be a number")?,
            "--source-url" => args.source_url = value()?,
            "--gz" if inline.is_none() => args.gz = true,
            "--allow-truncated" if inline.is_none() => args.allow_truncated = true,
            "-h" | "--help" => return Err(USAGE.into()),
            other => return Err(format!("unknown argument {other:?}\n\n{USAGE}").into()),
        }
    }
    args.input = input.ok_or_else(|| format!("--input is required\n\n{USAGE}"))?;
    args.out = out.ok_or_else(|| format!("--out is required\n\n{USAGE}"))?;
    if args.max_glosses == 0 {
        return Err("--max-glosses must be at least 1".into());
    }
    Ok(args)
}

// ---- input records (only the fields we use; serde skips the rest) ----

#[derive(Deserialize)]
struct Probe<'a> {
    #[serde(borrow, default)]
    lang_code: Option<Cow<'a, str>>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawEntry {
    word: Option<String>,
    original_title: Option<String>,
    lang: Option<String>,
    pos: Option<String>,
    senses: Vec<RawSense>,
    forms: Vec<RawForm>,
    sounds: Vec<RawSound>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawSense {
    glosses: Vec<String>,
    form_of: Vec<RawLink>,
    alt_of: Vec<RawLink>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawLink {
    word: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawForm {
    form: Option<String>,
    tags: Vec<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawSound {
    ipa: Option<String>,
}

// ---- hashing I/O wrappers ----

/// Hashes every byte read from the raw input (before decompression), so the recorded SHA-256 is
/// the hash of the file or stream as downloaded.
struct HashingReader<R> {
    inner: R,
    hash: Rc<RefCell<Sha256>>,
    bytes: Rc<Cell<u64>>,
}

impl<R: Read> Read for HashingReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.hash.borrow_mut().update(&buf[..n]);
        self.bytes.set(self.bytes.get() + n as u64);
        Ok(n)
    }
}

struct HashingWriter<W> {
    inner: W,
    hash: Sha256,
    bytes: u64,
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hash.update(&buf[..n]);
        self.bytes += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---- per-language pack ----

#[derive(Default)]
struct Stats {
    records: u64,
    entries: u64,
    senses: u64,
    skipped_phrase: u64,
    skipped_pos: u64,
    no_gloss: u64,
    links: u64,
    links_resolved: u64,
    links_unresolved: u64,
}

struct Pack {
    lang: String,
    build_path: PathBuf,
    final_path: PathBuf,
    conn: Connection,
    lang_name: Option<String>,
    next_entry: i64,
    sources: HashMap<String, i64>,
    stats: Stats,
}

struct BuildInfo<'a> {
    source_url: &'a str,
    source_sha256: &'a str,
    build_date: &'a str,
    truncated: bool,
    max_glosses: usize,
    skip_pos: &'a [String],
}

struct PackFile {
    id: String,
    lang: String,
    file: String,
    entry_count: i64,
    installed_bytes: u64,
    installed_sha256: String,
    compressed_bytes: u64,
    compressed_sha256: String,
}

impl Pack {
    fn create(lang: &str, out: &Path) -> Result<Pack> {
        let stem = format!("dict-{lang}-v{SCHEMA_VERSION}");
        let build_path = out.join(format!("{stem}.build.sqlite"));
        let final_path = out.join(format!("{stem}.sqlite"));
        for path in [&build_path, &final_path] {
            remove_if_exists(path)?;
        }
        let conn = Connection::open(&build_path)?;
        conn.execute_batch("PRAGMA page_size = 4096; PRAGMA synchronous = OFF; PRAGMA cache_size = -131072;")?;
        conn.query_row("PRAGMA journal_mode = OFF", [], |_| Ok(()))?;
        conn.query_row("PRAGMA locking_mode = EXCLUSIVE", [], |_| Ok(()))?;
        conn.execute_batch(SCHEMA_SQL)?;
        conn.execute_batch(STAGING_SQL)?;
        conn.execute_batch("BEGIN")?;
        Ok(Pack {
            lang: lang.to_string(),
            build_path,
            final_path,
            conn,
            lang_name: None,
            next_entry: 1,
            sources: HashMap::new(),
            stats: Stats::default(),
        })
    }

    /// Pass 1: stage one wiktextract record.
    fn add(&mut self, e: RawEntry, max_glosses: usize, skip_pos: &[String]) -> Result<()> {
        self.stats.records += 1;
        let word = e.word.as_deref().unwrap_or("").trim();
        // Multi-word phrases are never a single tapped token.
        if normalize::clean_token(word).is_empty() || word.chars().any(char::is_whitespace) {
            self.stats.skipped_phrase += 1;
            return Ok(());
        }
        let pos = e.pos.as_deref().unwrap_or("").trim();
        if SKIP_POS.contains(&pos) || skip_pos.iter().any(|p| p == pos) {
            self.stats.skipped_pos += 1;
            return Ok(());
        }
        if self.lang_name.is_none() {
            self.lang_name = e.lang.clone().filter(|l| !l.trim().is_empty());
        }

        // Senses that only point at a lemma become links; the rest give up to max_glosses glosses.
        let mut glosses: Vec<String> = Vec::new();
        for sense in &e.senses {
            let link = if !sense.form_of.is_empty() {
                Some((KIND_FORM, &sense.form_of))
            } else if !sense.alt_of.is_empty() {
                Some((KIND_ALT, &sense.alt_of))
            } else {
                None
            };
            if let Some((kind, targets)) = link {
                for target in targets {
                    let Some(lemma) = target.word.as_deref().map(str::trim) else { continue };
                    if lemma.is_empty() || lemma == word {
                        continue;
                    }
                    self.conn
                        .prepare_cached("INSERT INTO stage_link(form, lemma, kind, pos) VALUES (?1, ?2, ?3, ?4)")?
                        .execute(params![word, lemma, kind, pos])?;
                    self.stats.links += 1;
                }
                continue;
            }
            if glosses.len() >= max_glosses {
                continue;
            }
            // Sub-senses repeat their parent's gloss first; the last gloss is the specific one.
            let Some(gloss) = sense.glosses.last().map(|g| tidy_gloss(g)) else { continue };
            if !gloss.is_empty() && !glosses.contains(&gloss) {
                glosses.push(gloss);
            }
        }
        if glosses.is_empty() {
            self.stats.no_gloss += 1;
            return Ok(());
        }

        // Display headword: the canonical form (vocalised for Arabic) when there is one.
        let headword = e
            .forms
            .iter()
            .filter(|f| f.tags.iter().any(|t| t == "canonical"))
            .filter_map(|f| f.form.as_deref().map(str::trim))
            .find(|f| !f.chars().any(char::is_whitespace) && !normalize::clean_token(f).is_empty())
            .unwrap_or(word)
            .to_string();
        let title = e.original_title.as_deref().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(word);
        let source_id = if title != headword { Some(self.source_id(title)?) } else { None };
        let ipa = e.sounds.iter().filter_map(|s| s.ipa.as_deref().map(str::trim)).find(|s| !s.is_empty());

        let id = self.next_entry;
        self.next_entry += 1;
        self.conn
            .prepare_cached("INSERT INTO entry(id, headword, pos, ipa, source_id) VALUES (?1, ?2, ?3, ?4, ?5)")?
            .execute(params![id, headword, pos, ipa, source_id])?;
        {
            let mut insert = self.conn.prepare_cached("INSERT INTO sense(entry_id, ordinal, gloss) VALUES (?1, ?2, ?3)")?;
            for (ordinal, gloss) in glosses.iter().enumerate() {
                insert.execute(params![id, ordinal as i64, gloss])?;
            }
        }
        self.stats.entries += 1;
        self.stats.senses += glosses.len() as u64;

        let mut heads = vec![word];
        if headword != word {
            heads.push(&headword);
        }
        for head in heads {
            self.stage_keys(head, id, KIND_HEADWORD)?;
            let key0 = normalize::clean_token(head);
            let key1 = normalize::fold_case(&self.lang, &key0);
            self.conn
                .prepare_cached("INSERT INTO stage_head(key0, key1, pos, entry_id) VALUES (?1, ?2, ?3, ?4)")?
                .execute(params![key0, key1, pos, id])?;
        }

        let mut seen: HashSet<&str> = HashSet::new();
        for f in &e.forms {
            if f.tags.iter().any(|t| SKIP_FORM_TAGS.contains(&t.as_str())) {
                continue;
            }
            let Some(form) = f.form.as_deref().map(str::trim) else { continue };
            if form.is_empty() || form == word || form == headword || form.chars().any(char::is_whitespace) {
                continue;
            }
            if seen.insert(form) {
                self.stage_keys(form, id, KIND_FORM)?;
            }
        }
        Ok(())
    }

    fn stage_keys(&self, word: &str, entry_id: i64, kind: i64) -> Result<()> {
        let mut insert = self
            .conn
            .prepare_cached("INSERT INTO stage_lookup(key, entry_id, kind, rank) VALUES (?1, ?2, ?3, ?4)")?;
        for (key, rank) in normalize::index_keys(&self.lang, word) {
            insert.execute(params![key, entry_id, kind, rank])?;
        }
        Ok(())
    }

    fn source_id(&mut self, title: &str) -> Result<i64> {
        if let Some(id) = self.sources.get(title) {
            return Ok(*id);
        }
        let id = self.sources.len() as i64 + 1;
        self.conn
            .prepare_cached("INSERT INTO source(id, title) VALUES (?1, ?2)")?
            .execute(params![id, title])?;
        self.sources.insert(title.to_string(), id);
        Ok(id)
    }

    /// Pass 2: point every staged form-of/alt-of link at its lemma's entries.
    fn resolve_links(&mut self) -> Result<()> {
        self.conn.execute_batch(
            "CREATE INDEX stage_head_key0 ON stage_head(key0, pos);
             CREATE INDEX stage_head_key1 ON stage_head(key1, pos);
             CREATE INDEX stage_link_form ON stage_link(form);",
        )?;
        let conn = &self.conn;
        let mut links = conn.prepare("SELECT form, lemma, kind, pos FROM stage_link ORDER BY rowid")?;
        let mut rows = links.query([])?;
        while let Some(row) = rows.next()? {
            let form: String = row.get(0)?;
            let lemma: String = row.get(1)?;
            let kind: i64 = row.get(2)?;
            let pos: String = row.get(3)?;
            let mut ids = lemma_entries(conn, &self.lang, &lemma, &pos)?;
            if ids.is_empty() {
                // One hop through another link, e.g. colours → colour (alt of) → color.
                let next: Vec<String> = conn
                    .prepare_cached("SELECT DISTINCT lemma FROM stage_link WHERE form = ?1 LIMIT 8")?
                    .query_map([&lemma], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                for hop in next {
                    for id in lemma_entries(conn, &self.lang, &hop, &pos)? {
                        if !ids.contains(&id) {
                            ids.push(id);
                        }
                    }
                }
            }
            if ids.is_empty() {
                self.stats.links_unresolved += 1;
                continue;
            }
            self.stats.links_resolved += 1;
            let mut insert =
                conn.prepare_cached("INSERT INTO stage_lookup(key, entry_id, kind, rank) VALUES (?1, ?2, ?3, ?4)")?;
            for (key, rank) in normalize::index_keys(&self.lang, &form) {
                for id in &ids {
                    insert.execute(params![key, id, kind, rank])?;
                }
            }
        }
        Ok(())
    }

    fn finish(mut self, info: &BuildInfo, limit_bytes: u64, out: &Path) -> Result<Option<PackFile>> {
        let lang = self.lang.clone();
        let started = Instant::now();
        eprintln!("[{lang}] resolving {} links", self.stats.links);
        self.resolve_links()?;
        self.conn.execute_batch(
            "INSERT INTO lookup(key, entry_id, kind, rank)
               SELECT key, entry_id, kind, MIN(rank) FROM stage_lookup GROUP BY key, entry_id, kind;
             DROP TABLE stage_lookup;
             DROP TABLE stage_head;
             DROP TABLE stage_link;",
        )?;

        let entry_count: i64 = self.conn.query_row("SELECT COUNT(*) FROM entry", [], |r| r.get(0))?;
        let section = self.lang_name.clone().unwrap_or_else(|| lang.clone()).replace(' ', "_");
        let meta: Vec<(&str, String)> = vec![
            ("schema_version", SCHEMA_VERSION.to_string()),
            ("normalize_version", normalize::NORMALIZE_VERSION.to_string()),
            ("lang", lang.clone()),
            ("lang_name", self.lang_name.clone().unwrap_or_else(|| lang.clone())),
            ("wiktionary_section", section),
            ("gloss_lang", GLOSS_LANG.to_string()),
            ("license", LICENSE.to_string()),
            ("credit", CREDIT.to_string()),
            ("source", format!("{} sha256:{}", info.source_url, info.source_sha256)),
            ("source_url", info.source_url.to_string()),
            ("source_sha256", info.source_sha256.to_string()),
            ("source_truncated", if info.truncated { "1" } else { "0" }.to_string()),
            ("build_date", info.build_date.to_string()),
            ("max_glosses", info.max_glosses.to_string()),
            ("skipped_pos", SKIP_POS.iter().map(|p| p.to_string()).chain(info.skip_pos.iter().cloned()).collect::<Vec<_>>().join(",")),
            ("entry_count", entry_count.to_string()),
            ("link_format", LINK_FORMAT.to_string()),
        ];
        for (key, value) in &meta {
            self.conn.execute("INSERT INTO meta(key, value) VALUES (?1, ?2)", params![key, value])?;
        }
        self.conn.execute_batch("COMMIT")?;
        self.conn.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION}"))?;
        self.conn.execute("VACUUM INTO ?1", [path_str(&self.final_path)?])?;
        drop(self.conn);
        fs::remove_file(&self.build_path)?;

        let conn = Connection::open(&self.final_path)?;
        let integrity: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if integrity != "ok" {
            return Err(format!("[{lang}] integrity_check failed: {integrity}").into());
        }
        let fk_problems: Vec<String> = conn
            .prepare("PRAGMA foreign_key_check")?
            .query_map([], |r| {
                Ok(format!("{} row {:?} -> {}", r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, String>(2)?))
            })?
            .take(5)
            .collect::<rusqlite::Result<_>>()?;
        if !fk_problems.is_empty() {
            return Err(format!("[{lang}] foreign_key_check failed: {}", fk_problems.join(", ")).into());
        }
        let lookup_rows: i64 = conn.query_row("SELECT COUNT(*) FROM lookup", [], |r| r.get(0))?;
        let installed = fs::metadata(&self.final_path)?.len();
        let s = &self.stats;
        eprintln!(
            "[{lang}] {} records -> {} entries, {} senses, {} lookup rows; links {} resolved, {} unresolved; \
             skipped {} phrases, {} by part of speech, {} without glosses ({:.1}s)",
            s.records, s.entries, s.senses, lookup_rows, s.links_resolved, s.links_unresolved,
            s.skipped_phrase, s.skipped_pos, s.no_gloss, started.elapsed().as_secs_f64()
        );
        let over = installed > limit_bytes;
        eprintln!("[{lang}] installed size {} ({} limit); per-table sizes:", mib(installed), mib(limit_bytes));
        print_table_sizes(&conn)?;
        drop(conn);
        if over {
            eprintln!("[{lang}] error: pack is over --limit-mb");
            return Ok(None);
        }

        let file = format!("dict-{lang}-v{SCHEMA_VERSION}.sqlite.gz");
        let (installed_sha256, compressed_bytes, compressed_sha256) = gzip_and_hash(&self.final_path, &out.join(&file))?;
        fs::remove_file(&self.final_path)?;
        eprintln!("[{lang}] wrote {file} ({})", mib(compressed_bytes));
        Ok(Some(PackFile {
            id: format!("wiktionary-{lang}-{GLOSS_LANG}"),
            lang,
            file,
            entry_count,
            installed_bytes: installed,
            installed_sha256,
            compressed_bytes,
            compressed_sha256,
        }))
    }
}

/// Entry ids for a lemma word: exact key with the same part of speech, then exact key with any
/// part of speech, then the same two steps on the case-folded (Arabic: harakat-free) key.
fn lemma_entries(conn: &Connection, lang: &str, lemma: &str, pos: &str) -> Result<Vec<i64>> {
    let key0 = normalize::clean_token(lemma);
    if key0.is_empty() {
        return Ok(Vec::new());
    }
    let key1 = normalize::fold_case(lang, &key0);
    let steps: [(&str, &str, bool); 4] = [
        ("SELECT DISTINCT entry_id FROM stage_head WHERE key0 = ?1 AND pos = ?2 ORDER BY entry_id", &key0, true),
        ("SELECT DISTINCT entry_id FROM stage_head WHERE key0 = ?1 ORDER BY entry_id", &key0, false),
        ("SELECT DISTINCT entry_id FROM stage_head WHERE key1 = ?1 AND pos = ?2 ORDER BY entry_id", &key1, true),
        ("SELECT DISTINCT entry_id FROM stage_head WHERE key1 = ?1 ORDER BY entry_id", &key1, false),
    ];
    for (sql, key, with_pos) in steps {
        let mut stmt = conn.prepare_cached(sql)?;
        let ids: Vec<i64> = if with_pos {
            stmt.query_map(params![key, pos], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        } else {
            stmt.query_map(params![key], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
        };
        if !ids.is_empty() {
            return Ok(ids);
        }
    }
    Ok(Vec::new())
}

fn print_table_sizes(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT name, SUM(pgsize), COUNT(*) FROM dbstat GROUP BY name ORDER BY SUM(pgsize) DESC",
    )?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
    for row in rows {
        let (name, bytes, pages) = row?;
        eprintln!("    {name:<28} {:>12}  {pages:>8} pages", mib(bytes as u64));
    }
    Ok(())
}

/// Collapses whitespace and cuts very long glosses at a word boundary.
fn tidy_gloss(gloss: &str) -> String {
    let collapsed = gloss.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_GLOSS_CHARS {
        return collapsed;
    }
    let cut: String = collapsed.chars().take(MAX_GLOSS_CHARS).collect();
    let cut = match cut.rfind(' ') {
        Some(space) if space > MAX_GLOSS_CHARS / 2 => &cut[..space],
        _ => cut.as_str(),
    };
    format!("{}…", cut.trim_end_matches([',', ';', ':', ' ']))
}

/// Gzips `src` to `dst`; returns (sha256 of src, size of dst, sha256 of dst).
fn gzip_and_hash(src: &Path, dst: &Path) -> Result<(String, u64, String)> {
    let mut input = BufReader::with_capacity(1 << 20, File::open(src)?);
    let sink = HashingWriter { inner: BufWriter::new(File::create(dst)?), hash: Sha256::new(), bytes: 0 };
    let mut encoder = GzEncoder::new(sink, Compression::best());
    let mut src_hash = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        src_hash.update(&buf[..n]);
        encoder.write_all(&buf[..n])?;
    }
    let mut sink = encoder.finish()?;
    sink.flush()?;
    Ok((hex(&src_hash.finalize()), sink.bytes, hex(&sink.hash.finalize())))
}

fn remove_if_exists(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn path_str(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| format!("path is not UTF-8: {}", path.display()).into())
}

fn mib(bytes: u64) -> String {
    format!("{:.2} MiB", bytes as f64 / (1024.0 * 1024.0))
}

/// UTC build date, from SOURCE_DATE_EPOCH when set (reproducible builds), else the clock.
fn build_date() -> String {
    let secs = std::env::var("SOURCE_DATE_EPOCH")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .unwrap_or_else(|| SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0));
    // Civil-from-days (Howard Hinnant's algorithm).
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

fn main() {
    if let Err(e) = run() {
        eprintln!("error: {e}");
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let args = parse_args(std::env::args().skip(1))?;
    fs::create_dir_all(&args.out)?;
    let started = Instant::now();

    let hash = Rc::new(RefCell::new(Sha256::new()));
    let raw_bytes = Rc::new(Cell::new(0u64));
    let raw: Box<dyn Read> = if args.input == "-" {
        Box::new(io::stdin().lock())
    } else {
        Box::new(File::open(&args.input).map_err(|e| format!("cannot open {}: {e}", args.input))?)
    };
    let hashed = HashingReader { inner: raw, hash: hash.clone(), bytes: raw_bytes.clone() };
    let decoded: Box<dyn Read> = if args.gz { Box::new(MultiGzDecoder::new(hashed)) } else { Box::new(hashed) };
    let mut reader = BufReader::with_capacity(1 << 20, decoded);

    let mut packs: Vec<Pack> = args.langs.iter().map(|l| Pack::create(l, &args.out)).collect::<Result<_>>()?;

    let mut line = Vec::with_capacity(1 << 16);
    let mut lines: u64 = 0;
    let mut bad_lines: u64 = 0;
    let mut truncated = false;
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(e) if args.allow_truncated => {
                eprintln!("warning: input ended with a read error after {lines} lines ({e}); building from what was read");
                truncated = true;
                break;
            }
            Err(e) => {
                return Err(format!(
                    "read error after {lines} lines: {e} (pass --allow-truncated to build from a partial download)"
                )
                .into());
            }
        }
        lines += 1;
        if lines.is_multiple_of(1_000_000) {
            eprintln!(
                "  {lines} lines, {} read, {:.0}s",
                mib(raw_bytes.get()),
                started.elapsed().as_secs_f64()
            );
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let probe: Probe = match serde_json::from_slice(&line) {
            Ok(p) => p,
            Err(e) => {
                bad_lines += 1;
                if bad_lines <= 5 {
                    eprintln!("warning: skipping unparsable line {lines}: {e}");
                }
                continue;
            }
        };
        let Some(pack) = probe.lang_code.and_then(|code| packs.iter().position(|p| p.lang == code)) else {
            continue;
        };
        let entry: RawEntry = match serde_json::from_slice(&line) {
            Ok(e) => e,
            Err(e) => {
                bad_lines += 1;
                if bad_lines <= 5 {
                    eprintln!("warning: skipping malformed record on line {lines}: {e}");
                }
                continue;
            }
        };
        packs[pack].add(entry, args.max_glosses, &args.skip_pos)?;
    }
    drop(reader);
    let source_sha256 = hex(&hash.borrow().clone().finalize());
    eprintln!(
        "read {lines} lines ({} input, sha256 {source_sha256}) in {:.0}s; {bad_lines} unparsable",
        mib(raw_bytes.get()),
        started.elapsed().as_secs_f64()
    );

    let build_date = build_date();
    let info = BuildInfo {
        source_url: &args.source_url,
        source_sha256: &source_sha256,
        build_date: &build_date,
        truncated,
        max_glosses: args.max_glosses,
        skip_pos: &args.skip_pos,
    };
    let limit_bytes = args.limit_mb * 1024 * 1024;
    let mut built = Vec::new();
    let mut failed = Vec::new();
    for pack in packs {
        let lang = pack.lang.clone();
        match pack.finish(&info, limit_bytes, &args.out)? {
            Some(file) => built.push(file),
            None => failed.push(lang),
        }
    }
    if !failed.is_empty() {
        return Err(format!("over the {} MiB limit: {}; no manifest written", args.limit_mb, failed.join(", ")).into());
    }

    let manifest = serde_json::json!({
        "schema_version": SCHEMA_VERSION,
        "normalize_version": normalize::NORMALIZE_VERSION,
        "build_date": build_date,
        "source": {
            "url": args.source_url,
            "sha256": source_sha256,
            "bytes": raw_bytes.get(),
            "truncated": truncated,
            "license": LICENSE,
            "credit": CREDIT,
        },
        "packs": built.iter().map(|p| serde_json::json!({
            "id": p.id,
            "lang": p.lang,
            "gloss_lang": GLOSS_LANG,
            "schema_version": SCHEMA_VERSION,
            "normalize_version": normalize::NORMALIZE_VERSION,
            "file": p.file,
            "entry_count": p.entry_count,
            "compressed_bytes": p.compressed_bytes,
            "compressed_sha256": p.compressed_sha256,
            "installed_bytes": p.installed_bytes,
            "installed_sha256": p.installed_sha256,
        })).collect::<Vec<_>>(),
    });
    let manifest_path = args.out.join("manifest.json");
    fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)? + "\n")?;
    eprintln!("wrote {} in {:.0}s", manifest_path.display(), started.elapsed().as_secs_f64());
    Ok(())
}
