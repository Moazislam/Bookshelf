import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "@/services/pdf";
import { isTypingTarget } from "@/utils";
import {
  createOcrPageFindText,
  createPageFindText,
  findMatchesInPageOrder,
  findPageMatches,
  prepareFindQuery,
  type PdfFindMatch,
} from "./findMatches";
import { markPdfFindRevealed } from "./usePdfFindHighlights";
import type { PdfIndexedTextLoader, PdfOcrLineLoader } from "./usePdfTextSources";

type PageText = ReturnType<typeof createPageFindText>;
type MatchesByPage = ReadonlyMap<number, readonly PdfFindMatch[]>;

const EMPTY_MATCHES: MatchesByPage = new Map();
const nativeTextCaches = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageText>>>();
const ocrTextCaches = new WeakMap<PdfOcrLineLoader, Map<number, PageText>>();

function readNativePageText(pdf: PDFDocumentProxy, page: number) {
  let cache = nativeTextCaches.get(pdf);
  if (!cache) nativeTextCaches.set(pdf, (cache = new Map()));
  const cached = cache.get(page);
  if (cached) return cached;
  const pending = pdf
    .getPage(page)
    .then((proxy) => proxy.getTextContent())
    .then(({ items }) => createPageFindText(items))
    .catch((error: unknown) => {
      cache.delete(page);
      throw error;
    });
  cache.set(page, pending);
  return pending;
}

export async function readPageText(
  pdf: PDFDocumentProxy,
  page: number,
  readOcrLines: PdfOcrLineLoader | undefined,
  readIndexedText: PdfIndexedTextLoader | undefined,
  signal: AbortSignal,
) {
  const native = await readNativePageText(pdf, page);
  if (signal.aborted || native.text.trim()) return native;

  if (readOcrLines) {
    let cache = ocrTextCaches.get(readOcrLines);
    if (!cache) ocrTextCaches.set(readOcrLines, (cache = new Map()));
    const cached = cache.get(page);
    if (cached) return cached;
    const lines = await readOcrLines(page);
    if (signal.aborted) return native;
    if (lines.length) {
      const source = createOcrPageFindText(lines);
      cache.set(page, source);
      return source;
    }
  }

  return (await readIndexedText?.(page)) ?? native;
}

