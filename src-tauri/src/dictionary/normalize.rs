//! Word normalisation for offline dictionary lookups.
//!
//! Shared by the pack builder (`tools/dictpack`, which includes this file with `#[path]`) and the
//! app. `tools/dictpack/SCHEMA.md` describes how
//! the keys and ranks produced here are stored in and queried from a pack.
//!
//! Two sides use the same building blocks:
//! - [`index_keys`] turns a headword or inflected form into the keys a pack stores, each with an
//!   *index rank* (`RANK_*`).
//! - [`lookup_keys`] turns a token the reader tapped into candidate keys, each with a *query rank*
//!   (`Q_*`), exact first. Splitting (French elision, Arabic clitics, English possessive) only
//!   happens here; packs never store split keys.
//!
//! Bump [`NORMALIZE_VERSION`] whenever a change alters the keys either function produces: packs
//! record the version they were built with, and the app should only query packs whose version
//! matches its own.

use unicode_normalization::UnicodeNormalization;

/// Version of the key rules. Stored in every pack's `meta.normalize_version`.
pub const NORMALIZE_VERSION: u32 = 1;

/// A rank: lower is better. Index ranks and query ranks are separate scales; see the constants.
pub type Rank = u8;

/// Index rank: the cleaned form exactly as written (case and diacritics kept).
pub const RANK_EXACT: Rank = 0;
/// Index rank: case-folded (lowercase); for Arabic, harakat and tatweel also stripped.
pub const RANK_FOLDED: Rank = 1;
/// Index rank: spelling alias (accents folded, ä→ae/ß→ss, Arabic hamza-on-alef/alef-maqsura folded).
pub const RANK_ALIAS: Rank = 2;

/// Query rank: the whole cleaned token.
pub const Q_EXACT: Rank = 0;
/// Query rank: the whole token, case-folded (Arabic: harakat stripped).
pub const Q_FOLDED: Rank = 1;
/// Query rank: a split candidate (elision or clitic removed), as written.
pub const Q_SPLIT_EXACT: Rank = 2;
/// Query rank: a split candidate, case-folded.
pub const Q_SPLIT_FOLDED: Rank = 3;
/// Query rank: the whole token's spelling alias.
pub const Q_ALIAS: Rank = 4;
/// Query rank: a split candidate's spelling alias.
pub const Q_SPLIT_ALIAS: Rank = 5;

/// Smallest part, in letters, that [`split_compound`] accepts.
pub const COMPOUND_MIN_PART: usize = 3;
/// Most parts [`split_compound`] will split a word into.
pub const COMPOUND_MAX_PARTS: usize = 3;

/// French elision prefixes, longest first so `qu'` never shadows `jusqu'`.
const FR_ELISIONS: [&str; 12] = [
    "jusqu'", "lorsqu'", "puisqu'", "qu'", "l'", "d'", "j'", "m'", "n'", "s'", "t'", "c'",
];

/// Arabic conjunctions: none, wa-, fa-.
const AR_CONJ: [&str; 3] = ["", "\u{0648}", "\u{0641}"];
/// Arabic prepositions and article (plain alef or alef-wasla) after the conjunction.
const AR_MID: [&str; 11] = [
    "",
    "\u{0628}",
    "\u{0644}",
    "\u{0643}",
    "\u{0627}\u{0644}",
    "\u{0628}\u{0627}\u{0644}",
    "\u{0643}\u{0627}\u{0644}",
    "\u{0644}\u{0644}",
    "\u{0671}\u{0644}",
    "\u{0628}\u{0671}\u{0644}",
    "\u{0643}\u{0671}\u{0644}",
];
/// Shortest stem, in letters, left after removing Arabic proclitics.
const AR_MIN_STEM: usize = 2;

/// Cleans a raw token: maps curly/modifier apostrophes to `'`, drops invisible characters (soft
/// hyphen, zero-width space/joiners, BOM) and trims leading/trailing punctuation, quotes, symbols
/// and whitespace. Composes letters and combining marks into Unicode NFC.
pub fn clean_token(token: &str) -> String {
    let mapped: String = token
        .chars()
        .filter(|c| !is_invisible(*c))
        .map(|c| if is_apostrophe(c) { '\'' } else { c })
        .nfc()
        .collect();
    mapped.trim_matches(|c: char| !is_word_char(c)).to_string()
}

