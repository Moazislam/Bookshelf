import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import type { Bookmark, Document, DocumentTextSlice } from "@/types";
import type { AssistantTurn, AssistantScope } from "./types";
import { runAssistantQuery } from "./runtime";

const book = {
  id: "ledger",
  title: "Harbor Ledger",
  author: null,
  language: "en",
  format: "pdf",
  pageCount: 40,
  progress: 0.2,
  status: "reading",
  textSource: "native",
  textIndexed: true,
} as Document;
const epub: Document = { ...book, id: "atlas", title: "Wind Atlas", format: "epub", pageCount: 3 };
const library = { kind: "library" } as const;
const selectedBook = { ...library, doc: book };
const saved = { documentId: book.id, locator: "8@0.375", progress: 0.2, updatedAt: 10 };
const readText = "The crew tied the blue skiff to the western pier before the afternoon storm reached the harbor.";
const unreadText = "The captain secretly sold the skiff before sunrise and bought a ticket aboard a ship bound for the south.";
const pageSlice: DocumentTextSlice = {
  chunks: [{ locator: "8", label: "Page 8", text: readText }],
  totalChunks: 40,
  totalWords: 2000,
  sliceWords: 18,
  truncated: false,
};

beforeEach(() => {
  useLibrary.setState({ documents: [book, epub], byId: { [book.id]: book, [epub.id]: epub } });
});
afterEach(() => {
  useLibrary.setState({ documents: [], byId: {} });
  vi.restoreAllMocks();
});

describe("Assistant reading scopes", () => {
  it("recaps a selected book through its saved page and never requests later text", async () => {
    const position = vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockImplementation(async (_id, range) => {
      if (range?.toLocator === "8") return pageSlice;
      return { ...pageSlice, chunks: [...pageSlice.chunks, { locator: "39", label: "Page 39", text: unreadText }] };
    });

    const response = await runAssistantQuery("/recap", selectedBook);

    expect(position).toHaveBeenCalledExactlyOnceWith(book.id);
    expect(getText).toHaveBeenCalledExactlyOnceWith(book.id, { fromLocator: null, toLocator: "8", sample: true, maxChunks: 24 });
    expect(response.documentId).toBe(book.id);
    expect(response.lead).toContain("last saved reading position");
    expect(response.lead).toContain("full page");
    expect(response.citations.map((citation) => citation.locator)).toEqual(["8"]);
    expect(response.copyText).not.toContain(unreadText);
  });

  it("supports a named book in a library recap prompt", async () => {
    vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    const response = await runAssistantQuery("Recap Harbor Ledger so far", library);

    expect(response.documentId).toBe(book.id);
    expect(getText).toHaveBeenCalledExactlyOnceWith(book.id, { fromLocator: null, toLocator: "8", sample: true, maxChunks: 24 });
  });

  it.each([null, { ...saved, locator: "0.45" }, { ...saved, locator: "1000@0" }])(
    "asks the reader to open the book when its saved recap location is unavailable (%s)",
    async (position) => {
      vi.spyOn(api, "getReadingPosition").mockResolvedValue(position);
      const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

      const response = await runAssistantQuery("/recap", selectedBook);

      expect(getText).not.toHaveBeenCalled();
      expect(response.title).toBe("Recap unavailable");
      expect(response.lead).toContain("last saved reading position");
      expect(response.citations).toEqual([]);
      expect(response.actions).toEqual([{ kind: "open_book", documentId: book.id, label: `Open ${book.title}` }]);
    },
  );

  it("offers recap prompts when a library recap has no target book", async () => {
    const position = vi.spyOn(api, "getReadingPosition").mockResolvedValue(null);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    const response = await runAssistantQuery("/recap", library);

    expect(response.title).toBe("Choose a book");
    expect(response.actions?.[0]).toMatchObject({ kind: "run_prompt", prompt: `Recap ${book.title}` });
    expect(position).not.toHaveBeenCalled();
    expect(getText).not.toHaveBeenCalled();
  });

  it("refuses an unbounded recap while the reader location is unavailable", async () => {
    const position = vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    const response = await runAssistantQuery("/recap", { kind: "book", doc: book, location: null });

    expect(position).not.toHaveBeenCalled();
    expect(getText).not.toHaveBeenCalled();
    expect(response.lead).toContain("current reading position");
    expect(response.citations).toEqual([]);
  });

  it("uses the live reader location in preference to a persisted one", async () => {
    const position = vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    await runAssistantQuery("/recap", {
      kind: "book",
      doc: book,
      location: { locator: "12@0", page: 12, label: "Page 12", progress: 0.3 },
    });

    expect(position).not.toHaveBeenCalled();
    expect(getText).toHaveBeenCalledExactlyOnceWith(book.id, { fromLocator: null, toLocator: "12", sample: true, maxChunks: 24 });
  });

  it("returns guidance when the indexed text cannot honor an EPUB bound", async () => {
    const locator = "epubcfi(/6/6!/4/2)";
    vi.spyOn(api, "getReadingPosition").mockResolvedValue({ ...saved, documentId: epub.id, locator });
    const getText = vi.spyOn(api, "getDocumentText").mockRejectedValue(new Error("Cannot resolve the indexed section"));

    const response = await runAssistantQuery("/recap", { ...library, doc: epub });

    expect(getText).toHaveBeenCalledExactlyOnceWith(epub.id, { fromLocator: null, toLocator: locator, sample: true, maxChunks: 24 });
    expect(response.title).toBe("Recap unavailable");
    expect(response.citations).toEqual([]);
  });

  it.each(["Summarize this page", "Analyze this page"])("scopes %s to the saved page in the library", async (prompt) => {
    vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    const response = await runAssistantQuery(prompt, selectedBook);

    expect(getText).toHaveBeenCalledExactlyOnceWith(book.id, { fromLocator: "8", toLocator: "8", maxChunks: 4 });
    expect(response.title).toContain("Page 8");
  });

  it.each(["Summarize this chapter", "Analyze this chapter", "How long to finish this chapter?"])(
    "opens reader guidance instead of substituting whole-book evidence for %s",
    async (prompt) => {
      const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

      const response = await runAssistantQuery(prompt, selectedBook);

      expect(getText).not.toHaveBeenCalled();
      expect(response.title).toContain("chapter unavailable");
      expect(response.lead).toContain("in the reader");
      expect(response.citations).toEqual([]);
    },
  );

  it("keeps ordinary global summaries scoped to the whole selected book", async () => {
    const titledPage = { ...book, title: "The Last Page" };
    useLibrary.setState({ documents: [titledPage], byId: { [book.id]: titledPage } });
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);

    const response = await runAssistantQuery(`Summarize ${titledPage.title}`, { ...library, doc: titledPage });

    expect(getText).toHaveBeenCalledExactlyOnceWith(book.id, { sample: true, maxChunks: 30 });
    expect(response.title).toContain("Book overview");
  });
});

