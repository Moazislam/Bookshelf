# Third-party notices

BookShelf is MIT licensed (see `LICENSE`). It includes, or downloads at the user's request,
the following third-party components under their own licences. npm and Cargo dependencies
are listed with their licences in `pnpm-lock.yaml` and `src-tauri/Cargo.lock`.

## Bergamot translator (WebAssembly build and JavaScript glue)

- Files: `src/features/translate/vendor/bergamot-translator.wasm`,
  `src/features/translate/vendor/bergamot-translator.js`
- Source: Mozilla Firefox, `toolkit/components/translations/bergamot-translator/`
  (release v0.6.0, revision `1de4a085d3a7afb625c51a60aabb5ad298e4059f`), built from
  <https://github.com/mozilla/translations> and <https://github.com/browsermt/bergamot-translator>.
- Licence: Mozilla Public License 2.0, full text in `src/features/translate/vendor/LICENSE`.
  The files are unmodified; their source is available at the URLs in
  `src/features/translate/vendor/README.md`.

## Firefox Translations models (downloaded, not bundled)

- The English ↔ German, French and Arabic language packs are Mozilla's translation models,
  fetched from Firefox's Remote Settings CDN only when the user downloads a pack.
- Licence: Mozilla Public License 2.0, as published in
  <https://github.com/mozilla/firefox-translations-models>.

## PaddleOCR PP-OCRv5 models (core pack bundled, other packs downloaded)

- Release builds include the `core` pack inside the app: `ppocrv5-mobile-det.onnx`,
  `ppocrv5-mobile-rec.onnx` and `ppocrv5-dict.txt`, the official ONNX exports from
  <https://huggingface.co/PaddlePaddle> and the dictionary from
  <https://github.com/PaddlePaddle/PaddleOCR>, at the revisions and SHA-256 hashes pinned in
  `src-tauri/src/ocr/models.rs`. The Latin, Cyrillic and Arabic packs are fetched from the same
  sources only when the user downloads them. The files are unmodified.
- Licence: Apache License 2.0, <https://www.apache.org/licenses/LICENSE-2.0>, as published with
  PaddleOCR (<https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE>).

## Liberation Sans 1.07.4 (PDF.js standard fonts)

BookShelf includes four Liberation Sans fonts from PDF.js. The build copies them from
`pdfjs-dist/standard_fonts` to `public/pdfjs/standard_fonts` and packages them in
`dist/pdfjs/standard_fonts`. The fonts are licensed under GPLv2 with the Liberation font
exception. The full licence is in `LICENSE_LIBERATION` alongside the fonts.

Download the [Liberation Fonts 1.07.4 source archive](https://deb.debian.org/debian/pool/main/f/fonts-liberation/fonts-liberation_1.07.4.orig.tar.gz).

Under GPLv2 section 3(b), BookShelf offers anyone a complete machine-readable copy of the
corresponding font source, including the build scripts, on a standard software distribution
medium under the same licence. This offer is valid for at least three years after BookShelf
distributes each copy containing the fonts. Any charge will be limited to the actual cost of
physically supplying the source. Request a copy through the [BookShelf issue tracker](https://github.com/Moazislam/Bookshelf/issues).
