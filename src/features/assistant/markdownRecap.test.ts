// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { renderMarkdown } from "@/features/reading/engines/markdown";
import { markdownRecap } from "./markdownRecap";

afterEach(() => {
  vi.restoreAllMocks();
});

const doc = { id: "md-1" };

it("uses the same rendered offsets as Markdown in the reader", async () => {
  const source = "# Intro\n\nA [link](book.md) and **emphasis**.\n\nThe unread ending.";
  vi.spyOn(api, "readTextDocument").mockResolvedValue(source);
  const reader = document.createElement("div");
  reader.innerHTML = renderMarkdown(source);
  const end = reader.textContent!.indexOf("The unread");
  const result = await markdownRecap(doc, `c${end}`);
  expect(result?.chunks).toEqual([{ locator: "c0", text: reader.textContent!.slice(0, end), label: null }]);
  expect(result?.sliceWords).toBe(5);
  expect(result?.totalWords).toBe(8);
  expect(result?.truncated).toBe(false);
});

it("never includes text after an invalid or empty position", async () => {
  const read = vi.spyOn(api, "readTextDocument").mockResolvedValue("Ending.");
  expect(await markdownRecap(doc, "0.4")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(await markdownRecap(doc, "c500")).toBeNull();
  expect((await markdownRecap(doc, "c0"))?.chunks).toEqual([]);
});

it("samples only read text, keeping UTF-16 boundaries for citations", async () => {
  const prefix = "a".repeat(3999) + "📖" + " text".repeat(20000);
  vi.spyOn(api, "readTextDocument").mockResolvedValue(prefix + " Unread ending.");
  const result = await markdownRecap(doc, `c${prefix.length}`);
  expect(result?.truncated).toBe(true);
  expect(result?.chunks).toHaveLength(24);
  expect(result?.chunks[1].text.startsWith("📖")).toBe(true);
  for (const chunk of result!.chunks) {
    const start = Number(chunk.locator.slice(1));
    expect(chunk.text).toBe(prefix.slice(start, start + chunk.text.length));
  }
});
