#[path = "../../src/document_processing/mod.rs"]
pub mod document_processing;
#[path = "../../src/error.rs"]
pub mod error;

pub use document_processing::Format;
use std::io::Write;

pub fn exercise(data: &[u8], format: Format) {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    file.write_all(data).unwrap();
    let _ = document_processing::extract(file.path(), format);
}
