import type { ReaderLocation } from "@/features/reading/store";
import { api } from "@/services/api";
import { refreshLanguages, useLanguages } from "@/stores/languages";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import type { Document } from "@/types";
import { answer, passageAnswer } from "./answer";
import { resolveRequest } from "./conversation";
import { resolveCurrentChapter, resolveCurrentPageRange, resolveRecapRange } from "./chapters";
import { markdownRecap } from "./markdownRecap";
import type { AssistantEvidence, AssistantResponse, AssistantScope, AssistantTurn } from "./types";

async function savedLocation(doc: Document): Promise<ReaderLocation | null> {
  const saved = await api.getReadingPosition(doc.id).catch(() => null);
  return saved?.documentId === doc.id ? { locator: saved.locator, progress: saved.progress, label: "" } : null;
}

async function readScopedText(
  target: "chapter" | "page" | "recap",
  scope: AssistantScope,
  doc: Document,
  maxChunks: number,
): Promise<Pick<AssistantEvidence, "textSlice" | "chapterTitle">> {
  if (target === "chapter" && scope.kind !== "book") return {};
  const location = scope.kind === "book" ? scope.location : await savedLocation(doc);
  if (!location) return {};

  const range =
    target === "recap"
      ? resolveRecapRange(doc, location)
      : target === "page"
        ? resolveCurrentPageRange(doc, location)
        : resolveCurrentChapter(doc, scope.kind === "book" ? (scope.toc ?? []) : [], location);
  const { title, fromLocator, toLocator } = range;
  if (target === "recap") {
    if (!toLocator) return {};
    // Markdown's cN locators refer to rendered text, while doc_text indexes the source.
    if (doc.format === "md" && toLocator.startsWith("c")) {
      return { chapterTitle: title, textSlice: await markdownRecap(doc, toLocator).catch(() => null) };
    }
  } else if (!fromLocator || (target === "page" && !toLocator)) {
    return {};
  }
  return {
    chapterTitle: title,
    textSlice: await api
      .getDocumentText(doc.id, { fromLocator, toLocator, maxChunks, ...(target === "recap" ? { sample: true } : {}) })
      .catch(() => null),
  };
}

/**
 * Fetch only the minimal local SQLite/store evidence required by the classified rule,
 * then delegate 100% of reasoning and calculation to pure deterministic `answer.ts`.
 */
export async function runAssistantQuery(
  rawQuery: string,
  scope: AssistantScope,
  previous?: AssistantTurn,
  signal?: AbortSignal,
): Promise<AssistantResponse & { documentId: string | null; context: AssistantTurn["context"] }> {
  const started = performance.now();
  const { documents, byId } = useLibrary.getState();
  const defaultWpm = useSettings.getState().values["assistant.wpm"];
  const nowMs = Date.now();
  signal?.throwIfAborted();
  const { intent, targetDoc, cachedPace, remaining } = resolveRequest(rawQuery, scope, documents, byId, nowMs, previous);
  const context = { request: intent, selectedId: scope.doc?.id ?? null, updatedAt: targetDoc?.updatedAt };
  if (remaining && intent.kind === "qa") {
    const response = passageAnswer(intent, remaining, !targetDoc, targetDoc, null, previous?.response.englishWarning);
    return { ...response, context, documentId: targetDoc?.id ?? null };
  }
  const evidence: AssistantEvidence = {
    rawQuery,
    scope,
    targetDoc,
    documents,
    defaultWpm,
    nowMs,
  };

  if (intent.kind === "define") {
    let packs = useLanguages.getState().packs;
    if (!packs) {
      await refreshLanguages().catch(() => {});
      packs = useLanguages.getState().packs;
    }
    signal?.throwIfAborted();
    const dictEn = packs?.find((p) => p.id === "dict-en" && p.kind === "dictionary");
    const installed = dictEn?.installed ?? false;
    evidence.dictInstalled = dictEn ? installed : null;
    const [entries, passages] = await Promise.all([
      installed ? api.dictionaryLookup("en", intent.term).catch(() => []) : Promise.resolve([]),
      api.searchPassages(intent.term, targetDoc?.id ?? null, 6).catch(() => []),
    ]);
    evidence.dictionaryEntries = entries;
    evidence.passages = passages;
  } else if (intent.kind === "reading_time" && targetDoc) {
    if (cachedPace) {
      evidence.textSlice = {
        totalWords: cachedPace.totalWords,
        sliceWords: cachedPace.totalWords,
        chunks: [],
        totalChunks: 0,
        truncated: false,
      };
      evidence.resumeDetails = cachedPace.resumeDetails ? { ...cachedPace.resumeDetails, section: null } : null;
    } else if (intent.target === "chapter") {
      if (targetDoc.textSource !== "none") Object.assign(evidence, await readScopedText("chapter", scope, targetDoc, 1));
    } else {
      const [slice, resume] = await Promise.all([
        targetDoc.textSource !== "none" ? api.getDocumentText(targetDoc.id, { maxChunks: 1 }).catch(() => null) : Promise.resolve(null),
        api.getResumeDetails(targetDoc.id).catch(() => null),
      ]);
      evidence.textSlice = slice;
      evidence.resumeDetails = resume;
    }
  } else if (
    intent.kind === "highlights_notes" ||
    (intent.kind === "summarize" && (intent.target === "highlights" || intent.target === "notes"))
  ) {
    const filter = intent.kind === "highlights_notes" ? intent.filter : intent.target === "notes" ? "notes" : "highlights";
    if (filter === "bookmarks") {
      evidence.bookmarks = await api.listBookmarks(targetDoc?.id).catch(() => undefined);
      if (evidence.bookmarks?.some((b) => b.documentId !== targetDoc?.id && !byId[b.documentId])) {
        evidence.documents = await api.listDocuments().catch(() => documents);
      }
    } else if (filter === "notes") {
      evidence.notes = await api.listNotes(targetDoc?.id);
    } else {
      evidence.highlights = await api.listHighlights(targetDoc?.id);
    }
  } else if ((intent.kind === "summarize" || intent.kind === "analyze") && targetDoc && targetDoc.textSource !== "none") {
    const { target } = intent;
    if (target === "book") {
      const maxChunks = intent.kind === "summarize" ? 30 : 24;
      evidence.textSlice = await api.getDocumentText(targetDoc.id, { sample: true, maxChunks });
    } else if (target === "chapter" || target === "page" || target === "recap") {
      const maxChunks = target === "recap" ? 24 : target === "page" ? 4 : 28;
      Object.assign(evidence, await readScopedText(target, scope, targetDoc, maxChunks));
    }
  } else if (intent.kind === "qa") {
    if (!targetDoc || targetDoc.textSource !== "none") {
      evidence.passages = await api.searchPassages(intent.query, targetDoc?.id ?? null, 12);
    }
  }

  signal?.throwIfAborted();
  const response = answer(intent, evidence);
  response.trace.elapsedMs = Math.max(intent.kind === "help" ? 0 : 1, Math.round(performance.now() - started));
  return { ...response, context, documentId: targetDoc?.id ?? null };
}