/// Case-folds a cleaned word: lowercase, and for Arabic also strips harakat (U+064B..U+0652,
/// U+0670) and tatweel (U+0640).
pub fn fold_case(lang: &str, word: &str) -> String {
    let lower = word.to_lowercase();
    if lang == "ar" {
        lower.chars().filter(|c| !is_harakah_or_tatweel(*c)).collect()
    } else {
        lower
    }
}

/// Spelling alias of a case-folded word (the output of [`fold_case`]).
/// - `ar`: أ/إ/آ/ٱ → ا, ى → ي, combining maddah/hamza (U+0653..U+0655) dropped; standalone ء kept.
/// - `de`: ä/ö/ü → ae/oe/ue, ß → ss, other accents folded with [`fold_accents`].
/// - everything else: [`fold_accents`].
pub fn alias(lang: &str, folded: &str) -> String {
    match lang {
        "ar" => folded
            .chars()
            .filter(|c| !('\u{0653}'..='\u{0655}').contains(c))
            .map(|c| match c {
                '\u{0623}' | '\u{0625}' | '\u{0622}' | '\u{0671}' => '\u{0627}',
                '\u{0649}' => '\u{064A}',
                other => other,
            })
            .collect(),
        "de" => {
            let mut out = String::with_capacity(folded.len() + 4);
            for c in folded.chars() {
                match c {
                    'ä' => out.push_str("ae"),
                    'ö' => out.push_str("oe"),
                    'ü' => out.push_str("ue"),
                    'Ä' => out.push_str("Ae"),
                    'Ö' => out.push_str("Oe"),
                    'Ü' => out.push_str("Ue"),
                    'ß' => out.push_str("ss"),
                    'ẞ' => out.push_str("SS"),
                    other => push_folded(&mut out, other),
                }
            }
            out
        }
        _ => fold_accents(folded),
    }
}

/// Folds the accented Latin letters German and French use to plain ASCII
/// (àâäáãåçéèêëíìîïñóòôöõúùûüýÿœæ and capitals; œ → oe, æ → ae) and drops combining
/// diacritics (U+0300..U+036F), so decomposed text folds the same way.
pub fn fold_accents(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    for c in word.chars() {
        push_folded(&mut out, c);
    }
    out
}

/// Keys a pack stores for `word` (a headword or inflected form), with index ranks, best first.
/// Duplicates keep their best rank. Empty when nothing is left after cleaning.
pub fn index_keys(lang: &str, word: &str) -> Vec<(String, Rank)> {
    let exact = clean_token(word);
    let mut keys = Keys::default();
    if exact.is_empty() {
        return keys.0;
    }
    let folded = fold_case(lang, &exact);
    let aliased = alias(lang, &folded);
    keys.push(exact, RANK_EXACT);
    keys.push(folded, RANK_FOLDED);
    keys.push(aliased, RANK_ALIAS);
    keys.0
}

/// Candidate lookup keys for a tapped token, with query ranks, best first (exact key first).
/// Duplicates keep their best rank. Split candidates are only candidates: the lookup keeps the
/// ones the pack's index has.
pub fn lookup_keys(lang: &str, token: &str) -> Vec<(String, Rank)> {
    let exact = clean_token(token);
    let mut keys = Keys::default();
    if exact.is_empty() {
        return keys.0;
    }
    let folded = fold_case(lang, &exact);
    let splits = match lang {
        "fr" => french_elision_split(&exact).into_iter().collect(),
        "en" => english_possessive_split(&exact).into_iter().collect(),
        // Clitics are split on the harakat-free form; the vocalised form rarely matches anyway.
        "ar" => arabic_clitic_splits(&folded),
        _ => Vec::new(),
    };

    keys.push(exact, Q_EXACT);
    keys.push(folded.clone(), Q_FOLDED);
    for split in &splits {
        keys.push(split.clone(), Q_SPLIT_EXACT);
        keys.push(fold_case(lang, split), Q_SPLIT_FOLDED);
    }
    keys.push(alias(lang, &folded), Q_ALIAS);
    for split in &splits {
        keys.push(alias(lang, &fold_case(lang, split)), Q_SPLIT_ALIAS);
    }
    keys.0.sort_by_key(|(_, rank)| *rank);
    keys.0
}

