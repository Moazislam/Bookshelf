//! Local materialization of an existing, synced row. Extraction happens
//! before taking the writer lock. Only publication and indexing need it.
use super::*;
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, Write};

pub(super) fn mark_pdf(db: &Connection, id: &str) -> AppResult<()> {
    db.execute(
        "INSERT OR REPLACE INTO document_cache(document_id,key,value)
        SELECT id,'sync.pdf',hash FROM documents WHERE id=?1",
        [id],
    )?;
    Ok(())
}

pub(super) fn attach(
    db: &Connection,
    id: &str,
    path: &Path,
    size: u64,
    pages: Option<i64>,
    cover: Option<String>,
    pdf: bool,
) -> AppResult<()> {
    // hash already equals the verified digest. Do not rewrite it: the content
    // trigger also watches changes in the derived page count.
    if db.execute(
        "UPDATE documents SET path=?1,missing=0,remote_only=0,file_size=?2,
        page_count=coalesce(?3,page_count),cover_path=coalesce(?4,cover_path),metadata_ready=?5,text_indexed=?5
        WHERE id=?6 AND remote_only=1",
        params![path.to_string_lossy(), i64::try_from(size).map_err(|_| invalid_format())?, pages, cover, !pdf, id],
    )? != 1
    {
        return Err(AppError::Invalid("The book changed during import.".into()));
    }
    if pdf {
        mark_pdf(db, id)?;
    }
    Ok(())
}

pub(crate) struct Prepared {
    format: Format,
    pages: Option<i64>,
    chunks: Vec<dp::Chunk>,
    cover: Option<image::RgbImage>,
    text: Option<File>,
}

fn invalid_format() -> AppError {
    AppError::Invalid("The book does not match its file type.".into())
}

pub(crate) fn prepare(path: &Path, format: Format, active: impl Fn() -> bool) -> AppResult<Prepared> {
    let mut input = File::open(path)?;
    let mut prefix = [0; 1024];
    let n = input.read(&mut prefix)?;
    let header = prefix.get(..n).ok_or_else(invalid_format)?;
    let pdf = header.windows(5).any(|w| w == b"%PDF-");
    let zip = header.starts_with(b"PK\x03\x04");
    let text = match format {
        Format::Pdf if pdf => None,
        // A text about PDFs may well mention the marker further down.
        Format::Txt | Format::Md if !header.starts_with(b"%PDF-") && !zip => {
            input.rewind()?;
            Some(spool(input, path, active)?)
        }
        Format::Epub | Format::Docx | Format::Pptx | Format::Cbz if zip => None,
        _ => return Err(invalid_format()),
    };
    let extracted = if text.is_some() { dp::Extracted::default() } else { dp::extract(path, format)? };
    let cover = extracted.cover.as_deref().and_then(|bytes| cover::thumbnail(bytes).ok());
    Ok(Prepared { format, pages: extracted.page_count, chunks: extracted.chunks, cover, text })
}

// The ordinary text importer reads the complete book. For downloads, spool
// the same UTF-16 locators in bounded blocks, even for a single very long line.
fn spool(mut input: File, path: &Path, active: impl Fn() -> bool) -> AppResult<File> {
    let mut temp = tempfile::tempfile_in(path.parent().ok_or_else(invalid_format)?)?;
    let mut out = BufWriter::new(&mut temp);
    let mut bytes = Vec::with_capacity(64 * 1024 + 4);
    let mut offset = 0usize;
    let mut chunk = String::new();
    let mut start = 0;
    let mut bom = None;
    let mut first = true;
    let mut flush = |start: usize, chunk: &mut String| -> AppResult<()> {
        if !chunk.trim().is_empty() {
            serde_json::to_writer(&mut out, &(start, &*chunk))?;
            out.write_all(b"\n")?;
        }
        chunk.clear();
        Ok(())
    };
    loop {
        if !active() {
            return Err(AppError::Invalid("Download canceled.".into()));
        }
        let read = (&mut input).take(64 * 1024).read_to_end(&mut bytes)?;
        if first {
            first = false;
            if bytes.starts_with(&[255, 254]) || bytes.starts_with(&[254, 255]) {
                bom = Some(bytes.starts_with(&[255, 254]));
                bytes.drain(..2);
            } else if bytes.starts_with(&[239, 187, 191]) {
                bytes.drain(..3);
            }
        }
        let mut end = bytes.len();
        let decoded = if let Some(le) = bom {
            let unit = |pair: &[u8; 2]| if le { u16::from_le_bytes(*pair) } else { u16::from_be_bytes(*pair) };
            // Only the last block can end in half a unit. Import ignores it too.
            let (pairs, _) = bytes.as_chunks::<2>();
            if read != 0 && pairs.last().is_some_and(|pair| (0xd800..=0xdbff).contains(&unit(pair))) {
                end = end.saturating_sub(2);
            }
            char::decode_utf16(pairs.iter().take(end / 2).map(unit)).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER)).collect::<String>()
        } else {
            // Never cut a character in two, also in a file with invalid bytes.
            if read != 0
                && let Some(cut) = bytes.iter().rev().take(3).position(|b| *b >= 0xc0).map(|i| i + 1)
                && let Some(lead) = bytes.iter().rev().nth(cut - 1)
                && cut < lead.leading_ones() as usize
            {
                end -= cut;
            }
            String::from_utf8_lossy(bytes.get(..end).ok_or_else(invalid_format)?).into_owned()
        };
        for line in decoded.split_inclusive('\n') {
            if chunk.is_empty() {
                start = offset;
            }
            offset += line.encode_utf16().count();
            chunk.push_str(line);
            if (chunk.len() >= 3000 && line.ends_with('\n')) || chunk.len() >= 64 * 1024 {
                flush(start, &mut chunk)?;
            }
        }
        bytes.drain(..end);
        if read == 0 {
            break;
        }
    }
    flush(start, &mut chunk)?;
    out.flush()?;
    drop(out);
    temp.rewind()?;
    Ok(temp)
}

