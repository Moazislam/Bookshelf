# Dictionary pack format (schema version 1)

BookShelf's offline dictionaries are SQLite databases built by `tools/dictpack` from Kaikki's raw
English Wiktionary extract. Each pack covers one headword language (`en`, `de`, `fr`, `ar`).
Every pack has English glosses. The key rules live in
`src-tauri/src/dictionary/normalize.rs`, which the builder and the app share. This file is the
contract the app codes against. If you change one side, update the other.

## Files

A build writes the following files to `--out`:

| File | What it is |
| --- | --- |
| `dict-<lang>-v1.sqlite.gz` | the pack, gzip-compressed. Gunzip it to install; the app opens it read-only. |
| `manifest.json` | one record per pack. |

The builder stages the packs under `--out/.dictpack-staging`. It replaces the published files only
after every requested pack passes validation and size checks, and moves `manifest.json` into place
last. A validation or size failure leaves the previous output set intact.

```json
{
  "schema_version": 1,
  "normalize_version": 1,
  "build_date": "2026-12-06",
  "source": {
    "url": "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz",
    "sha256": "<sha256 of the downloaded .jsonl.gz>",
    "bytes": 3082476978,
    "truncated": false,
    "license": "CC BY-SA 4.0",
    "credit": "From English Wiktionary contributors, ..."
  },
  "packs": [
    {
      "id": "wiktionary-de-en",
      "lang": "de",
      "gloss_lang": "en",
      "schema_version": 1,
      "normalize_version": 1,
      "file": "dict-de-v1.sqlite.gz",
      "entry_count": 123456,
      "compressed_bytes": 12345678,
      "compressed_sha256": "<sha256 of the .sqlite.gz>",
      "installed_bytes": 45678901,
      "installed_sha256": "<sha256 of the gunzipped .sqlite>"
    }
  ]
}
```

The app should:
- verify `compressed_sha256` after downloading;
- verify `installed_sha256` after gunzipping;
- refuse a pack whose `schema_version` or `normalize_version` it does not support.

## SQL

This is the exact DDL. `PRAGMA user_version` is set to the schema version, `1`, so it is a cheap
first check.

```sql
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
```

There are no other tables or indexes. Lookups use the `lookup` primary key, which starts with
`key`. Senses use the `sense` primary key, which starts with `entry_id`. The builder writes out the
pack with `VACUUM INTO` and runs `PRAGMA integrity_check` and `PRAGMA foreign_key_check`.

### `entry`

One row per Wiktionary part-of-speech section that has at least one real definition.

| Column | Meaning |
| --- | --- |
| `id` | Assigned in source order, so the sections of one page are adjacent and in page order. |
| `headword` | The display form: wiktextract's `canonical` form if there is one, otherwise the page word. For Arabic this is vocalised (`كِتَاب`). |
| `pos` | The wiktextract `pos` value as is (`noun`, `verb`, `adj`, `adv`, `name`, `pron`, `prep`, `conj`, `intj`, `num`, `det`, `article`, `particle`, `contraction`, `abbrev`, ...). Treat unknown values as plain text. |
| `ipa` | The first IPA transcription, or NULL. |
| `source_id` | NULL when the Wiktionary page title equals `headword`, otherwise a row in `source`. |

### `source`

Page titles that differ from the display headword. Each title is stored once and shared by all
the entries on that page. In practice this is mostly Arabic: the title is unvocalised and the
headword is vocalised.

### `sense`

Up to `meta.max_glosses` glosses per entry (default 3), in Wiktionary order, numbered from
`ordinal` 0.
- For a sub-sense, the most specific gloss is kept.
- Whitespace is collapsed and duplicates are dropped.
- A gloss longer than 300 characters is cut at a word boundary and ends with `…`.
- Examples, etymology, translations and the rest of the record are not stored.

### `lookup`

Maps a normalised key to the entries it can mean. `kind` says how the key relates to the entry:

| `kind` | Name | The key is... |
| --- | --- | --- |
| 0 | headword | the entry's own word: the page word or the canonical form. |
| 1 | form | an inflected form of the entry, for example `houses` → house or `Häuser` → Haus. It comes from the entry's `forms[]` or from a `form_of` pointer. |
| 2 | alt | an alternative spelling, for example `color` → colour. It comes from an `alt_of` pointer. |

The builder reads `form_of` and `alt_of` from both records and their senses. A pointer-only record
produces `lookup` rows for its lemma entries. A record that mixes pointers and real definitions
also keeps an entry with those definitions.

