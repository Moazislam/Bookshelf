use super::zip_util::{attr, open_entry, read_entry_bytes, resolve};
use super::{Chunk, Extracted, clean_meta, text};
use crate::error::{AppError, AppResult};
use quick_xml::NsReader;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, QName, ResolveResult};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use zip::ZipArchive;

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT_WORD: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const STRICT_DRAWING: &str = "http://purl.oclc.org/ooxml/drawingml/main";
const PRESENTATION: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const STRICT_PRESENTATION: &str = "http://purl.oclc.org/ooxml/presentationml/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_REL: &str = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const COMPATIBILITY: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const DC: &str = "http://purl.org/dc/elements/1.1/";
const DC_TERMS: &str = "http://purl.org/dc/terms/";
const CHUNK_TARGET: usize = 3000;

type Zip = ZipArchive<BufReader<File>>;

pub(super) fn extract_docx(path: &Path) -> AppResult<Extracted> {
    let mut zip = ZipArchive::new(BufReader::new(File::open(path)?))?;
    let mut extracted = properties(&mut zip);
    let mut document = BufReader::new(open_entry(&mut zip, "word/document.xml")?);
    let prefix = document.fill_buf()?;
    let paragraphs = if prefix.starts_with(&[0xFF, 0xFE]) || prefix.starts_with(&[0xFE, 0xFF]) {
        // quick-xml streams UTF-8. Decode less common UTF-16 parts before parsing them.
        let mut bytes = Vec::new();
        document.read_to_end(&mut bytes)?;
        word_paragraphs(text::decode(&bytes).as_bytes())?
    } else {
        word_paragraphs(document)?
    };
    extracted.chunks = word_chunks(paragraphs);
    extracted.page_count = Some(extracted.chunks.len() as i64);
    Ok(extracted)
}

pub(super) fn extract_pptx(path: &Path) -> AppResult<Extracted> {
    let mut zip = ZipArchive::new(BufReader::new(File::open(path)?))?;
    let mut extracted = properties(&mut zip);
    let order = slide_order(&read_xml(&mut zip, "ppt/presentation.xml")?)?;
    if !order.is_empty() {
        let rels = relationships(&read_xml(&mut zip, "ppt/_rels/presentation.xml.rels")?)?;
        for (i, id) in order.iter().enumerate() {
            let relationship = rels
                .get(id)
                .filter(|r| r.kind == "slide")
                .ok_or_else(|| AppError::Invalid(format!("Missing PowerPoint slide relationship {id}")))?;
            let path = resolve_part("ppt", &relationship.target);
            let mut text = drawing_text(&read_xml(&mut zip, &path)?, false)?;
            let notes = slide_notes(&mut zip, &path)?;
            if !notes.is_empty() {
                text.push_str("\n\nNotes:\n");
                text.push_str(&notes);
            }
            let n = i + 1;
            extracted.chunks.push(Chunk { locator: n.to_string(), label: Some(format!("Slide {n}")), text });
        }
    }
    extracted.page_count = Some(extracted.chunks.len() as i64);
    Ok(extracted)
}

fn read_xml(zip: &mut Zip, path: &str) -> AppResult<String> {
    Ok(text::decode(&read_entry_bytes(zip, path)?))
}

fn xml_error(error: impl std::fmt::Display) -> AppError {
    AppError::Invalid(format!("Invalid Office document XML: {error}"))
}

fn namespace(result: ResolveResult<'_>) -> &str {
    match result {
        ResolveResult::Bound(Namespace(uri)) => uri,
        _ => "",
    }
}

fn properties(zip: &mut Zip) -> Extracted {
    let mut extracted = read_xml(zip, "docProps/core.xml").ok().and_then(|xml| core_metadata(&xml).ok()).unwrap_or_default();
    extracted.cover = ["docProps/thumbnail.jpeg", "docProps/thumbnail.png"].into_iter().find_map(|path| {
        let bytes = read_entry_bytes(zip, path).ok()?;
        image::load_from_memory(&bytes).ok().map(|_| bytes)
    });
    extracted
}

fn core_metadata(xml: &str) -> AppResult<Extracted> {
    let mut reader = NsReader::from_str(xml);
    let mut extracted = Extracted::default();
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Start(e) => {
                let field = match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                    (DC, "title") => &mut extracted.title,
                    (DC, "creator") => &mut extracted.author,
                    (DC, "description") => &mut extracted.description,
                    (DC_TERMS, "created") => &mut extracted.published,
                    (DC, "language") => &mut extracted.language,
                    _ => continue,
                };
                *field = clean_meta(Some(element_text(&mut reader, e.name())?));
            }
            Event::Eof => return Ok(extracted),
            _ => {}
        }
    }
}