/// Strips one French elision prefix (`l'`, `d'`, `qu'`, `jusqu'`, ...; any case) from a cleaned
/// token. `None` when the token has no such prefix or nothing follows it.
pub fn french_elision_split(cleaned: &str) -> Option<String> {
    FR_ELISIONS.iter().find_map(|prefix| {
        let head = cleaned.get(..prefix.len())?;
        let rest = &cleaned[prefix.len()..];
        (head.eq_ignore_ascii_case(prefix) && !rest.is_empty()).then(|| rest.to_string())
    })
}

/// Strips an English possessive `'s` ("world's" → "world").
fn english_possessive_split(cleaned: &str) -> Option<String> {
    let stem = cleaned.strip_suffix("'s").or_else(|| cleaned.strip_suffix("'S"))?;
    (!stem.is_empty()).then(|| stem.to_string())
}

/// Candidate stems of a harakat-free Arabic word with proclitics removed, fewest letters removed
/// first. Handles و/ف, then ب/ل/ك, ال, بال, كال and للـ (li- + al-), in combination, leaving at
/// least two letters.
pub fn arabic_clitic_splits(folded: &str) -> Vec<String> {
    let mut found: Vec<(usize, String)> = Vec::new();
    for conj in AR_CONJ {
        for mid in AR_MID {
            if conj.is_empty() && mid.is_empty() {
                continue;
            }
            let prefix = format!("{conj}{mid}");
            let Some(rest) = folded.strip_prefix(prefix.as_str()) else {
                continue;
            };
            if rest.chars().count() >= AR_MIN_STEM && !found.iter().any(|(_, s)| s == rest) {
                found.push((prefix.chars().count(), rest.to_string()));
            }
        }
    }
    found.sort_by_key(|(removed, _)| *removed);
    found.into_iter().map(|(_, stem)| stem).collect()
}

/// Splits a German compound into known parts, or `None`.
///
/// `is_known` is asked about lowercase candidate parts (the app checks whether the pack has the
/// key). Parts are returned lowercase. Linking elements `-s-` and `-es-` are allowed between
/// parts. Bounded: 2 to [`COMPOUND_MAX_PARTS`] parts, each at least [`COMPOUND_MIN_PART`] letters.
/// Fewer parts win; among equal counts, the longest first part wins
/// (Bahnhofsuhr → bahnhof + uhr, not bahn + hof + uhr).
pub fn split_compound<F: FnMut(&str) -> bool>(word: &str, mut is_known: F) -> Option<Vec<String>> {
    let lower = clean_token(word).to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    if chars.len() < 2 * COMPOUND_MIN_PART || !chars.iter().all(|c| c.is_alphabetic()) {
        return None;
    }
    let mut cache: Vec<(String, bool)> = Vec::new();
    let mut known = |part: &str| -> bool {
        if let Some((_, hit)) = cache.iter().find(|(p, _)| p == part) {
            return *hit;
        }
        let hit = is_known(part);
        cache.push((part.to_string(), hit));
        hit
    };
    (2..=COMPOUND_MAX_PARTS).find_map(|parts| split_into(&chars, 0, parts, &mut known))
}

fn split_into(
    chars: &[char],
    start: usize,
    parts: usize,
    known: &mut dyn FnMut(&str) -> bool,
) -> Option<Vec<String>> {
    let rest = chars.len() - start;
    if parts == 1 {
        let part: String = chars[start..].iter().collect();
        return (rest >= COMPOUND_MIN_PART && known(&part)).then(|| vec![part]);
    }
    if rest < parts * COMPOUND_MIN_PART {
        return None;
    }
    let last_end = chars.len() - (parts - 1) * COMPOUND_MIN_PART;
    for end in (start + COMPOUND_MIN_PART..=last_end).rev() {
        let part: String = chars[start..end].iter().collect();
        if !known(&part) {
            continue;
        }
        for link in ["", "s", "es"] {
            let next = end + link.len();
            let fits = chars[end..].iter().take(link.len()).copied().eq(link.chars());
            if !fits || chars.len() - next < (parts - 1) * COMPOUND_MIN_PART {
                continue;
            }
            if let Some(mut tail) = split_into(chars, next, parts - 1, known) {
                tail.insert(0, part);
                return Some(tail);
            }
        }
    }
    None
}