The builder resolves a pointer to entries in this order and stops at the first step that finds
something:
1. the lemma's exact key, with the same part of speech;
2. the exact key, with any part of speech;
3. the folded key, with the same part of speech;
4. the folded key, with any part of speech.

For Arabic, the folded key is harakat-free. If no entry matches, the builder uses the same tiers
to find intermediary pointers and follows one more hop. It uses each matched pointer's part of
speech to resolve its target, as in `colors` → `color` → `colour`. Pointers that resolve to nothing
are dropped.

`rank` is the **index rank**: how far the key is from the word as written.

| `rank` | Constant | The key is... |
| --- | --- | --- |
| 0 | `RANK_EXACT` | the cleaned word in Unicode NFC, with case and diacritics kept. |
| 1 | `RANK_FOLDED` | lowercased. For Arabic, harakat (U+064B..U+0652, U+0670) and tatweel (U+0640) are also stripped. |
| 2 | `RANK_ALIAS` | a spelling alias (see below). |

Each word is indexed with `normalize::index_keys(lang, word)`. A key that more than one rule
produces is stored once, with its lowest rank.

### `meta`

| Key | Value |
| --- | --- |
| `schema_version` | `1` |
| `normalize_version` | `normalize::NORMALIZE_VERSION` at build time |
| `lang` | headword language code, for example `de` |
| `lang_name` | wiktextract's language name, for example `German` |
| `wiktionary_section` | `lang_name` with spaces replaced by `_`: the section anchor on Wiktionary pages |
| `gloss_lang` | `en` |
| `license` | `CC BY-SA 4.0` |
| `credit` | the attribution line (below); show it in the app's about or dictionary screen |
| `source` | `<url> sha256:<hex>` |
| `source_url`, `source_sha256` | the same, split |
| `source_truncated` | `1` if built from a partial download (`--allow-truncated`), else `0`; never ship a pack with `1` |
| `build_date` | `YYYY-MM-DD` (UTC; honours `SOURCE_DATE_EPOCH`) |
| `max_glosses` | glosses kept per entry |
| `skipped_pos` | comma-separated parts of speech that were left out |
| `entry_count` | rows in `entry` |
| `link_format` | `https://en.wiktionary.org/wiki/{title}#{section}` |

The `credit` value is: "From English Wiktionary contributors, extracted by Wiktextract via
Kaikki. BookShelf selected and reformatted entries and generated lookup keys. Licensed under
CC BY-SA 4.0."

## What is left out

- Records larger than 16 MiB before the JSONL newline are skipped and reported in the build log.
- Multi-word headwords and forms (anything containing whitespace), because a tap is one token.
- Parts of speech `prefix`, `suffix`, `infix`, `interfix`, `circumfix`, `affix`, `character`,
  `symbol`, `punct` and `romanization`, plus any part of speech passed with `--skip-pos`.
- `forms[]` items tagged `table-tags`, `inflection-template`, `class`, `romanization`,
  `transliteration` or `auxiliary`. The `canonical` form becomes the headword instead of a form
  key.

A build fails if any requested language has zero entries. A build started with `--allow-truncated`
may contain empty packs if the input ended with a gzip or read error.

## Key rules (`normalize.rs`, `NORMALIZE_VERSION` 1)

**Cleaning, for every language:**
- Map `’ ‘ ʼ ′ ` ´` to `'`.
- Drop the soft hyphen, zero-width characters and BOM.
- Compose the token into Unicode NFC before generating keys.
- Trim leading and trailing characters that are not letters, digits or combining marks.

**Folding (rank 1):** lowercase. For Arabic, also strip harakat and tatweel.

**Aliases (rank 2):**
- `de`: ä/ö/ü → ae/oe/ue and ß → ss. Other accents are folded as below.
- `ar`: أ/إ/آ/ٱ → ا and ى → ي; the combining maddah and hamza (U+0653..U+0655) are dropped. A
  standalone ء is kept.
- `en`, `fr` and any other language: a hand-written table folds àâäáãåçéèêëíìîïñóòôöõúùûüýÿ and
  their capitals to ASCII, with œ → oe and æ → ae. Combining diacritics U+0300..U+036F are
  dropped.

**Splits:** these exist only in `lookup_keys`; packs never store split keys.
- `fr`: one elision prefix is removed: `jusqu' lorsqu' puisqu' qu' l' d' j' m' n' s' t' c'`, in
  any case.
- `ar`: proclitics are removed from the harakat-free form. An optional conjunction و/ف combines
  with any of ب ل ك ال بال كال لل. The article can use alef-wasla `ٱل`, also in `بٱل` and `كٱل`.
  At least 2 letters must remain. Candidates with fewer letters removed come first.
