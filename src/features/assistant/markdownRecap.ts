import { api } from "@/services/api";
import type { Document, DocumentTextChunk, DocumentTextSlice } from "@/types";

const CHUNK_SIZE = 4000;
const MAX_CHUNKS = 24;

// Indexed Markdown retains markup. A cN locator counts rendered text, so applying
// it to the indexed source can include words the reader hasn't reached yet.
export async function markdownRecap(doc: Pick<Document, "id">, locator: string): Promise<DocumentTextSlice | null> {
  if (!/^c\d+$/.test(locator)) return null;
  const end = Number(locator.slice(1));
  if (!Number.isSafeInteger(end)) return null;
  const [{ renderMarkdown }, source] = await Promise.all([import("../reading/engines/markdown"), api.readTextDocument(doc.id)]);
  const template = document.createElement("template");
  template.innerHTML = renderMarkdown(source);
  const text = template.content.textContent ?? "";
  if (end > text.length) return null;
  const boundary = (offset: number) => (/^[\uDC00-\uDFFF]$/.test(text.charAt(offset)) ? offset - 1 : offset);
  const prefix = text.slice(0, boundary(end));

  // Sample only the prefix. Keep cN anchors so each citation returns to the
  // right rendered paragraph even after links and formatting disappear.
  const available = Math.ceil(prefix.length / CHUNK_SIZE);
  const count = Math.min(available, MAX_CHUNKS);
  const chunks: DocumentTextChunk[] = [];
  for (let i = 0; i < count; i++) {
    const index = Math.floor((i * (available - 1)) / Math.max(1, count - 1));
    const start = boundary(index * CHUNK_SIZE);
    const part = prefix.slice(start, boundary((index + 1) * CHUNK_SIZE));
    chunks.push({ locator: `c${start}`, label: null, text: part });
  }
  const words = (value: string) => value.match(/\S+/gu)?.length ?? 0;
  return {
    chunks,
    totalChunks: Math.ceil(text.length / CHUNK_SIZE),
    totalWords: words(text),
    sliceWords: words(prefix),
    truncated: available > count,
  };
}