/// Ordered, de-duplicated key list; a repeated key keeps the rank it was first pushed with.
#[derive(Default)]
struct Keys(Vec<(String, Rank)>);

impl Keys {
    fn push(&mut self, key: String, rank: Rank) {
        if key.is_empty() {
            return;
        }
        match self.0.iter_mut().find(|(k, _)| *k == key) {
            Some((_, existing)) => *existing = (*existing).min(rank),
            None => self.0.push((key, rank)),
        }
    }
}

fn push_folded(out: &mut String, c: char) {
    let folded = match c {
        'à' | 'â' | 'ä' | 'á' | 'ã' | 'å' => "a",
        'À' | 'Â' | 'Ä' | 'Á' | 'Ã' | 'Å' => "A",
        'ç' => "c",
        'Ç' => "C",
        'é' | 'è' | 'ê' | 'ë' => "e",
        'É' | 'È' | 'Ê' | 'Ë' => "E",
        'í' | 'ì' | 'î' | 'ï' => "i",
        'Í' | 'Ì' | 'Î' | 'Ï' => "I",
        'ñ' => "n",
        'Ñ' => "N",
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => "o",
        'Ó' | 'Ò' | 'Ô' | 'Ö' | 'Õ' => "O",
        'ú' | 'ù' | 'û' | 'ü' => "u",
        'Ú' | 'Ù' | 'Û' | 'Ü' => "U",
        'ý' | 'ÿ' => "y",
        'Ý' | 'Ÿ' => "Y",
        'œ' => "oe",
        'Œ' => "OE",
        'æ' => "ae",
        'Æ' => "AE",
        '\u{0300}'..='\u{036F}' => "",
        other => {
            out.push(other);
            return;
        }
    };
    out.push_str(folded);
}

fn is_apostrophe(c: char) -> bool {
    matches!(c, '\'' | '\u{2019}' | '\u{2018}' | '\u{02BC}' | '\u{2032}' | '`' | '\u{00B4}')
}

fn is_invisible(c: char) -> bool {
    matches!(c, '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{2060}' | '\u{FEFF}')
}

fn is_harakah_or_tatweel(c: char) -> bool {
    matches!(c, '\u{064B}'..='\u{0652}' | '\u{0670}' | '\u{0640}')
}

