use super::{Chunk, Extracted, clean_meta, cover::is_image_name, html};
use super::zip_util::{attr, read_entry_bytes, resolve};
use crate::error::{AppError, AppResult};
use quick_xml::Reader;
use quick_xml::events::{BytesStart, Event};
use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use zip::ZipArchive;

type Zip = ZipArchive<std::io::BufReader<File>>;

struct ManifestItem {
    href: String,
    media_type: String,
    properties: String,
}

#[derive(Default)]
struct Opf {
    title: Option<String>,
    creators: Vec<String>,
    description: Option<String>,
    publisher: Option<String>,
    date: Option<String>,
    language: Option<String>,
    cover_id: Option<String>,
    manifest: HashMap<String, ManifestItem>,
    spine: Vec<String>,
}

fn load_package(zip: &mut Zip) -> AppResult<(String, Opf)> {
    let container = read_entry_string(zip, "META-INF/container.xml")
        .map_err(|_| AppError::Invalid("Not a valid EPUB: missing container.xml".into()))?;
    let opf_path = rootfile_path(&container)
        .ok_or_else(|| AppError::Invalid("Not a valid EPUB: no rootfile".into()))?;
    let opf_dir = match opf_path.rfind('/') {
        Some(i) => opf_path[..=i].to_string(),
        None => String::new(),
    };
    let opf = parse_opf(&read_entry_string(zip, &opf_path)?);
    Ok((opf_dir, opf))
}

pub fn extract(path: &Path) -> AppResult<Extracted> {
    let mut zip = ZipArchive::new(std::io::BufReader::new(File::open(path)?))?;
    let (opf_dir, opf) = load_package(&mut zip)?;

    let cover = find_cover(&opf).and_then(|href| read_entry_bytes(&mut zip, &resolve(&opf_dir, &href)).ok());

    let mut chunks = Vec::new();
    for (i, idref) in opf.spine.iter().enumerate() {
        let Some(item) = opf.manifest.get(idref) else { continue };
        if !item.media_type.contains("html") {
            continue;
        }
        let full = resolve(&opf_dir, &item.href);
        let Ok(markup) = read_entry_string(&mut zip, &full) else { continue };
        let text = html::to_text(&markup);
        if text.trim().is_empty() {
            continue;
        }
        let label = html::first_heading(&markup).or_else(|| Some(format!("Section {}", i + 1)));
        // Locator is the spine href (relative to the OPF) which epub.js can display directly.
        chunks.push(Chunk { locator: item.href.clone(), label, text });
    }

    Ok(Extracted {
        title: clean_meta(opf.title),
        author: clean_meta(Some(opf.creators.join(", "))),
        description: clean_meta(opf.description.map(|d| html::to_text(&d))),
        publisher: clean_meta(opf.publisher),
        published: clean_meta(opf.date),
        language: clean_meta(opf.language),
        page_count: Some(opf.spine.len() as i64),
        cover,
        chunks,
    })
}

/// Read just the spine document pointed to by a saved epub.js location.
pub(crate) fn section_heading(path: &Path, locator: &str) -> AppResult<Option<String>> {
    let spine_step = locator.strip_prefix("epubcfi(/")
        .and_then(|cfi| cfi.split_once('!'))
        .and_then(|(base, _)| base.split_once('/'))
        .and_then(|(_, step)| step.split('[').next())
        .and_then(|step| step.parse::<usize>().ok());
    let Some(step) = spine_step.filter(|step| *step >= 2 && *step % 2 == 0) else { return Ok(None) };
    // A CFI encodes zero-based element positions as 2, 4, 6, …
    let mut zip = ZipArchive::new(std::io::BufReader::new(File::open(path)?))?;
    let (directory, opf) = load_package(&mut zip)?;
    let Some(item) = opf.spine.get(step / 2 - 1).and_then(|id| opf.manifest.get(id)) else { return Ok(None) };
    if !item.media_type.contains("html") {
        return Ok(None);
    }
    let markup = read_entry_string(&mut zip, &resolve(&directory, &item.href))?;
    Ok(clean_meta(html::first_heading(&markup)))
}

fn read_entry_string(zip: &mut Zip, name: &str) -> AppResult<String> {
    let bytes = read_entry_bytes(zip, name)?;
    Ok(super::text::decode(&bytes))
}

