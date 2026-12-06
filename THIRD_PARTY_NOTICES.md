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
