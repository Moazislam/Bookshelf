//! Run seed.py first. Exercise the same parsers without libFuzzer or sanitizers.
use bookshelf_fuzz::{Format, document_processing, exercise};
use std::{fs, path::Path};

fn main() {
    for format in [Format::Epub, Format::Docx, Format::Pptx, Format::Cbz] {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("corpus").join(format.as_str()).join("sample.zip");
        let data = fs::read(&path).unwrap();
        document_processing::extract(&path, format).unwrap();
        exercise(&data, format);
        for n in 0..20 {
            exercise(&data[..data.len() * n / 20], format);
        }
        println!("{format:?} seed and 20 truncations passed");
    }
}