fn rootfile_path(container: &str) -> Option<String> {
    let mut reader = Reader::from_str(container);
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == "rootfile" => {
                return attr(&e, "full-path");
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

fn parse_opf(xml: &str) -> Opf {
    let mut opf = Opf::default();
    let mut reader = Reader::from_str(xml);
    let mut current: Option<String> = None;
    let mut text = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.local_name().as_ref().to_string();
                handle_element(&mut opf, &name, &e);
                if matches!(name.as_str(), "title" | "creator" | "description" | "publisher" | "date" | "language") {
                    current = Some(name);
                    text.clear();
                }
            }
            Ok(Event::Empty(e)) => {
                let name = e.local_name().as_ref().to_string();
                handle_element(&mut opf, &name, &e);
            }
            Ok(Event::Text(t)) if current.is_some() => text.push_str(&t.xml10_content()),
            Ok(Event::CData(t)) if current.is_some() => text.push_str(&t.xml10_content()),
            Ok(Event::GeneralRef(r)) if current.is_some() => {
                let _ = super::zip_util::append_reference(&mut text, &r);
            }
            Ok(Event::End(_)) => {
                if let Some(name) = current.take() {
                    let v = text.trim().to_string();
                    if !v.is_empty() {
                        match name.as_str() {
                            "title" if opf.title.is_none() => opf.title = Some(v),
                            "creator" => opf.creators.push(v),
                            "description" if opf.description.is_none() => opf.description = Some(v),
                            "publisher" if opf.publisher.is_none() => opf.publisher = Some(v),
                            "date" if opf.date.is_none() => opf.date = Some(v),
                            "language" if opf.language.is_none() => opf.language = Some(v),
                            _ => {}
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    opf
}

fn handle_element(opf: &mut Opf, name: &str, e: &BytesStart) {
    match name {
        "item" => {
            if let (Some(id), Some(href)) = (attr(e, "id"), attr(e, "href")) {
                opf.manifest.insert(
                    id,
                    ManifestItem {
                        href,
                        media_type: attr(e, "media-type").unwrap_or_default(),
                        properties: attr(e, "properties").unwrap_or_default(),
                    },
                );
            }
        }
        "itemref" => {
            if let Some(idref) = attr(e, "idref") {
                opf.spine.push(idref);
            }
        }
        "meta" => {
            if attr(e, "name").as_deref() == Some("cover") {
                opf.cover_id = attr(e, "content");
            }
        }
        _ => {}
    }
}

fn find_cover(opf: &Opf) -> Option<String> {
    if let Some(item) = opf.manifest.values().find(|i| i.properties.split_whitespace().any(|p| p == "cover-image")) {
        return Some(item.href.clone());
    }
    if let Some(item) = opf.cover_id.as_ref().and_then(|id| opf.manifest.get(id)) {
        if item.media_type.starts_with("image/") || is_image_name(&item.href) {
            return Some(item.href.clone());
        }
    }
    opf.manifest
        .iter()
        .find(|(id, i)| id.to_ascii_lowercase().contains("cover") && i.media_type.starts_with("image/"))
        .or_else(|| opf.manifest.iter().find(|(_, i)| i.href.to_ascii_lowercase().contains("cover") && i.media_type.starts_with("image/")))
        .map(|(_, i)| i.href.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_relative_paths() {
        assert_eq!(resolve("OEBPS/", "Text/ch1.xhtml#a"), "OEBPS/Text/ch1.xhtml");
        assert_eq!(resolve("OEBPS/Text/", "../Images/c.jpg"), "OEBPS/Images/c.jpg");
        assert_eq!(resolve("", "c.jpg"), "c.jpg");
    }
    #[test]
    fn keeps_xml_references_and_mixed_scripts_in_titles() {
        let opf = parse_opf("<package><metadata><title>Art &amp; &#x643;تاب</title></metadata></package>");
        assert_eq!(opf.title.as_deref(), Some("Art & كتاب"));
    }
    #[test]
    fn parses_opf() {
        let xml = r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>My Book</dc:title><dc:creator>Ann</dc:creator><dc:creator>Bob</dc:creator><meta name="cover" content="img"/></metadata>
            <manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="img" href="cover.jpg" media-type="image/jpeg"/></manifest>
            <spine><itemref idref="c1"/></spine></package>"#;
        let opf = parse_opf(xml);
        assert_eq!(opf.title.as_deref(), Some("My Book"));
        assert_eq!(opf.creators, vec!["Ann", "Bob"]);
        assert_eq!(opf.spine, vec!["c1"]);
        assert_eq!(find_cover(&opf).as_deref(), Some("cover.jpg"));
    }
}
