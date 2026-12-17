#![no_main]
use bookshelf_fuzz::{exercise, Format};
libfuzzer_sys::fuzz_target!(|data: &[u8]| exercise(data, Format::Pptx));