function waitForIdle(signal: AbortSignal) {
  return new Promise<(() => number) | null>((resolve) => {
    if (signal.aborted) return resolve(null);
    const run = (remaining: () => number) => {
      signal.removeEventListener("abort", cancel);
      resolve(remaining);
    };
    const cancel = () => {
      stop();
      resolve(null);
    };
    let stop: () => void;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(
        (deadline) => {
          const budgetEnd = performance.now() + 8;
          run(() => Math.min(deadline.timeRemaining(), budgetEnd - performance.now()));
        },
        { timeout: 160 },
      );
      stop = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(() => {
        const deadline = performance.now() + 8;
        run(() => deadline - performance.now());
      }, 16);
      stop = () => window.clearTimeout(id);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

interface FindRequest {
  query: string;
  matchCase: boolean;
  wholeWord: boolean;
  targetPage?: number;
}

interface FindResults {
  request: FindRequest;
  pages: MatchesByPage;
  searching: boolean;
}

interface FindSelection {
  request: FindRequest;
  match: PdfFindMatch;
}

export interface PdfFindTarget {
  key: string;
  query: string;
  locator?: string;
}

interface FindOptions {
  readOcrLines?: PdfOcrLineLoader;
  readIndexedText?: PdfIndexedTextLoader;
  enabled?: boolean;
  target?: PdfFindTarget;
}

export function usePdfFind(
  pdf: PDFDocumentProxy | null,
  currentPage: () => number,
  onNavigate: (page: number, recordHistory: boolean) => void,
  { readOcrLines, readIndexedText, enabled = true, target }: FindOptions = {},
) {
  const [isOpen, setOpen] = useState(false);
  const [criteria, setRequest] = useState<FindRequest>({ query: "", matchCase: false, wholeWord: false });
  // Results and active matches are valid only for this text source and search.
  const request = useMemo(() => ({ ...criteria }), [criteria, pdf, readOcrLines, readIndexedText]);
  const [results, setResults] = useState<FindResults>();
  const [selection, setSelection] = useState<FindSelection>();
  const [focusVersion, focusInput] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const selectedMatch = useRef<FindSelection | null>(null);
  const stoppedRequest = useRef<FindRequest | null>(null);
  const navigation = useRef({ currentPage, onNavigate });
  useLayoutEffect(() => {
    navigation.current = { currentPage, onNavigate };
  }, [currentPage, onNavigate]);

  const select = useCallback((source: FindRequest, match: PdfFindMatch) => {
    const visit = { request: source, match: { ...match } };
    selectedMatch.current = visit;
    setSelection(visit);
  }, []);

  const stopFollowing = useCallback(() => {
    stoppedRequest.current = request;
    if (selectedMatch.current?.request === request) markPdfFindRevealed(selectedMatch.current.match);
  }, [request]);

  const open = useCallback((query?: string, locator?: string, recordHistory = true) => {
    setOpen(true);
    if (query === undefined) {
      focusInput((value) => value + 1);
      return;
    }
    pending.current?.abort();
    const page = Number.parseInt(locator ?? "", 10);
    const targetPage = page >= 1 ? page : undefined;
    if (targetPage !== undefined) navigation.current.onNavigate(targetPage, recordHistory);
    setRequest((current) => ({ ...current, query, targetPage }));
  }, []);

  const openedRoute = useRef<string | undefined>(undefined);
  const { key: routeKey, query: routeQuery, locator: routeLocator } = target ?? {};
  useEffect(() => {
    if (!routeKey) {
      openedRoute.current = undefined;
      return;
    }
    if (!pdf || !enabled || !routeQuery || openedRoute.current === routeKey) return;
    openedRoute.current = routeKey;
    open(routeQuery, routeLocator, false);
  }, [pdf, enabled, routeKey, routeQuery, routeLocator, open]);

  const close = useCallback(() => {
    pending.current?.abort();
    setOpen(false);
    setRequest((current) => ({ ...current, query: "", targetPage: undefined }));
    setResults(undefined);
    setSelection(undefined);
    selectedMatch.current = null;
  }, []);

  useLayoutEffect(() => {
    if (!focusVersion) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [focusVersion]);

  const updateRequest = (patch: Partial<FindRequest>) => {
    pending.current?.abort();
    setRequest((current) => ({ ...current, ...patch, targetPage: undefined }));
  };

  const query = useMemo(() => prepareFindQuery(request.query, request), [request]);
  useEffect(() => {
    if (!pdf || !enabled || !isOpen || !query.value) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const firstPage = Math.max(1, Math.min(pdf.numPages, request.targetPage ?? navigation.current.currentPage()));
    const search = async () => {
      const pages = new Map<number, readonly PdfFindMatch[]>();
      let offset = 0;
      let selected = false;
      let publishedSize = 0;
      let lastPublish = 0;
      while (offset < pdf.numPages) {
        const remaining = await waitForIdle(signal);
        if (!remaining || signal.aborted) return;
        do {
          const page = ((firstPage - 1 + offset++) % pdf.numPages) + 1;
          let source: PageText;
          try {
            source = await readPageText(pdf, page, readOcrLines, readIndexedText, signal);
          } catch (error) {
            if (!signal.aborted) console.warn("PDF find could not read page text", page, error);
            continue;
          }
          if (signal.aborted) return;
          const matches = findPageMatches(source, page, query);
          if (!matches.length) continue;
          pages.set(page, matches);
          if (!selected && stoppedRequest.current !== request && (request.targetPage === undefined || page === firstPage)) {
            selected = true;
            // Indexed results already navigated to their page, including OCR-only results.
            if (request.targetPage === undefined) navigation.current.onNavigate(page, true);
            select(request, matches[0]);
          }
        } while (offset < pdf.numPages && !signal.aborted && remaining() > 4);
        const done = offset === pdf.numPages;
        if (done || (publishedSize !== pages.size && (!publishedSize || performance.now() - lastPublish > 80))) {
          publishedSize = pages.size;
          lastPublish = performance.now();
          setResults({ request, pages: new Map(pages), searching: !done });
        }
      }
    };
    const timer = window.setTimeout(
      () => {
        void search().catch((error) => {
          if (signal.aborted) return;
          console.warn("PDF find failed", error);
          setResults({ request, pages: EMPTY_MATCHES, searching: false });
        });
      },
      request.targetPage === undefined ? 100 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [pdf, enabled, isOpen, request, query, readOcrLines, readIndexedText, select]);

  const matchesByPage = isOpen && enabled && results?.request === request ? results.pages : EMPTY_MATCHES;
  const activeMatch = isOpen && enabled && selection?.request === request ? selection.match : undefined;
  const matches = useMemo(() => findMatchesInPageOrder(matchesByPage), [matchesByPage]);
  const activeIndex = activeMatch ? matches.findIndex((match) => match.start === activeMatch.start) : -1;

  const step = useCallback(
    (direction: 1 | -1) => {
      if (!matches.length) return;
      let index = activeIndex + direction;
      if (activeIndex < 0) {
        const page = navigation.current.currentPage();
        index = direction === 1 ? matches.findIndex((match) => match.page >= page) : matches.findLastIndex((match) => match.page <= page);
        if (index < 0) index = direction === 1 ? 0 : matches.length - 1;
      }
      const match = matches[(index + matches.length) % matches.length];
      navigation.current.onNavigate(match.page, true);
      select(request, match);
    },
    [activeIndex, matches, request, select],
  );

  useEffect(() => {
    if (!enabled || !pdf) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || (isTypingTarget(event) && event.target !== inputRef.current)) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]')) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") open();
      else if (isOpen && event.key === "Escape") close();
      else if (isOpen && event.key === "F3" && !event.ctrlKey && !event.metaKey && !event.altKey) step(event.shiftKey ? -1 : 1);
      else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pdf, enabled, isOpen, open, close, step]);

  return {
    isOpen,
    open,
    close,
    inputRef,
    request,
    updateRequest,
    step,
    matchesByPage,
    activeMatch,
    stopFollowing,
    index: activeIndex + 1,
    total: matches.length,
    searching: Boolean(query.value) && (results?.request !== request || results.searching),
  };
}