/// Letters, digits and combining marks; everything else is trimmed from token edges.
fn is_word_char(c: char) -> bool {
    c.is_alphanumeric()
        || matches!(c,
            '\u{0300}'..='\u{036F}'
            | '\u{0610}'..='\u{061A}'
            | '\u{064B}'..='\u{065F}'
            | '\u{0670}'
            | '\u{06D6}'..='\u{06DC}'
            | '\u{06DF}'..='\u{06E8}'
            | '\u{06EA}'..='\u{06ED}')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(lang: &str, token: &str) -> Vec<String> {
        lookup_keys(lang, token).into_iter().map(|(k, _)| k).collect()
    }

    fn rank_of(lang: &str, token: &str, key: &str) -> Option<Rank> {
        lookup_keys(lang, token).into_iter().find(|(k, _)| k == key).map(|(_, r)| r)
    }

    #[test]
    fn cleaning_trims_punctuation_and_normalises_apostrophes() {
        assert_eq!(clean_token("«Häuser»,"), "Häuser");
        assert_eq!(clean_token("\"house.\""), "house");
        assert_eq!(clean_token("l’homme"), "l'homme");
        assert_eq!(clean_token("students'"), "students");
        assert_eq!(clean_token("soft\u{00AD}ware"), "software");
        assert_eq!(clean_token("كِتَابٌ،"), "كِتَابٌ");
        assert_eq!(clean_token("—"), "");
        assert!(lookup_keys("en", "...").is_empty());
    }

    #[test]
    fn exact_form_comes_first_then_lowercase() {
        let k = lookup_keys("en", "House,");
        assert_eq!(k[0], ("House".to_string(), Q_EXACT));
        assert_eq!(k[1], ("house".to_string(), Q_FOLDED));
        assert_eq!(index_keys("en", "House"), vec![("House".into(), RANK_EXACT), ("house".into(), RANK_FOLDED)]);
        assert_eq!(index_keys("en", "house"), vec![("house".into(), RANK_EXACT)]);
    }

    #[test]
    fn english_possessive_is_a_split_candidate() {
        assert_eq!(keys("en", "world's"), vec!["world's", "world"]);
        assert_eq!(rank_of("en", "world's", "world"), Some(Q_SPLIT_EXACT));
        assert_eq!(keys("en", "café")[..2], ["café".to_string(), "cafe".to_string()]);
    }

    #[test]
    fn canonically_equivalent_spellings_share_index_and_query_keys() {
        assert_eq!(index_keys("de", "Ha\u{0308}user"), index_keys("de", "Häuser"));
        assert_eq!(lookup_keys("de", "Ha\u{0308}user"), lookup_keys("de", "Häuser"));
        assert_eq!(index_keys("ar", "ا\u{0654}كل"), index_keys("ar", "أكل"));
    }

    #[test]
    fn arabic_proclitics_are_split() {
        let k = keys("ar", "وبالكتاب");
        assert_eq!(k[0], "وبالكتاب");
        assert!(k.contains(&"كتاب".to_string()), "{k:?}");
        assert!(k.contains(&"بالكتاب".to_string()));
        assert!(k.contains(&"الكتاب".to_string()));
        // li- + al- written as للـ.
        assert!(keys("ar", "للكتاب").contains(&"كتاب".to_string()));
        assert!(keys("ar", "فالكتاب").contains(&"كتاب".to_string()));
        assert!(keys("ar", "وكتاب").contains(&"كتاب".to_string()));
        // At least two letters must remain.
        assert!(!keys("ar", "بل").iter().any(|k| k == "ل"));
    }

    #[test]
    fn arabic_vocalised_form_is_kept_then_stripped() {
        let k = lookup_keys("ar", "وَالْكِتَابُ");
        assert_eq!(k[0], ("وَالْكِتَابُ".to_string(), Q_EXACT));
        assert_eq!(k[1], ("والكتاب".to_string(), Q_FOLDED));
        assert!(k.iter().any(|(key, r)| key == "كتاب" && *r == Q_SPLIT_EXACT));
        assert_eq!(fold_case("ar", "كـــتاب"), "كتاب");
    }

    #[test]
    fn arabic_alef_wasla_article_is_split() {
        for token in ["ٱلْكِتَابُ", "وَبِٱلْكِتَابِ", "كَٱلْكِتَابِ"] {
            assert_eq!(rank_of("ar", token, "كتاب"), Some(Q_SPLIT_EXACT));
        }
        assert_eq!(lookup_keys("ar", "ٱلْكِتَابُ")[0], ("ٱلْكِتَابُ".into(), Q_EXACT));
    }

    #[test]
    fn arabic_hamza_aliases_rank_below_exact() {
        let k = lookup_keys("ar", "أكل");
        assert_eq!(k[0], ("أكل".to_string(), Q_EXACT));
        assert_eq!(rank_of("ar", "أكل", "اكل"), Some(Q_ALIAS));
        assert_eq!(alias("ar", "إسلام"), "اسلام");
        assert_eq!(alias("ar", "آخر"), "اخر");
        assert_eq!(alias("ar", "ٱلله"), "الله");
        assert_eq!(alias("ar", "على"), "علي");
        // Standalone hamza stays.
        assert_eq!(alias("ar", "ماء"), "ماء");
        assert_eq!(index_keys("ar", "أَكَلَ"), vec![
            ("أَكَلَ".into(), RANK_EXACT),
            ("أكل".into(), RANK_FOLDED),
            ("اكل".into(), RANK_ALIAS),
        ]);
    }

    #[test]
    fn german_masse_and_masse_keep_their_exact_results_first() {
        assert_eq!(index_keys("de", "Maße"), vec![
            ("Maße".into(), RANK_EXACT),
            ("maße".into(), RANK_FOLDED),
            ("masse".into(), RANK_ALIAS),
        ]);
        assert_eq!(index_keys("de", "Masse"), vec![("Masse".into(), RANK_EXACT), ("masse".into(), RANK_FOLDED)]);
        // Querying either spelling ranks its own exact key first; the other spelling is only
        // reachable through the alias key.
        assert_eq!(keys("de", "Maße"), vec!["Maße", "maße", "masse"]);
        assert_eq!(rank_of("de", "Maße", "masse"), Some(Q_ALIAS));
        assert_eq!(keys("de", "Masse"), vec!["Masse", "masse"]);
        assert_eq!(rank_of("de", "Masse", "masse"), Some(Q_FOLDED));
    }

    #[test]
    fn german_umlauts_keep_exact_form_and_alias_to_digraphs() {
        let k = lookup_keys("de", "Häuser");
        assert_eq!(k[0], ("Häuser".to_string(), Q_EXACT));
        assert_eq!(k[1], ("häuser".to_string(), Q_FOLDED));
        assert_eq!(k[2], ("haeuser".to_string(), Q_ALIAS));
        // Digraph spellings meet the umlaut spelling at the alias key.
        assert_eq!(rank_of("de", "Haeuser", "haeuser"), Some(Q_FOLDED));
        assert_eq!(alias("de", "straße"), "strasse");
        assert_eq!(alias("de", "café"), "cafe");
    }

    #[test]
    fn german_compounds_split_into_known_parts() {
        let words = ["bahnhof", "bahn", "hof", "uhr", "tag", "licht", "haus", "tür", "schlüssel"];
        let known = |w: &str| words.contains(&w);
        assert_eq!(split_compound("Bahnhofsuhr", known), Some(vec!["bahnhof".into(), "uhr".into()]));
        assert_eq!(split_compound("Tageslicht", known), Some(vec!["tag".into(), "licht".into()]));
        assert_eq!(
            split_compound("Haustürschlüssel", known),
            Some(vec!["haus".into(), "tür".into(), "schlüssel".into()])
        );
        // Unknown remainder, too short, or too many parts.
        assert_eq!(split_compound("Bahnhofsxyz", known), None);
        assert_eq!(split_compound("Hofuhr", known), Some(vec!["hof".into(), "uhr".into()]));
        assert_eq!(split_compound("Uhr", known), None);
        assert_eq!(split_compound("Bahnhofhaustürlicht", known), None);
    }

    #[test]
    fn french_elision_is_stripped_after_the_whole_token() {
        assert_eq!(keys("fr", "l'homme"), vec!["l'homme", "homme"]);
        assert_eq!(rank_of("fr", "L’homme", "homme"), Some(Q_SPLIT_EXACT));
        assert_eq!(keys("fr", "aujourd'hui"), vec!["aujourd'hui"]);
        assert_eq!(keys("fr", "qu'il"), vec!["qu'il", "il"]);
        assert_eq!(keys("fr", "jusqu'à")[..2], ["jusqu'à".to_string(), "à".to_string()]);
        assert_eq!(keys("fr", "lorsqu'il")[1], "il");
        assert_eq!(keys("fr", "d'eau")[1], "eau");
    }

    #[test]
    fn french_accents_fold_after_exact_keys() {
        assert_eq!(keys("fr", "côté"), vec!["côté", "cote"]);
        assert_eq!(rank_of("fr", "côté", "cote"), Some(Q_ALIAS));
        assert_eq!(index_keys("fr", "côte"), vec![("côte".into(), RANK_EXACT), ("cote".into(), RANK_ALIAS)]);
        assert_eq!(index_keys("fr", "cote"), vec![("cote".into(), RANK_EXACT)]);
        assert_eq!(fold_accents("ŒUVRE cœur Ægis"), "OEUVRE coeur AEgis");
        // Decomposed accents fold too.
        assert_eq!(fold_accents("co\u{0302}te\u{0301}"), "cote");
        // Elided and accented: whole exact, split exact, then aliases.
        let k = lookup_keys("fr", "l'été");
        assert_eq!(k, vec![
            ("l'été".into(), Q_EXACT),
            ("été".into(), Q_SPLIT_EXACT),
            ("l'ete".into(), Q_ALIAS),
            ("ete".into(), Q_SPLIT_ALIAS),
        ]);
    }

    #[test]
    fn ranks_are_sorted() {
        for (lang, token) in [("fr", "L'Été"), ("ar", "وبالأمس"), ("de", "ÄRGER"), ("en", "Café's")] {
            let k = lookup_keys(lang, token);
            assert!(k.windows(2).all(|w| w[0].1 <= w[1].1), "{lang} {token}: {k:?}");
        }
    }
}
