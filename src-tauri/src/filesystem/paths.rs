use crate::document_processing::Format;
use crate::error::{AppError, AppResult};
use std::path::{Path, PathBuf};

/// Canonicalise and validate a path the frontend asked us to import or relink.
pub fn validate_document_path(raw: &str) -> AppResult<(PathBuf, Format)> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err(AppError::Invalid(format!("Not an absolute path: {raw}")));
    }
    let canonical = dunce_canonicalize(path)?;
    let meta = std::fs::metadata(&canonical)?;
    if !meta.is_file() {
        return Err(AppError::Invalid(format!("Not a file: {raw}")));
    }
    if meta.len() == 0 {
        return Err(AppError::Invalid("File is empty".into()));
    }
    let format =
        Format::from_path(&canonical).ok_or_else(|| AppError::Invalid(format!("Unsupported file type: {}", file_name(&canonical))))?;
    Ok((canonical, format))
}

/// Expand a mix of files and folders into a flat list of supported files.
pub fn expand_import_paths(raw: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for r in raw {
        let p = Path::new(r);
        if p.is_dir() {
            for entry in walkdir::WalkDir::new(p).follow_links(false).into_iter().flatten() {
                if entry.file_type().is_file() && Format::from_path(entry.path()).is_some() {
                    out.push(entry.into_path());
                }
            }
        } else {
            out.push(p.to_path_buf());
        }
    }
    out.sort();
    out.dedup();
    out
}

/// `std::fs::canonicalize` on Windows returns `\\?\` verbatim paths, which are
/// awkward to display and to compare. Strip the prefix when it is safe to.
pub fn dunce_canonicalize(p: &Path) -> AppResult<PathBuf> {
    let c = std::fs::canonicalize(p)?;
    #[cfg(windows)]
    {
        let s = c.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\")
            && !rest.starts_with("UNC\\")
            && rest.len() < 260
        {
            return Ok(PathBuf::from(rest));
        }
    }
    Ok(c)
}

pub fn file_name(p: &Path) -> String {
    p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn file_stem_title(p: &Path) -> String {
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let t = stem.replace(['_'], " ");
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { "Untitled".into() } else { t }
}

/// An empty placeholder or copy owned by an import until it is registered.
pub(crate) struct ReservedDestination {
    path: PathBuf,
    kept: bool,
}

impl ReservedDestination {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn keep(mut self) -> PathBuf {
        self.kept = true;
        std::mem::take(&mut self.path)
    }
}

impl Drop for ReservedDestination {
    fn drop(&mut self) {
        if self.kept {
            return;
        }
        // Windows copies the source's read-only attribute and refuses to unlink
        // such a file until the attribute is cleared on our copy.
        #[cfg(windows)]
        if let Ok(meta) = std::fs::symlink_metadata(&self.path)
            && meta.file_type().is_file()
            && meta.permissions().readonly()
        {
            let mut permissions = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false, reason = "Only runs on Windows for a file reserved by this import")]
            permissions.set_readonly(false);
            let _ = std::fs::set_permissions(&self.path, permissions);
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Claim a free name inside `dir` ("book.pdf", then "book (1).pdf", …) by
/// creating an empty file there. Creation is atomic (`create_new`), so two
/// imports running at once can never be handed the same name; the caller then
/// fills the claimed file (copy into it, or rename its own temp file over it).
pub(crate) fn reserve_destination(dir: &Path, name: &str, is_taken: impl Fn(&Path) -> bool) -> std::io::Result<ReservedDestination> {
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for i in 0u32.. {
        let candidate = if i == 0 { dir.join(name) } else { dir.join(format!("{stem} ({i}){ext}")) };
        if is_taken(&candidate) {
            continue;
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(_) => return Ok(ReservedDestination { path: candidate, kept: false }),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// Covers are stored as `<document id>.jpg` directly inside the covers folder
/// (see `cover::save_cover`). Anything else, such as a path with separators,
/// `..` or a drive letter from a tampered backup, is rejected.
pub fn is_cover_name(name: &str) -> bool {
    name.strip_suffix(".jpg")
        .is_some_and(|stem| !stem.is_empty() && stem.len() <= 64 && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

pub(crate) fn is_document_cover(id: &str, name: &str) -> bool {
    is_cover_name(name) && name.strip_suffix(".jpg") == Some(id)
}

/// The cover file for a stored cover name, but only when the name has the
/// app's own format and the entry is a regular file (not a symlink) directly
/// inside `covers_dir`. Symlinks are not followed.
pub fn cover_file(covers_dir: &Path, id: &str, name: &str) -> Option<PathBuf> {
    if !is_document_cover(id, name) {
        return None;
    }
    let path = covers_dir.join(name);
    let meta = std::fs::symlink_metadata(&path).ok()?;
    meta.file_type().is_file().then_some(path)
}

/// Only allow writing exports with known, harmless extensions.
pub fn validate_export_path(raw: &str, allowed: &[&str]) -> AppResult<PathBuf> {
    let p = PathBuf::from(raw);
    if !p.is_absolute() {
        return Err(AppError::Invalid("Export path must be absolute".into()));
    }
    let ext = p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    if !allowed.contains(&ext.as_str()) {
        return Err(AppError::Invalid(format!("Exports must be one of: {}", allowed.join(", "))));
    }
    Ok(p)
}
