// @vitest-environment jsdom

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { shouldHandleReaderNavigation } from "@/features/reading/cardFocus";
import { useReader } from "@/features/reading/store";
import { AssistantPage } from "@/pages/Assistant";
import { api } from "@/services/api";
import { useOcr } from "@/services/ocr";
import { useLibrary } from "@/stores/library";
import { DEFAULT_SETTINGS, useSettings } from "@/stores/settings";
import type { Document, DocumentTextSlice, Note } from "@/types";
import { AssistantView } from "./AssistantView";
import { useAssistant } from "./store";

const book = {
  id: "book-1",
  contentHash: "h1",
  path: "/book.pdf",
  format: "pdf",
  fileName: "book.pdf",
  title: "The Old Man and the Sea",
  author: "Ernest Hemingway",
  description: null,
  publisher: null,
  published: null,
  language: "en",
  fileSize: 2048,
  pageCount: 100,
  hasCover: false,
  status: "reading",
  favorite: false,
  progress: 0.4,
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
  highlightCount: 0,
  noteCount: 0,
} as Document;

const otherBook: Document = { ...book, id: "book-2", title: "A Farewell to Arms" };
const readingSlice: DocumentTextSlice = {
  chunks: [],
  totalChunks: 10,
  totalWords: 23_000,
  sliceWords: 23_000,
  truncated: false,
};

