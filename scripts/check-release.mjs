import { readFileSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const read = path => readFileSync(path, "utf8");
const version = JSON.parse(read("package.json")).version;
const tag = process.argv[2] || version;
if (!/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag)) throw new Error("Invalid version tag");
const target = tag.replace(/^v/, "");
const path = `release-notes/${target}.md`;
const body = read(path).trim();
if (!body) throw new Error("Empty " + path);
const appNotes = read("src/features/whatsNew/releaseNotes.ts");
const cargoVersion = read("src-tauri/Cargo.toml").match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (target !== cargoVersion || target !== version || target !== JSON.parse(read("src-tauri/tauri.conf.json")).version ||
    target !== appNotes.match(/version:\s*"([^"]+)"/)?.[1]) throw new Error("Tag and app versions disagree");
const latest = appNotes.split(/version:\s*"/)[1];
const entries = [...latest.matchAll(/body:\s*"((?:\\.|[^"\\])*)"/g)];
if (!entries.length) throw new Error("No release highlights found");
for (const match of entries) {
  if (!body.includes(JSON.parse('"' + match[1] + '"'))) throw new Error("Missing What's New entry in " + path);
}
if (process.env.GITHUB_OUTPUT) {
  const fence = randomUUID();
  appendFileSync(process.env.GITHUB_OUTPUT, `body<<${fence}\n${body}\n${fence}\n`);
}
console.log("Verified " + path);
