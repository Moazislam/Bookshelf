use crate::downloads::ModelFile;

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PackKind {
    Translation,
    Dictionary,
}

pub struct LanguagePack {
    pub id: &'static str,
    pub kind: PackKind,
    pub label: &'static str,
    pub files: &'static [ModelFile],
}

#[cfg(test)]
const CDN: &str = "https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/";

// TODO(release): mirror to the lang-models-v1 release
// Firefox's own translation models, as its Remote Settings collection `translations-models` lists
// them (December 2026): the newest release version of each direction, with the shortlist (`lex`)
// Firefox loads to speed translation up. Names, hashes and sizes come from those records; the CDN
// serves each file under a fixed name, uncompressed. (The older GitHub LFS archive is gone.)
macro_rules! cdn {
    ($name:literal, $location:literal, $sha256:literal, $size:literal) => {
        ModelFile {
            id: $name,
            url: concat!("https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/", $location),
            sha256: $sha256,
            size: $size,
            gzip: false,
        }
    };
}

// The dictionary packs, built by .github/workflows/dictpacks.yml from a Wiktionary extract and
// published as the dict-v1 release. Each is gzipped; the hash and size are of the .gz file.
#[cfg(test)]
const RELEASE: &str = "https://github.com/Moazislam/Bookshelf/releases/download/dict-v1/";
macro_rules! release {
    ($name:literal, $asset:literal, $sha256:literal, $size:literal) => {
        ModelFile {
            id: $name,
            url: concat!("https://github.com/Moazislam/Bookshelf/releases/download/dict-v1/", $asset),
            sha256: $sha256,
            size: $size,
            gzip: true,
        }
    };
}