describe("AssistantView", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    useSettings.setState({ values: { ...DEFAULT_SETTINGS } });
    useLibrary.setState({ documents: [book], byId: { [book.id]: book }, loaded: true });
    useReader.getState().reset(book);
    useAssistant.setState({ threads: {}, globalDocId: null, inspect: null, pendingReaderPrompt: null });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useReader.getState().reset(null);
    useAssistant.setState({ threads: {}, globalDocId: null, inspect: null, pendingReaderPrompt: null });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function renderView(mode: "reader" | "global" = "reader", onJump?: () => void) {
    return act(async () =>
      root.render(
        <MemoryRouter>
          <TooltipProvider>
            <AssistantView mode={mode} onJump={onJump} />
          </TooltipProvider>
        </MemoryRouter>,
      ),
    );
  }

  function renderPage(params: URLSearchParams) {
    return act(async () =>
      root.render(
        <StrictMode>
          <MemoryRouter initialEntries={[`/assistant?${params}`]}>
            <TooltipProvider>
              <AssistantPage />
            </TooltipProvider>
          </MemoryRouter>
        </StrictMode>,
      ),
    );
  }

  async function submitPrompt(prompt: string) {
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, prompt);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Send question"]')!.click();
    });
  }

  function clickAnswerAction(text: string) {
    const button = [...container.querySelectorAll("article button")].find((el) => el.textContent === text) as HTMLButtonElement;
    return act(async () => button.click());
  }

  it("shows the sent message immediately and ignores a stopped response even after another message", async () => {
    let finish!: (value: []) => void;
    vi.spyOn(api, "searchPassages").mockReturnValue(
      new Promise<[]>((resolve) => {
        finish = resolve;
      }),
    );
    await renderView();
    await submitPrompt("Where did he go?");
    expect(container.querySelector('[role="log"]')?.textContent).toContain("Where did he go?");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Stop answering"]')!.click());
    expect(container.querySelector("textarea")?.value).toBe("Where did he go?");
    await submitPrompt("Hello");
    await act(async () => finish([]));
    expect(container.querySelectorAll("article")).toHaveLength(1);
    expect(container.querySelector("article")?.textContent).toContain("Hello!");
    expect(container.textContent).not.toContain("No matching passages");
  });

  it("offers retry on failed search and never labels an error as an empty result", async () => {
    const search = vi.spyOn(api, "searchPassages").mockRejectedValueOnce(new Error("Index busy")).mockResolvedValueOnce([]);
    await renderView();
    await submitPrompt("Find a whale");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Index busy");
    const retry = [...container.querySelectorAll("button")].find((el) => el.textContent === "Try again")!;
    await act(async () => retry.click());
    expect(search).toHaveBeenCalledTimes(2);
    expect(container.querySelector("article")?.textContent).toContain("No matching passages");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("does not submit during IME composition or allow a cleared request to restore a thread", async () => {
    let finish!: (value: []) => void;
    const search = vi.spyOn(api, "searchPassages").mockReturnValue(
      new Promise<[]>((resolve) => {
        finish = resolve;
      }),
    );
    await renderView();
    const input = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "harbor");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    expect(search).not.toHaveBeenCalled();
    await submitPrompt("Where is the harbor?");
    await act(async () => [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Clear")!.click());
    await act(async () => finish([]));
    expect(container.querySelector("article")).toBeNull();
    expect(useAssistant.getState().threads[book.id]).toBeUndefined();
  });

  it("isolates typing from reader navigation, runs grounded Q&A, links citations, and jumps via engine.goTo", async () => {
    const goTo = vi.fn();
    useReader.getState().set({
      engine: { goTo, goToHighlight: vi.fn(), next: vi.fn(), prev: vi.fn(), bookmarkTarget: () => null },
      location: { locator: "10", progress: 0.4, label: "Page 10", page: 10, total: 100 },
    });
    vi.spyOn(api, "searchPassages").mockResolvedValue([
      {
        documentId: book.id,
        documentTitle: book.title,
        format: "pdf",
        locator: "19",
        label: "Page 19",
        text: "Santiago rowed out into the deep Gulf Stream looking for a giant marlin.",
        score: -2.4,
      },
    ]);
    const onJump = vi.fn();
    await renderView("reader", onJump);

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    textarea.focus();
    const keyEvent = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true });
    textarea.dispatchEvent(keyEvent);
    expect(shouldHandleReaderNavigation(keyEvent)).toBe(false);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Where did Santiago row?");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await act(async () => Promise.resolve());

    const badge = container.querySelector<HTMLButtonElement>('[data-citation-badge="1"]')!;
    expect(badge).toBeTruthy();
    expect(badge.textContent).toContain("Page 19");

    // Hover highlights the paired source card bidirectionally
    await act(async () => {
      badge.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const sourceCard = container.querySelector<HTMLButtonElement>('[data-source-card="1"]')!;
    expect(sourceCard.className).toContain("border-accent");

    await act(async () => {
      badge.click();
    });
    expect(goTo).toHaveBeenCalledWith("19");
    expect(onJump).toHaveBeenCalledOnce();
  });

  it("supports slash command keyboard selection and live WPM recalculation without extra IPC", async () => {
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue({
      chunks: [],
      totalChunks: 10,
      totalWords: 46_000,
      sliceWords: 46_000,
      truncated: false,
    });
    vi.spyOn(api, "getResumeDetails").mockResolvedValue({ section: null, activeSeconds: 0, pagesRead: 0 });
    await renderView("reader");

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "/time");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeTruthy();

    // Pressing Enter inserts `/time `, then send directly via button after typing full query
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "How long to finish?");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Send question"]')!.click();
    });
    await act(async () => Promise.resolve());

    expect(getText).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("230 WPM");
    expect(container.textContent).toContain("2h"); // 60% of 46k = 27,600 words / 230 wpm = 120m = 2h

    // Step WPM up live — recalculates synchronously with zero extra IPC calls
    const inc = container.querySelector<HTMLButtonElement>('button[aria-label="Increase reading speed"]')!;
    await act(async () => {
      inc.click();
    });
    expect(getText).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("240 WPM");
    await submitPrompt("Finish in 7 days");
    expect(getText).toHaveBeenCalledOnce();
    expect(useAssistant.getState().threads[book.id].at(-1)?.response.readingCalc).toMatchObject({ wpm: 240, targetDays: 7 });
  });

  it.each([
    { docId: book.id, prompt: "How long to finish?" },
    { docId: null, prompt: `How long to finish ${book.title}?` },
  ])("saves a non-cited global pace answer to the book used at submission ($prompt)", async ({ docId, prompt }) => {
    vi.spyOn(api, "getResumeDetails").mockResolvedValue({ section: null, activeSeconds: 0, pagesRead: 0 });
    const createNote = vi.spyOn(api, "createNote").mockResolvedValue({ id: "n1" } as Note);
    let finishText!: (slice: DocumentTextSlice) => void;
    const getText = vi.spyOn(api, "getDocumentText").mockReturnValue(
      new Promise((resolve) => {
        finishText = resolve;
      }),
    );
    useLibrary.setState({ documents: [book, otherBook], byId: { [book.id]: book, [otherBook.id]: otherBook } });
    useAssistant.getState().setGlobalDocId(docId);
    await renderView("global");
    await submitPrompt(prompt);
    expect(getText).toHaveBeenCalledWith(book.id, expect.anything());

    await act(async () => useAssistant.getState().setGlobalDocId(otherBook.id));
    await act(async () => finishText(readingSlice));
    expect(container.querySelector("article p")?.textContent).toContain(book.title);
    expect(container.querySelector("[data-source-card]")).toBeNull();
    await clickAnswerAction("Save as note");

    expect(createNote).toHaveBeenCalledWith(expect.objectContaining({ documentId: book.id, body: expect.stringContaining(book.title) }));
  });

  it.each([false, true])("hands off a deep-linked question once (explicit book: %s)", async (explicitBook) => {
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(readingSlice);
    vi.spyOn(api, "getResumeDetails").mockResolvedValue({ section: null, activeSeconds: 0, pagesRead: 0 });
    useAssistant.getState().setGlobalDocId(otherBook.id);
    useLibrary.setState({ documents: [otherBook], byId: { [otherBook.id]: otherBook }, loaded: !explicitBook });
    const params = new URLSearchParams({ q: "How long to finish?" });
    if (explicitBook) params.set("book", book.id);

    await renderPage(params);
    if (explicitBook) {
      expect(getText).not.toHaveBeenCalled();
      await act(async () => {
        useLibrary.setState({
          documents: [book, otherBook],
          byId: { [book.id]: book, [otherBook.id]: otherBook },
          loaded: true,
        });
      });
    }
    const expectedBook = explicitBook ? book : otherBook;
    expect(getText).toHaveBeenCalledExactlyOnceWith(expectedBook.id, expect.anything());
    expect(container.querySelector("article p")?.textContent).toContain(expectedBook.title);
  });

  it("keeps a deep link for an unavailable book from running an all-books query", async () => {
    const missingBookId = "missing-book";
    useAssistant.getState().setGlobalDocId(missingBookId);
    const search = vi.spyOn(api, "searchPassages").mockResolvedValue([]);

    await renderPage(new URLSearchParams({ q: "Where did Santiago row?", book: missingBookId }));

    expect(search).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("The book in this link is unavailable.");
    expect(container.querySelector("article")).toBeNull();
  });

  it.each([false, true])("keeps an all-books answer's citation labels and note attachment (mixed sources: %s)", async (mixed) => {
    const createNote = vi.spyOn(api, "createNote").mockResolvedValue({ id: "n1" } as Note);
    const hit = {
      documentId: book.id,
      documentTitle: book.title,
      format: "pdf",
      locator: "19",
      label: "Page 19",
      text: "Santiago rowed out into the deep Gulf Stream looking for a giant marlin.",
      score: -2.4,
    } as const;
    vi.spyOn(api, "searchPassages").mockResolvedValue(
      mixed
        ? [
            hit,
            {
              ...hit,
              documentId: otherBook.id,
              documentTitle: otherBook.title,
              text: "Santiago rowed away from the docks towards the entrance to the bay.",
              score: -2.2,
            },
          ]
        : [hit],
    );
    useLibrary.setState({ documents: [book, otherBook], byId: { [book.id]: book, [otherBook.id]: otherBook } });
    await renderView("global");
    await submitPrompt("Where did Santiago row?");

    const sourceLabels = () => [...container.querySelectorAll("[data-source-card]")].map((el) => el.textContent);
    const originalLabels = sourceLabels();
    expect(originalLabels).toHaveLength(mixed ? 2 : 1);
    expect(originalLabels.join(" ")).toContain(book.title);
    if (mixed) expect(originalLabels.join(" ")).toContain(otherBook.title);
    await act(async () => useAssistant.getState().setGlobalDocId(otherBook.id));
    expect(sourceLabels()).toEqual(originalLabels);
    await clickAnswerAction("Save as note");
    expect(createNote).toHaveBeenCalledWith(expect.objectContaining({ documentId: mixed ? null : book.id }));
  });

  it("uses a requested page pace for the card and exports, then updates all of them together", async () => {
    const getText = vi.spyOn(api, "getDocumentText").mockResolvedValue(readingSlice);
    vi.spyOn(api, "getResumeDetails").mockResolvedValue({ section: null, activeSeconds: 0, pagesRead: 0 });
    const createNote = vi.spyOn(api, "createNote").mockResolvedValue({ id: "n1" } as Note);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    await renderView("reader");
    await submitPrompt("How long to finish in 5 days at 10 pages/hr?");

    expect(container.querySelector("article p")?.textContent).toContain("About 6h left");
    expect(container.querySelector('[title="at 10 pages/hr"]')?.parentElement?.textContent).toContain("6h");
    expect(container.textContent).toContain("72 min/day");
    await clickAnswerAction("Copy");
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("Time left: 6h (at 10 pages/hr)"));

    const increase = container.querySelector<HTMLButtonElement>('button[aria-label="Increase reading speed"]')!;
    await act(async () => increase.click());
    expect(getText).toHaveBeenCalledOnce();
    expect(container.querySelector("article p")?.textContent).toContain("About 5h 27m left");
    expect(container.querySelector('[title="at 11 pages/hr"]')?.parentElement?.textContent).toContain("5h 27m");
    expect(container.textContent).toContain("66 min/day");
    await clickAnswerAction("Copied");
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("Time left: 5h 27m (at 11 pages/hr)"));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("66 min/day"));
    await clickAnswerAction("Save as note");
    const savedBody = createNote.mock.calls[0][0].body;
    expect(savedBody).toContain("About 5h 27m left");
    expect(savedBody).toContain("**Time left:** 5h 27m (at 11 pages/hr)");
    expect(savedBody).toContain("66 min/day");
  });

  it("offers the OCR dialog action for scanned books with textSource === none", async () => {
    const scanDoc: Document = { ...book, id: "scan-doc", title: "Scanned Book", textSource: "none", textIndexed: false };
    useReader.getState().reset(scanDoc);
    const openDialog = vi.spyOn(useOcr.getState(), "openDialog").mockImplementation(() => {});
    await renderView("reader");

    const chip = [...container.querySelectorAll("button")].find((b) => b.textContent === "Summarize this chapter")!;
    await act(async () => {
      chip.click();
    });
    await act(async () => Promise.resolve());

    const ocrBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Recognise text (OCR)"))!;
    expect(ocrBtn).toBeTruthy();
    await act(async () => {
      ocrBtn.click();
    });
    expect(openDialog).toHaveBeenCalledWith("scan-doc");
  });
});
