# Bergamot translation engine (vendored)

BookShelf translates offline with the same engine build that Firefox runs its
translation models with. Both files are unmodified copies; do not edit them.

| File | Source | Version | Size | SHA-256 |
| --- | --- | --- | --- | --- |
| `bergamot-translator.wasm` | Firefox Remote Settings, collection `translations-wasm`, record `bergamot-translator` 3.0 (id `4fd32605-9889-4dd9-9fc7-577ad1136746`, `fx_release` 141.0a1): <https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-wasm/05082c31-aee8-4249-9e01-c1865afd7520.wasm> | 3.0, release v0.6.0, revision `1de4a085d3a7afb625c51a60aabb5ad298e4059f` | 4,960,506 | `a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc` |
| `bergamot-translator.js` | Firefox source, `toolkit/components/translations/bergamot-translator/bergamot-translator.js` at commit `2c8de06acae0a9edcbd1e0e49f951a0cbfe427a2` (Bug 1970390, "Update the bergamot-translator to v0.6.0"): <https://raw.githubusercontent.com/mozilla-firefox/firefox/2c8de06acae0a9edcbd1e0e49f951a0cbfe427a2/toolkit/components/translations/bergamot-translator/bergamot-translator.js> | `BERGAMOT_VERSION_FULL = "v0.6.0+1de4a085d"`, the same revision as the WASM record | 99,827 | `972fa0450146fe06f4006a2ba56e8c4834403e27873cfe47fb3ba85aa7b9b082` |
| `LICENSE` | Mozilla Public License 2.0, from the same Firefox directory and commit | | 16,725 | `1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5` |

The Remote Settings records are listed at
<https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-wasm/records>.
Upstream source: <https://github.com/mozilla/translations> (inference engine) and
<https://github.com/browsermt/bergamot-translator>.

## How BookShelf loads it

`../translate.worker.ts` follows Firefox's
`toolkit/components/translations/content/translations-engine.worker.js` (same commit):
the same Marian config (`beam-size` 1, `max-length-break` 128, `mini-batch-words` 1024,
`gemm-precision` `int8shiftAlphaAll` for `*.intgemm.alphas.bin` models, `alignment` soft,
...), model memory aligned to 256 bytes and shortlist/vocab to 64, one `BlockingService` with
`cacheSize: 0`, and `translateViaPivoting` for two-model routes.

Two differences from Firefox, both at load time; the file itself stays as published:

- Firefox runs the glue in a classic worker through `importScripts`. Vite builds module
  workers, and module code is strict, where a plain function call gets `this === undefined`.
  The glue's `exportAsmFunctions` stores the WASM exports on `this` (the worker global in a
  classic script), so the worker replaces `var global_object = this;` with
  `var global_object = globalThis;` before importing the text as a module. The worker
  refuses to start if that line is missing, so a glue update cannot slip past it.
- Outside Firefox there is no `WebAssembly.mozIntGemm`, so the glue picks the module's own
  fallback matrix multiply. That path uses WebAssembly SIMD (128-bit), so the engine needs a
  webview with WASM SIMD (Chromium 91 or newer, including Android System WebView).

The worker also differs from Firefox's (same commit) in two small ways: the heap starts at
40 MiB and grows (`INITIAL_MEMORY`, as Firefox later did in bug 1988279) instead of 234 MB,
and it frees every embind object it creates, including the `AlignedMemory` shells the
`TranslationModel` has moved its bytes out of and the `Response` copied out by `get(0)`.

## Updating

Pick the newest `bergamot-translator` record in `translations-wasm` whose major version
Firefox accepts (`BERGAMOT_MAJOR_VERSION` in `toolkit/components/translations/actors/TranslationsParent.sys.mjs`),
then take the glue from the Firefox commit whose `BERGAMOT_VERSION_FULL` names the record's
`revision`. Update the table above and `THIRD_PARTY_NOTICES.md` at the repository root.
