use crate::downloads::ModelFile;

pub struct ModelPack {
    pub id: &'static str,
    pub files: &'static [ModelFile],
    pub recognition: &'static ModelFile,
    pub dictionary: &'static ModelFile,
}

// TODO(release): mirror to the BookShelf GitHub release before shipping
// Revisions pin the official ONNX exports and their matching CTC dictionaries.

pub const DETECTION: ModelFile = ModelFile {
    id: "ppocrv5-mobile-det.onnx",
    url: "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx",
    sha256: "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d",
    size: 4_826_518,
    gzip: false,
};

pub(crate) const CORE_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/ed152b8b495f84de93cda5709d768548a9127622/inference.onnx",
    sha256: "da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092",
    size: 16_534_782,
    gzip: false,
};

pub(crate) const CORE_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_dict.txt",
    sha256: "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b",
    size: 74_012,
    gzip: false,
};

const LATIN_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-latin-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.onnx",
    sha256: "7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498",
    size: 8_042_023,
    gzip: false,
};

const LATIN_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-latin-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_latin_dict.txt",
    sha256: "ccbcc45730b3fbbd9050c5bc74db6a99067141ef1035e3d14889a84a6b9b1aff",
    size: 2_616,
    gzip: false,
};

const CYRILLIC_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-cyrillic-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/cyrillic_PP-OCRv5_mobile_rec_onnx/resolve/2cef88145434beb8afa9dd82d77d799eb1ad7b29/inference.onnx",
    sha256: "5371ee1ddaa7983cc62d0818d99e982b6804638c85e4f960d59a574094e172e5",
    size: 8_048_799,
    gzip: false,
};

const CYRILLIC_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-cyrillic-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_cyrillic_dict.txt",
    sha256: "db40aa52ceb112055be80c694afdf655d5d2c4f7873704524cc16a447ca913ba",
    size: 2_781,
    gzip: false,
};

const ARABIC_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-arabic-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/arabic_PP-OCRv5_mobile_rec_onnx/resolve/14aaedcd75825982689ecf5cd64ab33ee083215a/inference.onnx",
    sha256: "799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110",
    size: 7_998_947,
    gzip: false,
};

const ARABIC_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-arabic-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_arabic_dict.txt",
    sha256: "7f92f7dbb9b75a4787a83bfb4f6d14a8ab515525130c9d40a9036f61cf6999e9",
    size: 2_369,
    gzip: false,
};

const KOREAN_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-korean-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx/resolve/5c6f574b8e2230adf4287b33e736d71b9fabd28e/inference.onnx",
    sha256: "92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08",
    size: 13_418_787,
    gzip: false,
};

const KOREAN_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-korean-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_korean_dict.txt",
    sha256: "a88071c68c01707489baa79ebe0405b7beb5cca229f4fc94cc3ef992328802d7",
    size: 47_451,
    gzip: false,
};

const DEVANAGARI_RECOGNITION: ModelFile = ModelFile {
    id: "ppocrv5-devanagari-mobile-rec.onnx",
    url: "https://huggingface.co/PaddlePaddle/devanagari_PP-OCRv5_mobile_rec_onnx/resolve/251aec19e36739540d35e2cc943f6aa7503b98e5/inference.onnx",
    sha256: "cb789212ce96c69d3e74728ae4309d179281d68cb3945d0616b67cafab41c986",
    size: 7_912_311,
    gzip: false,
};

const DEVANAGARI_DICTIONARY: ModelFile = ModelFile {
    id: "ppocrv5-devanagari-dict.txt",
    url: "https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/b03f46425e8ff4442b268ce449e3eef758146cd4/ppocr/utils/dict/ppocrv5_devanagari_dict.txt",
    sha256: "09c7440bfc5477e5c41052304b6b185aff8c4a5e8b2b4c23c1c706f6fe1ee9fc",
    size: 1_943,
    gzip: false,
};

