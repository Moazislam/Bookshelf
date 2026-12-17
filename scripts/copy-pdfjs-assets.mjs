// Copies runtime assets into public/ so the app works fully offline:
//  - pdf.js character maps, standard fonts and wasm decoders -> public/pdfjs
import { copyFileSync, cpSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve("pdfjs-dist/package.json"));
const pdfDest = join(process.cwd(), "public", "pdfjs");
mkdirSync(pdfDest, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
  const src = join(pdfjsRoot, dir);
  if (existsSync(src)) cpSync(src, join(pdfDest, dir), { recursive: true });
}
copyFileSync(join(process.cwd(), "THIRD_PARTY_NOTICES.md"), join(pdfDest, "THIRD_PARTY_NOTICES.md"));
console.log("pdf.js assets copied to public/pdfjs");
