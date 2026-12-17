use crate::error::{AppError, AppResult};
use quick_xml::events::BytesStart;
use std::io::{Read, Seek};
use zip::{ZipArchive, read::ZipFile};

pub(crate) fn open_entry<'a, R: Read + Seek>(zip: &'a mut ZipArchive<R>, name: &str) -> AppResult<ZipFile<'a, R>> {
    let decoded = percent_encoding::percent_decode_str(name).decode_utf8_lossy().into_owned();
    let entry_name = if zip.index_for_name(&decoded).is_some() { decoded } else { name.to_string() };
    let file = zip.by_name(&entry_name)?;
    // Guard against oversized entries before reading their uncompressed bytes.
    if file.size() > 64 * 1024 * 1024 {
        return Err(AppError::Invalid(format!("Entry {name} is too large")));
    }
    Ok(file)
}

pub(crate) fn read_entry_bytes<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str) -> AppResult<Vec<u8>> {
    let file = open_entry(zip, name)?;
    let mut buf = Vec::with_capacity(file.size().min(256 * 1024) as usize);
    file.take(64 * 1024 * 1024 + 1).read_to_end(&mut buf)?;
    if buf.len() > 64 * 1024 * 1024 {
        return Err(AppError::Invalid(format!("Entry {name} is too large")));
    }
    Ok(buf)
}

pub(crate) fn resolve(base_dir: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or(href);
    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for seg in href.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

pub(crate) fn attr(e: &BytesStart, key: &str) -> Option<String> {
    e.attributes().flatten().find_map(|a| {
        (a.key.local_name().as_ref() == key)
            .then(|| a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()))
            .flatten()
    })
}

/// XML readers emit character and predefined entity references separately from text.
pub(crate) fn append_reference(text: &mut String, name: &str) {
    let reference = format!("&{name};");
    match quick_xml::escape::unescape(&reference) {
        Ok(value) => text.push_str(&value),
        Err(_) => text.push_str(&reference),
    }
}

#[test]
fn preserves_unknown_and_decodes_known_references() {
    let mut text = String::new();
    for name in ["vendor", "amp", "#65"] {
        append_reference(&mut text, name);
    }
    assert_eq!(text, "&vendor;&A");
}
