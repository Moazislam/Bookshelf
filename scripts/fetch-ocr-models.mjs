// Downloads the PaddleOCR files that release builds compile into the app (cargo feature
// `bundled-ocr-models`) into src-tauri/resources/ocr-models, and checks each one against the
// size and SHA-256 pinned in src-tauri/src/ocr/models.rs, so that file stays the single source.
// Files already present with the right hash are kept, so repeated builds don't download again.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "src-tauri", "resources", "ocr-models");
const manifest = await readFile(join(root, "src-tauri", "src", "ocr", "models.rs"), "utf8");

/** The constants named in BUNDLED_FILES, e.g. `bundled_file!(DETECTION, "ppocrv5-mobile-det.onnx")`. */
const bundled = [...manifest.matchAll(/bundled_file!\((\w+), "([^"]+)"\)/g)].map(([, constant, name]) => {
  const block = new RegExp(`const ${constant}: ModelFile = ModelFile \\{([^}]*)\\}`).exec(manifest)?.[1];
  if (!block) throw new Error(`models.rs has no ModelFile named ${constant}`);
  const field = (key) => new RegExp(`${key}: ([^,]+),`).exec(block)?.[1].trim();
  const file = {
    id: JSON.parse(field("id")),
    url: JSON.parse(field("url")),
    sha256: JSON.parse(field("sha256")),
    size: Number(field("size").replaceAll("_", "")),
  };
  if (file.id !== name) throw new Error(`${constant} is ${file.id} in models.rs but bundled as ${name}`);
  if (field("gzip") !== "false") throw new Error(`${file.id}: bundled files must not be gzip downloads`);
  return file;
});
if (!bundled.length) throw new Error("No bundled_file! entries found in models.rs");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const matches = (bytes, file) => bytes.length === file.size && sha256(bytes) === file.sha256;

await mkdir(target, { recursive: true });
for (const file of bundled) {
  const path = join(target, file.id);
  const existing = await readFile(path).catch(() => null);
  if (existing && matches(existing, file)) {
    console.log(`ok       ${file.id}`);
    continue;
  }
  console.log(`download ${file.id} (${(file.size / 1048576).toFixed(1)} MB)`);
  const response = await fetch(file.url);
  if (!response.ok) throw new Error(`${file.id}: HTTP ${response.status} from ${file.url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!matches(bytes, file)) {
    throw new Error(`${file.id}: expected ${file.size} bytes with SHA-256 ${file.sha256}, got ${bytes.length} bytes with ${sha256(bytes)}`);
  }
  await writeFile(path + ".part", bytes);
  await rm(path, { force: true });
  await rename(path + ".part", path);
}
console.log(`Bundled OCR models are ready in ${target}`);