- `en`: a possessive `'s` is removed.
- `de`: no token splits. Compound splitting is a separate fallback (below).

`lookup_keys(lang, token)` returns de-duplicated `(key, qrank)` pairs, sorted by **query rank**:

| `qrank` | Constant | Key |
| --- | --- | --- |
| 0 | `Q_EXACT` | the whole cleaned token |
| 1 | `Q_FOLDED` | the whole token, folded |
| 2 | `Q_SPLIT_EXACT` | a split candidate as written; for Arabic, harakat-free |
| 3 | `Q_SPLIT_FOLDED` | a split candidate, folded |
| 4 | `Q_ALIAS` | the whole token's alias |
| 5 | `Q_SPLIT_ALIAS` | a split candidate's alias |

The whole token's exact and folded keys rank first, followed by the exact and folded split keys.
With `l'été`, the exact split `été` ranks 2, ahead of the whole-token alias `l'ete` at rank 4.

## Lookup: what the app runs

1. **Compute the keys.** Call `normalize::lookup_keys(lang, token)`. If the result is empty, the
   token was only punctuation, so there is nothing to look up.
2. **Run one query** with the keys bound as `(key, qrank)` pairs. With n keys there are 2n
   parameters, numbered `?1, ?2` for the first pair, `?3, ?4` for the second, and so on.

   ```sql
   WITH q(key, qrank) AS (VALUES (?1, ?2), (?3, ?4) /* , ... one pair per key */),
   best AS (
     SELECT l.entry_id, MIN((q.qrank * 4 + l.rank) * 4 + l.kind) AS score
     FROM q JOIN lookup AS l ON l.key = q.key
     GROUP BY l.entry_id
   )
   SELECT e.id, e.headword, e.pos, e.ipa,
          COALESCE(s.title, e.headword) AS title,
          best.score
   FROM best
   JOIN entry AS e ON e.id = best.entry_id
   LEFT JOIN source AS s ON s.id = e.source_id
   ORDER BY best.score, e.id
   LIMIT 20;
   ```

   The score orders matches lexicographically by three things: the query rank (how much the token
   had to be changed), then the index rank (how much the entry's word had to be changed), then
   the kind (headword before form before alt). Each entry keeps its best match. Ties keep
   Wiktionary page order (`e.id`). The factor 4 is safe because `rank` and `kind` are each at
   most 2.

   Results follow from this ordering:
   - Maße finds Maß, the lemma of its form Maße, at score 1. It finds Masse only through the alias
     `masse`, at score 68.
   - Masse finds Masse at score 0 and Maß at score 25.
   - `côté` returns côté, then cote, then côte.
3. **Load the senses** for each entry you show:
   `SELECT gloss FROM sense WHERE entry_id = ?1 ORDER BY ordinal`.
4. **German compound fallback.** Only when step 2 returns nothing and `lang = 'de'`:
   - Call `normalize::split_compound(token, is_known)`. The predicate is
     `SELECT EXISTS(SELECT 1 FROM lookup WHERE key = ?1)`; it is called with lowercase parts.
     Every entry has a lowercase key at rank 0 or 1, so lowercase parts always match.
   - Splitting is bounded: 2 or 3 parts, each part at least 3 letters, with the linking elements
     `-s-` and `-es-` allowed. Fewer parts win, then the longest first part.
   - Run steps 1–3 for each returned part and show the parts in order, for example
     `Bahnhofsuhr` → bahnhof(s) + uhr → Bahnhof, Uhr.
5. **Build the Wiktionary link:** `https://en.wiktionary.org/wiki/<title>#<section>`.
   - `<title>` is `COALESCE(source.title, entry.headword)`, with spaces replaced by `_` and then
     percent-encoded as a URL path segment.
   - `<section>` is `meta.wiktionary_section`.

   Example: `https://en.wiktionary.org/wiki/%D9%83%D8%AA%D8%A7%D8%A8#Arabic` for كتاب.

`tools/dictpack/tests/e2e.rs` runs exactly this procedure against the fixture packs. It is the
reference implementation.

## Versioning

- Change `NORMALIZE_VERSION` whenever `index_keys` or `lookup_keys` would produce different keys.
  Packs must then be rebuilt, and the app must only use packs whose `meta.normalize_version`
  equals its own.
- Change the schema version, and with it the `-v1` file suffix and `user_version`, for any change
  to the tables or to the meaning of `kind` or `rank`.
