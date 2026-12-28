import { beforeEach, expect, it, vi } from "vitest";
import { importHighlights } from "./import";
import type { api } from "@/services/api";
import type { Document, Highlight } from "@/types";

type HighlightInput = Parameters<typeof api.createHighlight>[0];
const saved = vi.hoisted(() => [] as HighlightInput[]);
vi.mock("@/services/api", () => ({
  api: {
    listHighlights: async () => saved,
    createHighlight: async (row: HighlightInput) => {
      const stored = { ...row, comment: row.comment?.trim() ? row.comment : null };
      saved.push(stored);
      return stored;
    },
  },
  errorMessage: String,
}));

beforeEach(() => {
  saved.length = 0;
});

const row = {
  id: "highlight-from-export",
  documentId: "old",
  documentTitle: "Night",
  documentFormat: "txt",
  text: "hello",
  locator: "c0",
  label: null,
  color: "yellow",
  comment: null,
  sortKey: 0,
  anchor: { kind: "text", start: 0, end: 5, quote: { exact: "hello", prefix: "", suffix: "" } },
  createdAt: 0,
  updatedAt: 0,
} satisfies Highlight;

const docs = [
  { id: "new", contentHash: "same", format: "txt" },
  { id: "pdf", contentHash: "pdf-hash", format: "pdf" },
] as Document[];

const portableRow = { ...row, contentHash: "same" };
const pdfRect = { p: 1, x: 0.125, y: 0.25, w: 0.25, h: 0.025 };
const pdfRow = {
  ...row,
  documentTitle: "Night PDF",
  documentFormat: "pdf",
  contentHash: "pdf-hash",
  locator: "1",
  label: "Page 1",
  sortKey: 1.25,
  anchor: { kind: "pdf", page: 1, rects: [pdfRect], start: 0, quote: { exact: "hello", prefix: "", suffix: "" } },
} as const;

it("matches a new library by hash, skips missing titles and merges only once", async () => {
  const raw = JSON.stringify([portableRow, { ...portableRow, contentHash: "other", documentTitle: "Missing" }]);
  expect(await importHighlights(raw, docs)).toEqual({ merged: 1, duplicates: 0, skipped: ["Missing — no matching book"] });
  expect(await importHighlights(raw, docs)).toMatchObject({ merged: 0, duplicates: 1 });
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ documentId: "new" });
});

it("uses the original book ID only for an export without a content hash", async () => {
  const raw = JSON.stringify([
    { ...row, documentId: "new" },
    { ...row, documentId: "new", contentHash: "other", documentTitle: "Different book" },
    row,
  ]);

  expect(await importHighlights(raw, docs)).toEqual({
    merged: 1,
    duplicates: 0,
    skipped: ["Different book — no matching book", "Night — no matching book"],
  });
  expect(await importHighlights(raw, docs)).toMatchObject({ merged: 0, duplicates: 1 });
});

it("preserves different comments at the same location and treats blank comments as absent", async () => {
  const first = { ...portableRow, comment: "First note" };
  expect(await importHighlights(JSON.stringify([first]), docs)).toMatchObject({ merged: 1 });
  const raw = JSON.stringify([first, { ...portableRow, comment: "Second note" }, { ...portableRow, comment: "  " }, portableRow]);

  expect(await importHighlights(raw, docs)).toEqual({ merged: 2, duplicates: 2, skipped: [] });
  expect(saved.map((h) => h.comment)).toEqual(["First note", "Second note", null]);
  expect(await importHighlights(raw, docs)).toEqual({ merged: 0, duplicates: 4, skipped: [] });
});

it("round-trips trimmed text selections while retaining validation of the quote and range", async () => {
  const selection = { ...row.anchor, end: 7, quote: { ...row.anchor.quote, exact: " hello " } };
  const invalidRange = { ...selection, end: 0 };
  const mismatchedQuote = { ...selection, quote: { ...selection.quote, exact: "invalid" } };
  const raw = JSON.stringify([
    { ...portableRow, anchor: selection },
    { ...portableRow, anchor: invalidRange, documentTitle: "Invalid range" },
    { ...portableRow, anchor: mismatchedQuote, documentTitle: "Mismatched quote" },
  ]);

  const skipped = ["Invalid range — invalid location", "Mismatched quote — invalid location"];
  expect(await importHighlights(raw, docs)).toEqual({ merged: 1, duplicates: 0, skipped });
  expect(saved[0]?.anchor).toEqual(selection);
  expect(await importHighlights(raw, docs)).toEqual({ merged: 0, duplicates: 1, skipped });
});

it("round-trips PDF line breaks and page-local quotes while rejecting mismatched quotes", async () => {
  const lineBreak = {
    ...pdfRow,
    text: "hello\nworld",
    anchor: { ...pdfRow.anchor, quote: { exact: "helloworld", prefix: "", suffix: "" } },
  };
  const pageBreak = { ...pdfRow, text: "hello\nworld", anchor: { ...pdfRow.anchor, rects: [pdfRect, { ...pdfRect, p: 2 }] } };
  const mismatch = { ...pdfRow, text: "unrelated", documentTitle: "Mismatched PDF quote" };
  const raw = JSON.stringify([lineBreak, pageBreak, mismatch]);

  const skipped = ["Mismatched PDF quote — invalid location"];
  expect(await importHighlights(raw, docs)).toEqual({ merged: 2, duplicates: 0, skipped });
  expect(saved.map((h) => h.anchor)).toEqual([lineBreak.anchor, pageBreak.anchor]);
  expect(await importHighlights(raw, docs)).toEqual({ merged: 0, duplicates: 2, skipped });
});

it("distinguishes selections sharing the first PDF point and matches older rectangles without a page", async () => {
  const range = { ...pdfRow, anchor: { ...pdfRow.anchor, rects: [pdfRect, { ...pdfRect, y: 0.375 }] } };
  const otherPage = { ...range, anchor: { ...range.anchor, rects: [pdfRect, { ...pdfRect, p: 2, y: 0.375 }] } };
  const { p: _page, ...legacyRect } = pdfRect;
  const legacy = { ...pdfRow, anchor: { ...pdfRow.anchor, rects: [legacyRect] } };
  const raw = JSON.stringify([legacy, pdfRow, range, otherPage]);

  expect(await importHighlights(raw, docs)).toEqual({ merged: 3, duplicates: 1, skipped: [] });
  expect(saved.map((h) => h.anchor)).toEqual([legacy.anchor, range.anchor, otherPage.anchor]);
  expect(await importHighlights(raw, docs)).toEqual({ merged: 0, duplicates: 4, skipped: [] });
});