fn element_text(reader: &mut NsReader<&[u8]>, end: QName<'_>) -> AppResult<String> {
    let mut text = String::new();
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Text(value) => text.push_str(&value.xml10_content()),
            Event::GeneralRef(r) => super::zip_util::append_reference(&mut text, &r)?,
            Event::CData(value) => text.push_str(&value.xml10_content()),
            Event::End(e) if e.name() == end => return Ok(text),
            Event::Eof => return Err(xml_error("unexpected end of text element")),
            _ => {}
        }
    }
}

#[derive(Default)]
struct Paragraph {
    text: String,
    heading: bool,
}

fn word_paragraphs(document: impl BufRead) -> AppResult<Vec<Paragraph>> {
    let mut reader = NsReader::from_reader(document);
    reader.config_mut().expand_empty_elements = true;
    let mut buf = Vec::new();
    let mut paragraphs = Vec::<Paragraph>::new();
    let mut active = Vec::<usize>::new();
    let mut in_body = false;
    let mut in_text = false;
    let mut fallback_depth = 0;
    loop {
        let event = reader.read_event_into(&mut buf).map_err(xml_error)?;
        if fallback_depth > 0 {
            match event {
                Event::Start(_) => fallback_depth += 1,
                Event::End(_) => fallback_depth -= 1,
                Event::Eof => return Err(xml_error("unexpected end of fallback element")),
                _ => {}
            }
            buf.clear();
            continue;
        }
        match event {
            Event::Start(e) => match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                (COMPATIBILITY, "Fallback") => fallback_depth = 1,
                (WORD | STRICT_WORD, "body") => in_body = true,
                (WORD | STRICT_WORD, "p") if in_body => {
                    // Reserve the paragraph at its start so nested text boxes follow their containing paragraph.
                    active.push(paragraphs.len());
                    paragraphs.push(Paragraph::default());
                }
                (WORD | STRICT_WORD, name) => {
                    if let Some(&i) = active.last() {
                        let paragraph = &mut paragraphs[i];
                        match name {
                            "t" => in_text = true,
                            "tab" => paragraph.text.push('\t'),
                            "br" | "cr" => paragraph.text.push('\n'),
                            "pStyle" => paragraph.heading = attr(&e, "val").is_some_and(|style| is_heading(&style)),
                            _ => {}
                        }
                    }
                }
                _ => {}
            },
            Event::End(e) => match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                (WORD | STRICT_WORD, "t") => in_text = false,
                (WORD | STRICT_WORD, "p") => {
                    active.pop();
                }
                (WORD | STRICT_WORD, "body") => in_body = false,
                _ => {}
            },
            Event::GeneralRef(r) if in_text => {
                if let Some(&i) = active.last() {
                    super::zip_util::append_reference(&mut paragraphs[i].text, &r)?;
                }
            }
            Event::Text(value) if in_text => {
                if let Some(&i) = active.last() {
                    paragraphs[i].text.push_str(&value.xml10_content());
                }
            }
            Event::CData(value) if in_text => {
                if let Some(&i) = active.last() {
                    paragraphs[i].text.push_str(&value.xml10_content());
                }
            }
            Event::Eof => return Ok(paragraphs),
            _ => {}
        }
        buf.clear();
    }
}

fn is_heading(style: &str) -> bool {
    matches!(
        style.trim().to_ascii_lowercase().as_str(),
        "title" | "heading1" | "heading 1" | "heading2" | "heading 2" | "heading3" | "heading 3"
    )
}

fn word_chunks(paragraphs: Vec<Paragraph>) -> Vec<Chunk> {
    let mut chunks = Vec::<Chunk>::new();
    for (i, p) in paragraphs.into_iter().enumerate() {
        if p.text.trim().is_empty() {
            continue;
        }
        if let Some(chunk) = chunks.last_mut().filter(|chunk| !p.heading && chunk.text.len() + 2 + p.text.len() <= CHUNK_TARGET) {
            chunk.text.push_str("\n\n");
            chunk.text.push_str(&p.text);
        } else {
            let label = if p.heading { clean_meta(Some(p.text.clone())) } else { Some(format!("Section {}", chunks.len() + 1)) };
            chunks.push(Chunk { locator: format!("p{i}"), label, text: p.text });
        }
    }
    chunks
}