describe("Assistant bookmarks", () => {
  const pdfBookmark: Bookmark = {
    id: "bm-1",
    documentId: book.id,
    locator: "8",
    label: "Blue skiff",
    description: "Storm preparation",
    sortKey: 8,
    createdAt: 8,
  };
  const epubBookmark: Bookmark = {
    ...pdfBookmark,
    id: "bm-2",
    documentId: epub.id,
    locator: "epubcfi(/6/4!/4/2)",
    label: "Weather patterns",
  };

  it("looks up library-wide bookmarks and cites each actual book and location", async () => {
    const bookmarks = vi.spyOn(api, "listBookmarks").mockResolvedValue([epubBookmark, pdfBookmark]);
    const highlights = vi.spyOn(api, "listHighlights").mockResolvedValue([]);

    const response = await runAssistantQuery("My bookmarks", library);

    expect(bookmarks).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(highlights).not.toHaveBeenCalled();
    expect(response.lead).toBe("Found 2 bookmarks in your library.");
    expect(response.citations).toMatchObject([
      { documentId: epub.id, documentTitle: epub.title, format: "epub", locator: epubBookmark.locator, label: epubBookmark.label },
      { documentId: book.id, documentTitle: book.title, format: "pdf", locator: pdfBookmark.locator, label: pdfBookmark.label },
    ]);
    expect(response.bullets?.[0].text).toContain(epub.title);
  });

  it("preserves selected book lookup and handles a named book in a bookmark prompt", async () => {
    const bookmarks = vi.spyOn(api, "listBookmarks").mockResolvedValue([pdfBookmark]);

    const selected = await runAssistantQuery("My bookmarks", selectedBook);
    const named = await runAssistantQuery(`My bookmarks for ${book.title}`, library);

    expect(bookmarks.mock.calls).toEqual([[book.id], [book.id]]);
    expect(selected.citations).toEqual(named.citations);
    expect(named.citations[0].documentTitle).toBe(book.title);
  });

  it("loads book details when bookmarks refer to books missing from the current library snapshot", async () => {
    useLibrary.setState({ documents: [], byId: {} });
    vi.spyOn(api, "listBookmarks").mockResolvedValue([epubBookmark]);
    const documents = vi.spyOn(api, "listDocuments").mockResolvedValue([epub]);

    const response = await runAssistantQuery("My bookmarks", library);

    expect(documents).toHaveBeenCalledOnce();
    expect(response.citations).toMatchObject([{ documentId: epub.id, documentTitle: epub.title, format: epub.format }]);
  });

  it("reports a failed lookup distinctly from an empty library-wide result", async () => {
    vi.spyOn(api, "listBookmarks").mockRejectedValueOnce(new Error("Database unavailable")).mockResolvedValueOnce([]);

    const failed = await runAssistantQuery("My bookmarks", library);
    const empty = await runAssistantQuery("My bookmarks", library);

    expect(failed.lead).toContain("couldn’t load bookmarks");
    expect(failed.citations).toEqual([]);
    expect(empty.lead).toBe("No bookmarks found in your library.");
  });
});

