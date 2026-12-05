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
    let mut file = open_entry(zip, name)?;
    let mut buf = Vec::with_capacity(file.size() as usize);
    file.read_to_end(&mut buf)?;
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
        (a.key.local_name().as_ref() == key.as_bytes()).then(|| a.unescape_value().ok().map(|v| v.into_owned())).flatten()
    })
}
