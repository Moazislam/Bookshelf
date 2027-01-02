import { describe, expect, it } from "vitest";
import type { Document, Highlight } from "@/types";
import { analyzeSelection, answer, classifyIntent } from "./answer";

const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0); // Friday

const book = {
  id: "doc-1",
  contentHash: "hash1",
  path: "/books/old-man.pdf",
  format: "pdf",
  fileName: "old-man.pdf",
  title: "The Old Man and the Sea",
  author: "Ernest Hemingway",
  description: null,
  publisher: null,
  published: null,
  language: "en",
  fileSize: 1024,
  pageCount: 120,
  hasCover: false,
  status: "reading",
  favorite: false,
  progress: 0.5,
  addedAt: 1,
  openedAt: 2,
  updatedAt: 2,
  missing: false,
  remoteOnly: false,
  metadataReady: true,
  textIndexed: true,
  textSource: "native",
  tagIds: [],
  collectionIds: [],
  highlightCount: 1,
  noteCount: 0,
} as Document;

const scannedBook: Document = { ...book, id: "scan-1", title: "Scanned Atlas", textSource: "none", textIndexed: false };

describe("answer.ts deterministic intent classifier", () => {
  it("routes help, slash commands, define, reading time, summarize, analyze, highlights, and Q&A", () => {
    expect(classifyIntent("help", { hasActiveBook: true, nowMs })).toEqual({ kind: "help" });
    expect(classifyIntent("/define marlin", { hasActiveBook: true, nowMs })).toEqual({ kind: "define", term: "marlin" });
    expect(classifyIntent("What does skiff mean?", { hasActiveBook: true, nowMs })).toEqual({ kind: "define", term: "skiff" });

    const pace = classifyIntent("How long to finish at 280 wpm in 7 days?", { hasActiveBook: true, nowMs });
    expect(pace).toMatchObject({ kind: "reading_time", target: "book", customWpm: 280, targetDays: 7 });

    const byDate = classifyIntent("Finish by 2027-01-15", { hasActiveBook: true, nowMs });
    expect(byDate.kind).toBe("reading_time");
    if (byDate.kind === "reading_time") expect(byDate.targetDateMs).toBeGreaterThan(nowMs);

    expect(classifyIntent("/recap", { hasActiveBook: true, nowMs })).toMatchObject({ kind: "summarize", target: "recap" });
    expect(classifyIntent("Summarize this chapter in 4 points", { hasActiveBook: true, nowMs })).toMatchObject({
      kind: "summarize",
      target: "chapter",
      maxPoints: 4,
    });
    expect(classifyIntent("Word count and readability", { hasActiveBook: true, nowMs })).toMatchObject({
      kind: "analyze",
      target: "book",
    });
    expect(classifyIntent("Show my yellow highlights about sea", { hasActiveBook: true, nowMs })).toMatchObject({
      kind: "highlights_notes",
      filter: "highlights",
      color: "yellow",
      topic: "sea",
    });
    expect(classifyIntent("Where did Santiago catch the marlin?", { hasActiveBook: true, nowMs })).toMatchObject({
      kind: "qa",
      questionCue: "where",
    });
  });

  it("matches book titles in global scope", () => {
    const intent = classifyIntent("Summarize The Old Man and the Sea", {
      hasActiveBook: false,
      documents: [book],
      nowMs,
    });
    expect(intent).toMatchObject({ kind: "summarize", target: "book", bookQuery: "The Old Man and the Sea" });
  });
});