describe("Conversation context", () => {
  async function ask(query: string, last?: AssistantTurn, scope: AssistantScope = library): Promise<AssistantTurn> {
    const { documentId, context, ...response } = await runAssistantQuery(query, scope, last);
    return { query, context, documentId, response, createdAt: Date.now(), id: query };
  }
  it("answers greetings and library questions without full-text search", async () => {
    const search = vi.spyOn(api, "searchPassages");
    expect((await ask("Hi!")).response.title).toBe("Hello!");
    expect((await ask("What am I reading?")).response.bullets).toHaveLength(2);
    const details = await ask("Who wrote Harbor Ledger?");
    expect(details.response.lead).toContain("20%");
    expect((await ask("Thank you!")).response.title).toContain("welcome");
    expect(search).not.toHaveBeenCalled();
  });

  it("applies a title-only reply to the outstanding question and preserves pace across edits without more database calls", async () => {
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);
    const resume = vi.spyOn(api, "getResumeDetails").mockResolvedValue({ section: null, activeSeconds: 0, pagesRead: 0 });
    const prompt = await ask("Can you help me finish in 7 days at 280 wpm?");
    expect(prompt.response.title).toBe("Choose a book");
    const plan = await ask(book.title, prompt);
    expect(plan.response.readingCalc).toMatchObject({ targetDays: 7, wpm: 280 });
    const faster = await ask("What about 320 wpm?", plan);
    expect(faster.response.readingCalc).toMatchObject({ targetDays: 7, wpm: 320 });
    const daily = await ask("What if I read 20 minutes a day?", faster);
    expect(daily.response.readingCalc).toMatchObject({ minutesPerDay: 20, wpm: 320, targetDays: undefined });
    expect(getText).toHaveBeenCalledOnce();
    expect(resume).toHaveBeenCalledOnce();
    const changed = { ...book, progress: 0.5 };
    useLibrary.setState({ byId: { [book.id]: changed } });
    const fresh = await ask("In 3 days?", daily);
    expect(fresh.response.readingCalc).toMatchObject({ targetDays: 3, progress: 0.5 });
    expect(getText).toHaveBeenCalledTimes(2);
  });

  it("uses the selected scope over earlier context and lets a new title take over in all books", async () => {
    vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);
    const first = await ask("Summarize Harbor Ledger");
    expect((await ask("Who wrote it?", first)).documentId).toBe(book.id);
    expect((await ask("Who wrote it?", first, { kind: "library", doc: epub })).documentId).toBe(epub.id);
    expect((await ask("Summarize Wind Atlas", first)).documentId).toBe(epub.id);
    const selected = await ask("Summarize this book", first, selectedBook);
    expect((await ask("Make it shorter", selected)).response.intent).toBe("chat");
  });

  it("keeps a recap bounded even when asked to expand or shorten it", async () => {
    vi.spyOn(api, "getReadingPosition").mockResolvedValue(saved);
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(pageSlice);
    const recap = await ask("Recap Harbor Ledger");
    const more = await ask("Tell me more", recap);
    const short = await ask("Make it 2 sentences", more);
    expect(short.context?.request).toMatchObject({ kind: "summarize", target: "recap", maxPoints: 2 });
    expect(getText.mock.calls.every(([id, params]) => id === book.id && params?.toLocator === "8")).toBe(true);
  });
  it("removes the title from search and reuses additional ranked passages with fresh citation numbers", async () => {
    const search = vi.spyOn(api, "searchPassages").mockResolvedValue(
      [
        "Mira was standing beside the newly opened iron door.",
        "The long canal carried Mira over silent green water.",
        "Mira and her friends slowly climbed the watchtower.",
        "By sunrise Mira had already left town by train.",
        "They waited for Mira at a cozy little hotel.",
        "Mira read through several yellowed maps of Alexandria.",
      ].map((text, i) => ({
        text,
        format: "pdf" as const,
        locator: String(i + 1),
        label: null,
        documentTitle: book.title,
        documentId: book.id,
        score: -1,
      })),
    );
    const first = await ask("Where is Mira in Harbor Ledger?");
    expect(search).toHaveBeenCalledWith("Where is Mira?", book.id, 12);
    expect(first.response.citations).toHaveLength(4);
    const more = await ask("Show more passages", first);
    expect(more.response.citations.map((c) => c.n)).toEqual([1, 2]);
    expect(more.response.citations.every((c) => !first.response.copyText.includes(c.excerpt))).toBe(true);
    expect(search).toHaveBeenCalledOnce();
    await ask("Where did she go?", more);
    expect(search).toHaveBeenLastCalledWith(expect.stringMatching(/mira/i), book.id, 12);
  });
});