fn slide_order(xml: &str) -> AppResult<Vec<String>> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut order = Vec::new();
    let mut in_list = false;
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Start(e) => match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                (PRESENTATION | STRICT_PRESENTATION, "sldIdLst") => in_list = true,
                (PRESENTATION | STRICT_PRESENTATION, "sldId") if in_list => {
                    order.push(slide_id(&reader, &e).ok_or_else(|| xml_error("missing slide ID relationship"))?);
                }
                _ => {}
            },
            Event::End(e)
                if matches!(namespace(reader.resolver().resolve_element(e.name()).0), PRESENTATION | STRICT_PRESENTATION)
                    && e.local_name().as_ref() == "sldIdLst" =>
            {
                in_list = false
            }
            Event::Eof => return Ok(order),
            _ => {}
        }
    }
}

fn slide_id(reader: &NsReader<&[u8]>, element: &BytesStart<'_>) -> Option<String> {
    element.attributes().flatten().find_map(|a| {
        let (ns, name) = reader.resolver().resolve_attribute(a.key);
        if matches!(namespace(ns), REL | STRICT_REL) && name.as_ref() == "id" {
            a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|id| id.into_owned())
        } else {
            None
        }
    })
}

struct Relationship {
    target: String,
    kind: String,
}

fn relationships(xml: &str) -> AppResult<HashMap<String, Relationship>> {
    let mut reader = NsReader::from_str(xml);
    let mut relationships = HashMap::new();
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "Relationship" => {
                if attr(&e, "TargetMode").is_some_and(|mode| mode == "External") {
                    continue;
                }
                if let (Some(id), Some(target), Some(kind)) = (attr(&e, "Id"), attr(&e, "Target"), attr(&e, "Type")) {
                    let kind = kind.rsplit('/').next().unwrap_or_default().to_string();
                    relationships.insert(id, Relationship { target, kind });
                }
            }
            Event::Eof => return Ok(relationships),
            _ => {}
        }
    }
}

fn resolve_part(base_dir: &str, target: &str) -> String {
    resolve(if target.starts_with('/') { "" } else { base_dir }, target)
}

fn slide_notes(zip: &mut Zip, path: &str) -> AppResult<String> {
    let (dir, file) = path.rsplit_once('/').unwrap_or(("", path));
    let rels_path = resolve(dir, &format!("_rels/{file}.rels"));
    let rels_xml = match read_xml(zip, &rels_path) {
        Ok(xml) => xml,
        Err(AppError::Zip(zip::result::ZipError::FileNotFound)) => return Ok(String::new()),
        Err(error) => return Err(error),
    };
    let rels = relationships(&rels_xml)?;
    let Some(notes) = rels.values().find(|r| r.kind == "notesSlide") else { return Ok(String::new()) };
    drawing_text(&read_xml(zip, &resolve_part(dir, &notes.target))?, true)
}

fn drawing_text(xml: &str, notes: bool) -> AppResult<String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut paragraphs = Vec::new();
    let mut paragraph = String::new();
    let mut in_paragraph = false;
    let mut skip_placeholder = false;
    loop {
        match reader.read_event().map_err(xml_error)? {
            Event::Start(e) => match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                (PRESENTATION | STRICT_PRESENTATION, "ph") if notes => {
                    skip_placeholder = attr(&e, "type").is_some_and(|v| matches!(v.as_str(), "dt" | "hdr" | "ftr" | "sldNum"));
                }
                (DRAWING | STRICT_DRAWING, "p") => in_paragraph = true,
                (DRAWING | STRICT_DRAWING, "br") if in_paragraph && !skip_placeholder => paragraph.push('\n'),
                (DRAWING | STRICT_DRAWING, "t") if in_paragraph && !skip_placeholder => {
                    paragraph.push_str(&element_text(&mut reader, e.name())?);
                }
                _ => {}
            },
            Event::End(e) => match (namespace(reader.resolver().resolve_element(e.name()).0), e.local_name().as_ref()) {
                (PRESENTATION | STRICT_PRESENTATION, "sp") => skip_placeholder = false,
                (DRAWING | STRICT_DRAWING, "p") => {
                    if !skip_placeholder {
                        paragraphs.push(std::mem::take(&mut paragraph));
                    }
                    in_paragraph = false;
                }
                _ => {}
            },
            Event::Eof => return Ok(paragraphs.join("\n").trim().to_string()),
            _ => {}
        }
    }
}