fn safe_name(title: &str, format: Format) -> String {
    let stem: String = title.chars().filter(|c| c.is_alphanumeric() || " -_".contains(*c)).take(48).collect();
    let stem = stem.trim();
    let upper = stem.to_ascii_uppercase();
    let reserved = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN" | "CONOUT")
        || ["COM", "LPT"].iter().any(|p| upper.strip_prefix(p).is_some_and(|s| s.chars().next().is_some_and(char::is_numeric)));
    let stem = if reserved || stem.is_empty() { "Book" } else { stem };
    format!("{stem}.{}", format.as_str())
}

impl Prepared {
    pub(crate) fn publish(
        self,
        db: &mut Connection,
        dir: &Path,
        partial: &Path,
        id: &str,
        hash: &str,
        active: impl Fn() -> bool,
    ) -> AppResult<bool> {
        let mut tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let title: Option<String> = tx
            .query_row(
                "SELECT title FROM documents WHERE id=?1 AND remote_only=1 AND hash=?2 AND format=?3 AND file_size=?4",
                params![id, hash, self.format.as_str(), i64::try_from(std::fs::metadata(partial)?.len()).map_err(|_| invalid_format())?],
                |r| r.get(0),
            )
            .optional()?;
        let Some(title) = title else { return Ok(false) };
        let dest = reserve_library_destination(&tx, &dir.join("library"), &safe_name(&title, self.format))?;
        if !active() {
            return Err(AppError::Invalid("Download canceled.".into()));
        }
        let pdf = self.format == Format::Pdf;
        let cover = self
            .cover
            .filter(|_| paths::is_cover_name(&format!("{id}.jpg")))
            .and_then(|thumb| cover::store_cover(&thumb, &dir.join("covers"), id).ok())
            .map(|p| paths::file_name(&p));
        crate::sync::with_mode(&mut tx, "derived", |db| {
            attach(db, id, dest.path(), std::fs::metadata(partial)?.len(), self.pages, cover, pdf)?;
            if !pdf {
                clear_document_text(db, id)?;
                if let Some(text) = self.text {
                    let mut insert = db.prepare("INSERT INTO doc_text (document_id,locator,text) VALUES (?1,?2,?3)")?;
                    for row in serde_json::Deserializer::from_reader(BufReader::new(text)).into_iter::<(usize, String)>() {
                        if !active() {
                            return Err(AppError::Invalid("Download canceled.".into()));
                        }
                        let (start, line) = row?;
                        insert.execute(params![id, start.to_string(), line])?;
                    }
                    set_text_source(db, id, None)?;
                } else {
                    store_imported_text(db, id, &self.chunks)?;
                }
            }
            Ok(())
        })?;
        if !active() {
            return Err(AppError::Invalid("Download canceled.".into()));
        }
        std::fs::rename(partial, dest.path())?;
        if let Err(e) = tx.commit() {
            let _ = std::fs::rename(dest.path(), partial);
            return Err(e.into());
        }
        dest.keep();
        Ok(true)
    }
}

#[cfg(test)]
mod phase5 {
    use super::*;

    #[test]
    fn spooled_text_matches_the_importer_across_blocks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.part");
        let line = "aé😀كتاب \n";
        let long: String = line.repeat(9000);
        let utf16: Vec<u8> = [0xff, 0xfe].into_iter().chain(format!("x{long}").encode_utf16().flat_map(u16::to_le_bytes)).collect();
        // Not UTF-8 at all, cut after a lead byte, and a file with a stray NUL.
        let legacy: Vec<u8> = [0xe3, 0xc7, 0x20, 0xf0, 0x9f, 0x0a].into_iter().cycle().take(150_001).collect();
        let odd = [&utf16[..], &[1]].concat();
        let nul = b"one\0two\nabout %PDF-1.7 files".to_vec();
        for bytes in [long.into_bytes(), utf16, odd, legacy, nul, b"\xef\xbb\xbfmarked".to_vec()] {
            std::fs::write(&path, &bytes).unwrap();
            let prepared = prepare(&path, Format::Txt, || true).unwrap();
            let rows: Vec<(usize, String)> = serde_json::Deserializer::from_reader(BufReader::new(prepared.text.unwrap()))
                .into_iter()
                .collect::<Result<_, _>>()
                .unwrap();
            let expected: Vec<_> =
                dp::text::chunk_text(&dp::text::decode(&bytes)).into_iter().map(|c| (c.locator.parse().unwrap(), c.text)).collect();
            assert!(!rows.is_empty() && rows == expected);
        }
        assert!(prepare(&path, Format::Txt, || false).is_err());
    }

    #[test]
    fn names_built_from_hostile_titles_are_plain_files() {
        for title in ["", "..", "../../CON", "nul", "COM1", "lpt\u{b9}", "C:\\x", "a/b\\c:d*?\"<>|\0.exe", "  . ", &"é".repeat(500)] {
            let name = safe_name(title, Format::Epub);
            let stem = name.strip_suffix(".epub").unwrap();
            assert!(!stem.is_empty() && stem.trim() == stem && name.len() < 200, "{name}");
            assert!(!name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|', '\0']), "{name}");
            assert!(!["con", "nul", "com1", "lpt\u{b9}"].contains(&stem.to_lowercase().as_str()), "{name}");
        }
    }
}