describe("answer.ts deterministic response builder", () => {
  it("prompts for OCR on scanned books with textSource === none", () => {
    const res = answer(
      { kind: "qa", query: "Where is the river?" },
      {
        rawQuery: "Where is the river?",
        scope: { kind: "book", doc: scannedBook },
        targetDoc: scannedBook,
        documents: [scannedBook],
        defaultWpm: 230,
        nowMs,
      },
    );
    expect(res.title).toBe("Text recognition needed");
    expect(res.actions).toEqual([{ kind: "open_ocr", documentId: "scan-1", label: "Recognise text (OCR)" }]);
  });

  it("returns grounded citations for Q&A and highlights lookup", () => {
    const qa = answer(
      { kind: "qa", query: "Why did Santiago sail far out?", questionCue: "why" },
      {
        rawQuery: "Why did Santiago sail far out?",
        scope: { kind: "book", doc: book },
        targetDoc: book,
        documents: [book],
        passages: [
          {
            documentId: book.id,
            documentTitle: book.title,
            format: "pdf",
            locator: "9",
            label: "Page 9",
            text: "Santiago sailed far out beyond the shore because he had gone eighty-four days without catching a fish.",
            score: -2.1,
          },
        ],
        defaultWpm: 230,
        nowMs,
      },
    );
    expect(qa.citations).toHaveLength(1);
    expect(qa.citations[0].locator).toBe("9");
    expect(qa.lead).toContain("eighty-four days");
    expect(qa.copyText).toContain("[1]");

    const hl: Highlight = {
      id: "hl-1",
      documentId: book.id,
      documentTitle: book.title,
      documentFormat: "pdf",
      locator: "29",
      label: "Page 29",
      anchor: { kind: "pdf", page: 29, rects: [], quote: { exact: "The sea is kind", prefix: "", suffix: "" } },
      text: "The sea is kind and very beautiful.",
      color: "yellow",
      comment: "Favorite line",
      sortKey: 29,
      createdAt: 1,
      updatedAt: 1,
    };
    const hlRes = answer(
      { kind: "highlights_notes", filter: "highlights", color: "yellow" },
      {
        rawQuery: "yellow highlights",
        scope: { kind: "book", doc: book },
        targetDoc: book,
        documents: [book],
        highlights: [hl],
        defaultWpm: 230,
        nowMs,
      },
    );
    expect(hlRes.citations).toHaveLength(1);
    expect(hlRes.citations[0].highlightId).toBe("hl-1");
    expect(hlRes.bullets?.[0].text).toContain("Favorite line");
  });

  it("handles offline dictionary entries and missing-pack fallback", () => {
    const missing = answer(
      { kind: "define", term: "skiff" },
      {
        rawQuery: "define skiff",
        scope: { kind: "book", doc: book },
        targetDoc: book,
        documents: [book],
        dictionaryEntries: [],
        dictInstalled: false,
        passages: [],
        defaultWpm: 230,
        nowMs,
      },
    );
    expect(missing.actions).toEqual([{ kind: "open_settings", section: "library", label: "Download English dictionary" }]);

    const ready = answer(
      { kind: "define", term: "skiff" },
      {
        rawQuery: "define skiff",
        scope: { kind: "book", doc: book },
        targetDoc: book,
        documents: [book],
        dictionaryEntries: [
          { headword: "skiff", pos: "noun", ipa: "/skɪf/", senses: ["A small light boat."], wiktionaryUrl: "", part: null },
        ],
        dictInstalled: true,
        passages: [],
        defaultWpm: 230,
        nowMs,
      },
    );
    expect(ready.lead).toContain("A small light boat.");
  });

  it("synchronously analyzes a selected passage for InspectCard", () => {
    const result = analyzeSelection(
      "The old fisherman checked his lines before dawn. The harbor stayed completely silent under the stars. He pushed the wooden skiff into the dark tide and began rowing steadily toward deep water.",
      { wpm: 230, docTitle: book.title, docLanguage: "en" },
    );
    expect(result.words).toBe(32);
    expect(result.sentences).toBe(3);
    expect(result.keySentences.length).toBeGreaterThanOrEqual(1);
    expect(result.keywords.length).toBeGreaterThan(0);
    expect(result.englishWarning).toBe(false);
    expect(result.noteBody).toContain("> The old fisherman");
  });
});
