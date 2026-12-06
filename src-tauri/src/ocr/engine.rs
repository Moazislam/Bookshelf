use crate::downloads::installed;
use super::models::{DETECTION, PACKS, pack_for_language};
use crate::commands::ocr::{OcrLine, OcrPage};
use crate::error::{AppError, AppResult};
use image::{DynamicImage, Rgb, RgbImage};
use oar_ocr::core::config::OrtSessionConfig;
use oar_ocr::oarocr::{OAROCR, OAROCRBuilder, ReadingOrder};
use std::path::Path;
use std::time::Instant;
use unicode_bidi::{BidiClass, BidiInfo, Level, bidi_class};

pub(crate) struct CachedEngine {
    pub(crate) packs: Vec<&'static str>,
    pub(crate) engine: Engine,
    pub(crate) last_used: Instant,
}

pub(crate) struct Engine {
    recognisers: Vec<(&'static str, OAROCR)>,
}

pub(crate) fn recognition_packs(langs: &[String]) -> AppResult<Vec<&'static str>> {
    if langs.is_empty() {
        return Err(AppError::Invalid("Select an OCR language".into()));
    }
    let mut packs = langs
        .iter()
        .map(|lang| {
            pack_for_language(lang).ok_or_else(|| {
                AppError::Invalid(format!("Enhanced recognition does not support {lang}"))
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    packs.sort_unstable();
    packs.dedup();
    Ok(packs)
}

/// Why enhanced recognition cannot run here, or `None` when it can. Checked before any ONNX
/// Runtime call, because ort panics (and the release build aborts) instead of returning an error.
pub(crate) fn unsupported_reason() -> Option<String> {
    // The prebuilt ONNX Runtime can fault on older x86_64 CPUs before returning an error.
    #[cfg(target_arch = "x86_64")]
    if !std::is_x86_feature_detected!("avx2") {
        return Some("Enhanced text recognition requires AVX2 on this CPU".into());
    }
    #[cfg(target_os = "android")]
    if let Err(err) = load_onnx_runtime() {
        return Some(err.clone());
    }
    None
}

/// Android uses ort's `load-dynamic`: `libonnxruntime.so` from the onnxruntime-android AAR is
/// packaged next to libbookshelf_lib.so, and the app's linker namespace resolves the bare name
/// there (also when the libraries stay inside the APK). Loading it explicitly turns a missing or
/// too old library into an error; otherwise ort's first call would panic. The result is kept,
/// because a library that failed to load will not load later in the same process either.
#[cfg(target_os = "android")]
fn load_onnx_runtime() -> Result<(), &'static String> {
    static LOADED: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
    LOADED
        .get_or_init(|| {
            ort::init_from("libonnxruntime.so")
                .map(drop)
                .map_err(|err| format!("Could not load ONNX Runtime: {err}"))
        })
        .as_ref()
        .map(|_| ())
}

impl Engine {
    pub(crate) fn new(dir: &Path, packs: &[&'static str]) -> AppResult<Self> {
        if let Some(reason) = unsupported_reason() {
            return Err(AppError::Other(reason));
        }
        let mut recognisers = Vec::with_capacity(packs.len());
        // Limit each session's pool so a background OCR job leaves CPU for the reader. Phones get
        // 2: past that, little cores and thermal throttling add heat and UI jank, not speed.
        let max_threads = if cfg!(target_os = "android") { 2 } else { 4 };
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(max_threads));
        for id in packs {
            let pack = PACKS
                .iter()
                .find(|pack| pack.id == *id)
                .ok_or_else(|| AppError::Invalid(format!("Unknown OCR pack {id}")))?;
            if !installed(dir, pack.files) || !dir.join(DETECTION.id).is_file() {
                return Err(AppError::NotFound(format!(
                    "OCR models are missing for {id}"
                )));
            }
            let recogniser = OAROCRBuilder::new(
                dir.join(DETECTION.id),
                dir.join(pack.recognition.id),
                dir.join(pack.dictionary.id),
            )
            .reading_order(ReadingOrder::TextColumns)
            .ort_session(OrtSessionConfig::new().with_intra_threads(threads))
            .build()
            .map_err(|err| AppError::Other(format!("Could not load OCR pack {id}: {err}")))?;
            recognisers.push((pack.id, recogniser));
        }
        Ok(Self { recognisers })
    }

    pub(crate) fn recognise(&self, image: DynamicImage) -> AppResult<OcrPage> {
        let rgb = on_white(image);
        let (width, height) = rgb.dimensions();
        let mut regions: Vec<Region> = Vec::new();
        let mut rgb = Some(rgb);
        for (index, (pack, recogniser)) in self.recognisers.iter().enumerate() {
            let input = if index + 1 == self.recognisers.len() {
                rgb.take().unwrap()
            } else {
                rgb.as_ref().unwrap().clone()
            };
            let result = recogniser
                .predict_with_rows(vec![input])
                .map_err(|err| AppError::Other(format!("Enhanced recognition failed: {err}")))?
                .pop()
                .ok_or_else(|| AppError::Other("Enhanced recognition returned no page".into()))?;

            for (row, region) in result.row_ids.into_iter().zip(result.page.text_regions) {
                let Some(rect) = normalise(region.bounding_box.aabb(), width, height) else {
                    continue;
                };
                let text = region.text.as_deref().unwrap_or("").trim();
                let conf = region
                    .confidence
                    .filter(|score| score.is_finite())
                    .unwrap_or(0.0);
                let text = if *pack == "arabic" {
                    logical_arabic(text)
                } else {
                    text.to_owned()
                };
                let line = OcrLine {
                    x: rect[0],
                    y: rect[1],
                    w: rect[2],
                    h: rect[3],
                    text,
                    conf,
                };

                // Every recogniser uses the same detector. Keep the geometry and reading
                // order from the first pass and take the best text for each region.
                if index > 0
                    && let Some(existing) = regions.iter_mut().find(|item| item.rect == rect)
                {
                    if !line.text.is_empty()
                        && (existing.line.text.is_empty() || conf > existing.line.conf)
                    {
                        existing.line.text = line.text;
                        existing.line.conf = conf;
                    }
                } else {
                    regions.push(Region { row, rect, line });
                }
            }
        }
        Ok(finish_page(regions))
    }
}

fn on_white(image: DynamicImage) -> RgbImage {
    if image.color().has_alpha() {
        let rgba = image.into_rgba8();
        RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
            let [r, g, b, a] = rgba.get_pixel(x, y).0;
            let a = u16::from(a);
            Rgb([r, g, b].map(|c| ((u16::from(c) * a + 255 * (255 - a) + 127) / 255) as u8))
        })
    } else {
        image.into_rgb8()
    }
}

fn logical_arabic(text: &str) -> String {
    // The Arabic export emits visual order. Keep embedded Latin and numeric runs intact.
    if !text
        .chars()
        .any(|c| matches!(bidi_class(c), BidiClass::R | BidiClass::AL))
    {
        return text.to_owned();
    }
    let bidi = BidiInfo::new(text, Some(Level::rtl()));
    bidi.paragraphs
        .iter()
        .map(|paragraph| bidi.reorder_line(paragraph, paragraph.range.clone()))
        .collect()
}

fn normalise((x1, y1, x2, y2): (f32, f32, f32, f32), width: u32, height: u32) -> Option<[f32; 4]> {
    let x = (x1 / width as f32).clamp(0.0, 1.0);
    let y = (y1 / height as f32).clamp(0.0, 1.0);
    let w = (x2 / width as f32).clamp(0.0, 1.0) - x;
    let h = (y2 / height as f32).clamp(0.0, 1.0) - y;
    (width > 0 && height > 0 && w > 0.0 && h > 0.0).then_some([x, y, w, h])
}

struct Region {
    row: usize,
    rect: [f32; 4],
    line: OcrLine,
}

fn finish_page(mut regions: Vec<Region>) -> OcrPage {
    regions.retain(|region| !region.line.text.is_empty());
    // OAR's reading order supplies column-aware row ids. A row can contain several
    // detected boxes if the text has a wide space or an inline ornament.
    regions.sort_by(|a, b| {
        a.row
            .cmp(&b.row)
            .then_with(|| a.line.x.total_cmp(&b.line.x))
    });
    let mut lines: Vec<OcrLine> = Vec::new();
    let mut last_row = None;
    for Region { row, line, .. } in regions {
        if let Some(previous) = lines.last_mut().filter(|_| last_row == Some(row)) {
            let right = (previous.x + previous.w).max(line.x + line.w);
            let bottom = (previous.y + previous.h).max(line.y + line.h);
            previous.y = previous.y.min(line.y);
            previous.w = right - previous.x;
            previous.h = bottom - previous.y;
            previous.conf = previous.conf.min(line.conf);
            previous.text.push(' ');
            previous.text.push_str(&line.text);
        } else {
            lines.push(line);
            last_row = Some(row);
        }
    }
    let mut heights: Vec<f32> = lines.iter().map(|line| line.h).collect();
    heights.sort_by(f32::total_cmp);
    let median = match heights.len() {
        0 => 0.0,
        n => (heights[(n - 1) / 2] + heights[n / 2]) / 2.0,
    };
    let mut text = String::new();
    for (index, line) in lines.iter().enumerate() {
        if index > 0 {
            let prior = &lines[index - 1];
            text.push('\n');
            if line.y - (prior.y + prior.h) > 1.5 * median {
                text.push('\n');
            }
        }
        text.push_str(&line.text);
    }
    OcrPage { text, lines }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn region(row: usize, bounds: (f32, f32, f32, f32), text: &str) -> Region {
        let rect = normalise(bounds, 200, 100).unwrap();
        let [x, y, w, h] = rect;
        Region {
            row,
            rect,
            line: OcrLine {
                x,
                y,
                w,
                h,
                text: text.into(),
                conf: 0.9,
            },
        }
    }

    #[test]
    fn orders_and_normalises_lines_with_paragraphs() {
        let page = finish_page(vec![
            region(1, (10.0, 21.0, 100.0, 31.0), "second"),
            region(0, (70.0, 5.0, 100.0, 15.0), "line"),
            region(2, (10.0, 60.0, 230.0, 70.0), "New paragraph"),
            region(0, (-5.0, 5.0, 50.0, 15.0), "First"),
        ]);
        assert_eq!(page.text, "First line\nsecond\n\nNew paragraph");
        assert_eq!(page.lines.len(), 3);
        assert_eq!(page.lines[0].x, 0.0);
        assert_eq!(page.lines[0].y, 0.05);
        assert_eq!(page.lines[0].w, 0.5);
        assert!((page.lines[0].h - 0.1).abs() < 1e-6);
        assert_eq!(page.lines[2].x + page.lines[2].w, 1.0);
        assert!(normalise((1.0, 1.0, 1.0, 5.0), 200, 100).is_none());
    }

    #[test]
    fn arabic_visual_order_preserves_latin_and_digits() {
        assert_eq!(logical_arabic("123 ابحرم"), "مرحبا 123");
        assert_eq!(logical_arabic("PaddleOCR 123"), "PaddleOCR 123");
    }

    #[test]
    #[ignore = "set BOOKSHELF_OCR_MODELS to the installed ocr-models directory, then run this test with --ignored"]
    fn recognises_rendered_text() {
        let Some(dir) = std::env::var_os("BOOKSHELF_OCR_MODELS") else {
            eprintln!("Skipping OCR inference: BOOKSHELF_OCR_MODELS is unset");
            return;
        };
        let dir = Path::new(&dir);
        let core = PACKS.iter().find(|pack| pack.id == "core").unwrap();
        if !installed(dir, core.files) {
            eprintln!("Skipping OCR inference: the core pack is missing from {dir:?}");
            return;
        }
        // Draw HELLO with a tiny bitmap font so the test does not depend on installed fonts.
        let glyphs = [
            [
                0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001,
            ],
            [
                0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111,
            ],
            [
                0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111,
            ],
            [
                0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111,
            ],
            [
                0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
            ],
        ];
        let mut image = RgbImage::from_pixel(280, 110, Rgb([255; 3]));
        let scale = 6;
        for (glyph_index, glyph) in glyphs.iter().enumerate() {
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if bits & (1 << (4 - col)) != 0 {
                        let x = 45 + (glyph_index as u32 * 6 + col) * scale;
                        let y = 30 + row as u32 * scale;
                        for dy in 0..scale {
                            for dx in 0..scale {
                                image.put_pixel(x + dx, y + dy, Rgb([0; 3]));
                            }
                        }
                    }
                }
            }
        }
        let page = Engine::new(dir, &["core"])
            .unwrap()
            .recognise(image.into())
            .unwrap();
        assert!(
            page.text.to_uppercase().contains("HELLO"),
            "{:?}",
            page.text
        );
        assert!(!page.lines.is_empty());
    }
}
