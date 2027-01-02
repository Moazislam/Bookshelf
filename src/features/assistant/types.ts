import type { Bookmark, DocFormat, Document, DocumentTextSlice, Highlight, Note, PassageHit } from "@/types";
import type { DictionaryEntry } from "@/services/api";
import type { ReaderLocation, TocItem } from "@/features/reading/store";

export type QuestionCue = "who" | "when" | "where" | "how_many" | "why" | "what";

export type AssistantScope =
  | {
      kind: "book";
      doc: Document;
      location?: ReaderLocation | null;
      toc?: TocItem[];
    }
  | {
      kind: "library";
      doc?: Document | null;
    };

export type SummarizeTarget = "chapter" | "page" | "recap" | "book" | "highlights" | "notes";

export type AssistantIntent =
  | { kind: "help" }
  | { kind: "chat"; topic: "hello" | "thanks" | "reading" | "details" | "clarify" }
  | { kind: "define"; term: string }
  | {
      kind: "reading_time";
      target: "book" | "chapter";
      customWpm?: number;
      customPph?: number;
      targetDays?: number;
      targetDateMs?: number;
      minutesPerDay?: number;
      pagesPerDay?: number;
      bookQuery?: string;
    }
  | {
      kind: "summarize";
      target: SummarizeTarget;
      maxPoints?: number;
      bookQuery?: string;
    }
  | {
      kind: "analyze";
      target: "chapter" | "page" | "book";
      bookQuery?: string;
    }
  | {
      kind: "highlights_notes";
      filter: "highlights" | "notes" | "bookmarks";
      color?: string;
      topic?: string;
      bookQuery?: string;
    }
  | {
      kind: "qa";
      query: string;
      bookQuery?: string;
      questionCue?: QuestionCue;
    };

export interface AssistantCitation {
  n: number;
  documentId: string;
  documentTitle: string;
  format: DocFormat;
  locator: string;
  label: string;
  excerpt: string;
  matchedTerms?: string[];
  highlightId?: string;
  noteId?: string;
}

export interface AssistantMetric {
  label: string;
  value: string;
  detail?: string;
}

export interface AssistantTraceStep {
  label: string;
  detail: string;
}

export interface AssistantTrace {
  rule: string;
  summary: string;
  steps: AssistantTraceStep[];
  elapsedMs: number;
}

export type AssistantAction =
  | { kind: "open_ocr"; documentId: string; label: string }
  | { kind: "open_settings"; section: "library" | "reading"; label: string }
  | { kind: "open_search"; query?: string; label: string }
  | { kind: "run_prompt"; prompt: string; label: string }
  | { kind: "open_book"; documentId: string; locator?: string; label: string };

export interface ReadingTimeCalcContext {
  target: "book" | "chapter";
  bookTitle: string;
  format: DocFormat;
  progress: number;
  pageCount: number | null;
  totalWords: number;
  sliceWords?: number;
  chapterTitle?: string | null;
  resumeDetails: { activeSeconds: number; pagesRead: number } | null;
  wpm: number;
  customPph?: number;
  targetDays?: number;
  targetDateMs?: number;
  minutesPerDay?: number;
  pagesPerDay?: number;
  nowMs: number;
}

export interface AssistantBullet {
  text: string;
  citation?: number;
}

export interface AssistantResponse {
  intent: AssistantIntent["kind"];
  title: string;
  lead: string;
  bullets?: AssistantBullet[];
  metrics?: AssistantMetric[];
  citations: AssistantCitation[];
  terms?: string[];
  trace: AssistantTrace;
  readingCalc?: ReadingTimeCalcContext;
  /** Only additional ranked excerpts, never the full text or search results. */
  morePassages?: AssistantCitation[];
  note?: string;
  actions?: AssistantAction[];
  copyText: string;
  noteTitle?: string;
  noteBody?: string;
  englishWarning?: boolean;
}

export interface AssistantEvidence {
  rawQuery: string;
  scope: AssistantScope;
  targetDoc: Document | null;
  documents: Document[];
  passages?: PassageHit[];
  textSlice?: DocumentTextSlice | null;
  chapterTitle?: string | null;
  resumeDetails?: { section: string | null; activeSeconds: number; pagesRead: number } | null;
  highlights?: Highlight[];
  notes?: Note[];
  bookmarks?: Bookmark[];
  dictionaryEntries?: DictionaryEntry[];
  dictInstalled?: boolean | null;
  defaultWpm: number;
  nowMs: number;
}

export interface SelectionAnalysis {
  words: number;
  uniqueWords: number;
  sentences: number;
  avgSentenceWords: number;
  readSeconds: number;
  readLabel: string;
  readabilityGrade: number;
  readabilityLabel: string;
  keySentences: string[];
  keywords: string[];
  englishWarning: boolean;
  copyText: string;
  noteTitle: string;
  noteBody: string;
}

export interface SlashCommand {
  command: string;
  label: string;
  description: string;
  insert: string;
  submitImmediately?: boolean;
  readerOnly?: boolean;
}

export interface AssistantTurn {
  id: string;
  query: string;
  documentId: string | null;
  response: AssistantResponse;
  createdAt: number;
  context?: {
    request: AssistantIntent;
    selectedId: string | null;
    updatedAt?: number;
  };
}