pub static PACKS: &[ModelPack] = &[
    ModelPack {
        id: "core",
        files: &[DETECTION, CORE_RECOGNITION, CORE_DICTIONARY],
        recognition: &CORE_RECOGNITION,
        dictionary: &CORE_DICTIONARY,
    },
    ModelPack {
        id: "latin",
        files: &[LATIN_RECOGNITION, LATIN_DICTIONARY],
        recognition: &LATIN_RECOGNITION,
        dictionary: &LATIN_DICTIONARY,
    },
    ModelPack {
        id: "cyrillic",
        files: &[CYRILLIC_RECOGNITION, CYRILLIC_DICTIONARY],
        recognition: &CYRILLIC_RECOGNITION,
        dictionary: &CYRILLIC_DICTIONARY,
    },
    ModelPack {
        id: "arabic",
        files: &[ARABIC_RECOGNITION, ARABIC_DICTIONARY],
        recognition: &ARABIC_RECOGNITION,
        dictionary: &ARABIC_DICTIONARY,
    },
    ModelPack {
        id: "korean",
        files: &[KOREAN_RECOGNITION, KOREAN_DICTIONARY],
        recognition: &KOREAN_RECOGNITION,
        dictionary: &KOREAN_DICTIONARY,
    },
    ModelPack {
        id: "devanagari",
        files: &[DEVANAGARI_RECOGNITION, DEVANAGARI_DICTIONARY],
        recognition: &DEVANAGARI_RECOGNITION,
        dictionary: &DEVANAGARI_DICTIONARY,
    },
];

/// Packs compiled into the app with `--features bundled-ocr-models`. `pnpm ocr-models` downloads them
/// into src-tauri/resources/ocr-models and checks them against the hashes above before such a build.
pub const BUNDLED_PACKS: &[&str] = if cfg!(feature = "bundled-ocr-models") { &["core"] } else { &[] };

#[cfg(feature = "bundled-ocr-models")]
macro_rules! bundled_file {
    ($file:expr, $name:literal) => {
        ($file, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/resources/ocr-models/", $name)).as_slice())
    };
}

#[cfg(feature = "bundled-ocr-models")]
pub static BUNDLED_FILES: &[(ModelFile, &[u8])] = &[
    bundled_file!(DETECTION, "ppocrv5-mobile-det.onnx"),
    bundled_file!(CORE_RECOGNITION, "ppocrv5-mobile-rec.onnx"),
    bundled_file!(CORE_DICTIONARY, "ppocrv5-dict.txt"),
];

#[cfg(not(feature = "bundled-ocr-models"))]
pub static BUNDLED_FILES: &[(ModelFile, &[u8])] = &[];

// These codes mirror src/services/ocrLanguages.ts.
pub fn pack_for_language(lang: &str) -> Option<&'static str> {
    match lang {
        "eng" | "chi_sim" => Some("core"),
        "fra" | "deu" | "spa" | "por" | "ita" | "tur" => Some("latin"),
        "rus" => Some("cyrillic"),
        "ara" | "urd" | "fas" => Some("arabic"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest;
    use std::collections::HashSet;

    #[test]
    fn model_manifest_is_consistent() {
        let mut packs = HashSet::new();
        let mut files = HashSet::new();
        for pack in PACKS {
            assert!(packs.insert(pack.id), "duplicate pack {}", pack.id);
            for file in pack.files {
                assert!(files.insert(file.id), "duplicate model file {}", file.id);
                assert!(file.size > 0, "empty model file {}", file.id);
                assert_eq!(file.sha256.len(), 64, "invalid SHA-256 for {}", file.id);
                assert!(file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
            }
            for asset in [pack.recognition, pack.dictionary] {
                assert!(pack.files.iter().any(|file| file.id == asset.id));
            }
        }

        for lang in ["eng", "fra", "deu", "spa", "por", "ita", "rus", "tur", "chi_sim", "ara", "urd", "fas"] {
            let pack = pack_for_language(lang).expect("missing pack for app language");
            assert!(packs.contains(pack), "unknown pack {pack} for {lang}");
        }
        assert_eq!(pack_for_language("unknown"), None);
    }

    #[test]
    fn bundled_files_cover_their_packs_and_match_the_manifest() {
        for id in BUNDLED_PACKS {
            let pack = PACKS.iter().find(|pack| pack.id == *id).expect("unknown bundled pack");
            for file in pack.files {
                assert!(BUNDLED_FILES.iter().any(|(bundled, _)| bundled.id == file.id), "{} is not bundled", file.id);
            }
        }
        for (file, bytes) in BUNDLED_FILES {
            assert!(!file.gzip, "bundled files are stored unpacked");
            assert_eq!(bytes.len() as u64, file.size, "size of bundled {}", file.id);
            let hash = format!("{:x}", sha2::Sha256::digest(bytes));
            assert_eq!(hash, file.sha256, "hash of bundled {}", file.id);
        }
        assert_eq!(BUNDLED_FILES.is_empty(), BUNDLED_PACKS.is_empty());
    }
}