pub static PACKS: &[LanguagePack] = &[
    LanguagePack {
        id: "en-de",
        kind: PackKind::Translation,
        label: "English \u{2194} German",
        files: &[
            // ende 2.1
            cdn!(
                "model.ende.intgemm.alphas.bin",
                "23db71e7-b6d9-45eb-a47d-0290d7d8ef63.bin",
                "8df29d9494d19f47fd5d97c6a73474c6f657e9f81c1a607c431d02befdf3810f",
                31_561_787
            ),
            cdn!(
                "lex.50.50.ende.s2t.bin",
                "bc072b1a-7749-43f7-9fe0-34a6dff10c4a.bin",
                "7ed39f1cffbd68a27ddf05bbfe068de2060f1d7e69f1a20e27ae923551dd7393",
                4_347_672
            ),
            cdn!(
                "vocab.ende.spm",
                "261225ea-5a52-455b-981c-7d09c6e6da3c.spm",
                "69f730becafa48e3bb2c244eab66456877c08959a02f2bd5519b5a3088b62f9c",
                810_073
            ),
            // deen 2.0
            cdn!(
                "model.deen.intgemm.alphas.bin",
                "f44b1b1b-9df6-4ece-971e-0e5ce96fae54.bin",
                "3e6f7c2c2425d10824797270b382bee718ff34af2cab9308841c82ca46dc6f20",
                31_561_787
            ),
            cdn!(
                "lex.50.50.deen.s2t.bin",
                "d0e4efcb-6145-43db-a69e-568904cc2925.bin",
                "113b98460468360cca68c042e1cddf49c4e1931cbb975ed04349c9a3bd607010",
                4_945_796
            ),
            cdn!(
                "vocab.deen.spm",
                "8ad4d93e-21e6-4862-81d5-c1c3a7d0767b.spm",
                "69f730becafa48e3bb2c244eab66456877c08959a02f2bd5519b5a3088b62f9c",
                810_073
            ),
        ],
    },
    LanguagePack {
        id: "en-fr",
        kind: PackKind::Translation,
        label: "English \u{2194} French",
        files: &[
            // enfr 2.0
            cdn!(
                "model.enfr.intgemm.alphas.bin",
                "e0d7f3ee-163a-4b0a-8e44-8b208b39477d.bin",
                "6322e296d4fecfe395a8d5723da4ec37ecbe6d7613bb1dfcf4b28e2a47498b68",
                31_561_787
            ),
            cdn!(
                "lex.50.50.enfr.s2t.bin",
                "293d1823-ff05-48c9-837b-cff8fd33f197.bin",
                "2585ed98d3af0bc949865aedeb390493d591f56870814376e73e4144c41ed059",
                4_372_936
            ),
            cdn!(
                "vocab.enfr.spm",
                "c7c1bcf3-71f6-425a-a6ed-403bd9a0a759.spm",
                "783abf3abe075afdf8d85d233994bef2c3a064e935ab1bed946820aff6ac002a",
                814_404
            ),
            // fren 2.0
            cdn!(
                "model.fren.intgemm.alphas.bin",
                "8ef78b1c-df6c-49fc-8cae-cf8c0c2a6630.bin",
                "15f997bc0d13808b0b0fbd0786e684a3c8a52adcd8071844b76123fdacbf2b90",
                31_561_787
            ),
            cdn!(
                "lex.50.50.fren.s2t.bin",
                "c4d99496-81bf-480f-b0bb-3aebacdcbe8e.bin",
                "87c6752ea908f5f0347c10ac0cf7d80d9c2f4f20c81c90168f3e8230b56d4440",
                4_824_120
            ),
            cdn!(
                "vocab.fren.spm",
                "11ecb9da-60dd-4b39-aa12-27883099294b.spm",
                "783abf3abe075afdf8d85d233994bef2c3a064e935ab1bed946820aff6ac002a",
                814_404
            ),
        ],
    },
    LanguagePack {
        id: "en-ar",
        kind: PackKind::Translation,
        label: "English \u{2194} Arabic",
        files: &[
            // enar 2.2
            cdn!(
                "model.enar.intgemm.alphas.bin",
                "e282aa49-a77e-466e-b1b7-f98f34a9ea58.bin",
                "ae659d7045fc2e5d6ba50583586a5d94ee4358d92c019847e37b57a0e627faa8",
                31_561_787
            ),
            cdn!(
                "lex.50.50.enar.s2t.bin",
                "d821aec4-485b-4747-b643-6e63cda5117d.bin",
                "2b7194817c5dd9225ca90c0d908cc92e1d6d1f45625781a5feb037ac568d6a61",
                3_139_692
            ),
            cdn!(
                "vocab.enar.spm",
                "793d9667-7929-4375-855d-96bbed2f113d.spm",
                "8d93c54aa5e2044c416ec680b5ff9af0227bd698521666e8b1a1ea1b041fbae8",
                863_591
            ),
            // aren 2.2
            cdn!(
                "model.aren.intgemm.alphas.bin",
                "d66f948a-452f-45d4-adc1-e9cb9acb8766.bin",
                "7b7af0282dc5f4d8805b9a298c2fa828967e3f09ca10f1942ebeea0b2cfc12fa",
                31_561_787
            ),
            cdn!(
                "lex.50.50.aren.s2t.bin",
                "856e509e-56c6-4b05-ab20-acd66650eaf0.bin",
                "4b45f14dbea40d368093a13563fc1ca48457ee70c1291c82b206f3baff210081",
                4_627_200
            ),
            cdn!(
                "vocab.aren.spm",
                "2dc6ab68-1f3e-4149-9c7c-d3dc1e6f70c3.spm",
                "51b4ee3f828d10015464523d0b4f5a6c086b0b2a9bde716a581001cf6c260366",
                860_035
            ),
        ],
    },
    LanguagePack {
        id: "dict-en",
        kind: PackKind::Dictionary,
        label: "English dictionary",
        files: &[release!(
            "dict-en-v1.sqlite",
            "dict-en-v1.sqlite.gz",
            "ae5fb4457439c0b57cada72200fa7f07126b0f94acef39435c9885f7c7fb3b8d",
            34_011_769
        )],
    },
    LanguagePack {
        id: "dict-de",
        kind: PackKind::Dictionary,
        label: "German dictionary",
        files: &[release!(
            "dict-de-v1.sqlite",
            "dict-de-v1.sqlite.gz",
            "8f0197021f23c1a705b9b7442b1c54cddae332f8f1660cdb488378e7c4ab6718",
            9_248_634
        )],
    },
    LanguagePack {
        id: "dict-fr",
        kind: PackKind::Dictionary,
        label: "French dictionary",
        files: &[release!(
            "dict-fr-v1.sqlite",
            "dict-fr-v1.sqlite.gz",
            "638c00c6c939b1df35f1e79e2b1b1eb28188cfa2a0fd5ddc60c1a41eb665dc58",
            6_887_787
        )],
    },
    LanguagePack {
        id: "dict-ar",
        kind: PackKind::Dictionary,
        label: "Arabic dictionary",
        files: &[release!(
            "dict-ar-v1.sqlite",
            "dict-ar-v1.sqlite.gz",
            "bf188b48a93c6b85b730ead7ddd21acc59c93ad39aefe710135be1aa9ea7a3a4",
            10_465_933
        )],
    },
];

pub fn pack(id: &str) -> Option<&'static LanguagePack> {
    PACKS.iter().find(|pack| pack.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn manifest_is_consistent() {
        let mut packs = HashSet::new();
        for pack in PACKS {
            assert!(packs.insert(pack.id), "duplicate pack {}", pack.id);
            let mut files = HashSet::new();
            for file in pack.files {
                assert!(files.insert(file.id), "duplicate file {}", file.id);
                match pack.kind {
                    PackKind::Translation => assert!(!file.gzip && file.url.starts_with(CDN)),
                    PackKind::Dictionary => assert!(file.gzip && file.url.starts_with(RELEASE)),
                }
                assert!(file.size > 0);
                assert_eq!(file.sha256.len(), 64);
                assert!(file.sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
            }
        }
    }
}
