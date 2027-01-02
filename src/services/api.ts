/**
 * Typed wrappers for every Rust command. Components never call `invoke` directly.
 */
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import type {
  Bookmark,
  Collection,
  ContentHit,
  Document,
  DocumentPatch,
  DocumentTextSlice,
  Highlight,
  HighlightColor,
  HistoryEntry,
  LibraryInfo,
  Note,
  OcrLine,
  PassageHit,
  ReadingPosition,
  SearchResults,
  Stats,
  Tag,
  TextChunk,
  Anchor,
} from "@/types";

export type { OcrLine } from "@/types";

export interface OcrPage {
  text: string;
  lines: OcrLine[];
}

export interface OcrModelPack {
  id: string;
  sizeBytes: number;
  installed: boolean;
  /** Shipped inside the app: always installed and cannot be deleted. */
  bundled?: boolean;
}

export interface OcrStatus {
  supported: boolean;
  installedPacks: string[];
  packs: OcrModelPack[];
}

export interface LanguagePack {
  id: string;
  kind: "translation" | "dictionary";
  label: string;
  sizeBytes: number;
  installed: boolean;
}

export interface DictionaryEntry {
  headword: string;
  pos: string;
  ipa: string | null;
  senses: string[];
  wiktionaryUrl: string;
  /** For a German compound: the part of the word this entry explains. */
  part: string | null;
}

export interface LanguagePackProgress {
  pack: string;
  received: number;
  total: number;
}

interface OcrModelProgress {
  pack: string;
  received: number;
  total: number;
}

export interface AndroidAppInfo {
  /** A debug-signed build cannot be replaced by the release APK. */
  debuggable: boolean;
  /** Whether Android already lets BookShelf start the package installer. */
  canInstall: boolean;
}

export interface AndroidApkDownload {
  url: string;
  sha256: string;
  fileName: string;
}

let androidRequestId = 0;

/** Native update commands reply by id, because a download outlives the ordered bridge worker. */
async function androidCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const id = ++androidRequestId;
  let settle!: (reply: { value?: T; error?: string }) => void;
  const response = new Promise<{ value?: T; error?: string }>((done) => {
    settle = done;
  });
  const unlisten = await listen<{ id: number; value?: T; error?: string }>("bookshelf-android://reply", ({ payload }) => {
    if (payload.id === id) settle(payload);
  });
  try {
    await emit("bookshelf-android://request", { command, id, args });
    const reply = await response;
    if (reply.error !== undefined) throw new Error(reply.error);
    return reply.value as T;
  } finally {
    unlisten();
  }
}

export function logEvent(message: string) {
  if (isTauri()) void invoke("log_event", { message }).catch(() => {});
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    const file = typeof args?.path === "string" ? args.path.split(/[\\/]/).pop() : "";
    logEvent(`${cmd} ${file || ""} ${errorMessage(e)}`);
    throw e;
  }
}

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Phone or tablet build: no windows to manage, no drag & drop from a file manager. */
export const isMobile = () => typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

// URLs served by the bookfile:// protocol --------------------------------------
export const fileUrl = {
  document: (id: string) => convertFileSrc(`doc/${id}`, "bookfile").replace(/%2F/gi, "/"),
  cbzPage: (id: string, index: number) => convertFileSrc(`cbz/${id}/${index}`, "bookfile").replace(/%2F/gi, "/"),
  cover: (id: string, version: number) => convertFileSrc(`cover/${id}`, "bookfile").replace(/%2F/gi, "/") + `?v=${version}`,
  /** A file of a downloaded language pack, by the ids in `src-tauri/src/languages.rs`. */
  model: (pack: string, file: string) => convertFileSrc(`model/${pack}/${file}`, "bookfile").replace(/%2F/gi, "/"),
};

export const api = {
  openSample: () => call<string>("open_sample"),
  libraryPainted: () => call<void>("library_painted"),
  saveDiagnostics: (path: string) => call<void>("save_diagnostics", { path }),
  // documents
  loadLibrary: () => call<{ documents: Document[]; collections: Collection[]; tags: Tag[] }>("load_library"),
  listDocuments: () => call<Document[]>("list_documents"),
  getDocument: (id: string) => call<Document>("get_document", { id }),
  importPaths: (paths: string[], collectionId?: string | null, copyOnImport?: boolean) =>
    call<{ jobId: string; total: number }>("import_paths", { paths, copyOnImport, collectionId: collectionId ?? null }),
  finalizePdfImport: (
    id: string,
    contentHash: string,
    meta: { title?: string; author?: string; description?: string; published?: string; pageCount: number },
    coverJpeg: number[] | null,
  ) => call<Document>("finalize_pdf_import", { id, contentHash, meta, coverJpeg }),
  indexDocumentText: (
    id: string,
    contentHash: string,
    chunks: TextChunk[],
    reset: boolean,
    done: boolean,
    ocr?: { pageTotal: number; next: number; found: number; langs: string[] },
  ) => call<void>("index_document_text", { id, contentHash, chunks, reset, done, ocr }),
  getIndexedPdfText: (id: string) => call<Array<[string, string]>>("get_indexed_pdf_text", { id }),
  updateDocuments: (ids: string[], patch: DocumentPatch) => call<Document[]>("update_documents", { ids, patch }),
  removeDocuments: (ids: string[], deleteFiles: boolean) =>
    call<{ removed: number; trashed: number; failed: string[] }>("remove_documents", { ids, deleteFiles }),
  setCoverFromFile: (id: string, path: string) => call<Document>("set_cover_from_file", { id, path }),
  setCoverImage: (id: string, bytes: number[]) => call<Document>("set_cover_image", { id, bytes }),
  relinkDocument: (id: string, path: string, force: boolean) =>
    call<{ document: Document | null; hashMatches: boolean }>("relink_document", { id, path, force }),
  checkMissingFiles: () => call<number>("check_missing_files"),
  revealDocument: (id: string) => call<void>("reveal_document", { id }),
  readTextDocument: (id: string) => call<string>("read_text_document", { id }),

  // OCR
  getOcrLines: (id: string, page: number) => call<OcrLine[]>("get_ocr_lines", { id, page }),
  hasOcrLines: async (id: string) => (await call<OcrLine[]>("get_ocr_lines", { id })).length > 0,
  languageStatus: () => call<LanguagePack[]>("language_status"),
  languageDownload: (id: string) => call<void>("language_download", { id }),
  languageDelete: (id: string) => call<void>("language_delete", { id }),
  dictionaryLookup: (lang: string, word: string) => call<DictionaryEntry[]>("dictionary_lookup", { lang, word }),
  onLanguagePackProgress: (onProgress: (progress: LanguagePackProgress) => void) =>
    listen<LanguagePackProgress>("language-pack-progress", ({ payload }) => onProgress(payload)),
  ocrStatus: () => call<OcrStatus>("ocr_status"),
  ocrDownloadModels: (pack: string) => call<void>("ocr_download_models", { pack }),
  ocrDeleteModels: (pack: string) => call<void>("ocr_delete_models", { pack }),
  ocrRecogniseImage: (bytes: Uint8Array, langs: string[]) =>
    invoke<OcrPage>("ocr_recognise_image", bytes, { headers: { "X-Ocr-Languages": langs.join(",") } }),
  ocrRecogniseCbz: (id: string, page: number, langs: string[]) => call<OcrPage>("ocr_recognise_cbz", { id, page, langs }),
  ocrCbzPageCount: (id: string, contentHash: string) => call<number>("ocr_cbz_page_count", { id, contentHash }),
  onOcrModelProgress: (onProgress: (progress: OcrModelProgress) => void) =>
    listen<OcrModelProgress>("ocr-model-progress", ({ payload }) => onProgress(payload)),

  // collections & tags
  listCollections: () => call<Collection[]>("list_collections"),
  createCollection: (input: { name: string; parentId?: string | null; description?: string; icon?: string; color?: string }) =>
    call<Collection>("create_collection", { input: { parentId: null, ...input } }),
  updateCollection: (id: string, patch: { name?: string; description?: string; icon?: string; color?: string; parentId?: string | null }) =>
    call<Collection>("update_collection", { id, patch }),
  deleteCollection: (id: string) => call<void>("delete_collection", { id }),
  setDocumentCollections: (documentId: string, collectionIds: string[]) =>
    call<void>("set_document_collections", { documentId, collectionIds }),
  addDocumentsToCollection: (documentIds: string[], collectionId: string) =>
    call<void>("add_documents_to_collection", { documentIds, collectionId }),
  removeDocumentsFromCollection: (documentIds: string[], collectionId: string) =>
    call<void>("remove_documents_from_collection", { documentIds, collectionId }),
  listTags: () => call<Tag[]>("list_tags"),
  createTag: (name: string, color?: string) => call<Tag>("create_tag", { name, color: color ?? null }),
  updateTag: (id: string, name?: string, color?: string) => call<Tag>("update_tag", { id, name: name ?? null, color: color ?? null }),
  deleteTag: (id: string) => call<void>("delete_tag", { id }),
  setDocumentTags: (documentId: string, tagIds: string[]) => call<void>("set_document_tags", { documentId, tagIds }),
  addTagToDocuments: (documentIds: string[], tagId: string) => call<void>("add_tag_to_documents", { documentIds, tagId }),
  setNoteTags: (noteId: string, tagIds: string[]) => call<void>("set_note_tags", { noteId, tagIds }),

  // annotations
  listHighlights: (documentId?: string) => call<Highlight[]>("list_highlights", { documentId: documentId ?? null }),
  createHighlight: (input: {
    documentId: string;
    locator: string;
    label: string | null;
    anchor: Anchor;
    text: string;
    color: HighlightColor;
    comment?: string | null;
    sortKey: number;
  }) => call<Highlight>("create_highlight", { input }),
  updateHighlight: (id: string, color?: HighlightColor, comment?: string) =>
    call<Highlight>("update_highlight", { id, color: color ?? null, comment: comment ?? null }),
  deleteHighlight: (id: string) => call<void>("delete_highlight", { id }),
  listBookmarks: (documentId?: string) => call<Bookmark[]>("list_bookmarks", { documentId: documentId ?? null }),
  createBookmark: (input: { documentId: string; locator: string; label: string; description?: string | null; sortKey: number }) =>
    call<Bookmark>("create_bookmark", { input }),
  updateBookmark: (id: string, label?: string, description?: string) =>
    call<Bookmark>("update_bookmark", { id, label: label ?? null, description: description ?? null }),
  deleteBookmark: (id: string) => call<void>("delete_bookmark", { id }),

  // notes
  listNotes: (documentId?: string) => call<Note[]>("list_notes", { documentId: documentId ?? null }),
  createNote: (input: { documentId?: string | null; highlightId?: string | null; title: string; body: string }) =>
    call<Note>("create_note", { input: { documentId: null, highlightId: null, ...input } }),
  updateNote: (id: string, patch: { title?: string; body?: string; pinned?: boolean; documentId?: string | null }) =>
    call<Note>("update_note", { id, patch }),
  deleteNote: (id: string) => call<void>("delete_note", { id }),

  // reading
  getReadingPosition: (documentId: string) => call<ReadingPosition | null>("get_reading_position", { documentId }),
  /** Resolves to true when this save is the one that finished the book. */
  saveReadingPosition: (documentId: string, locator: string, progress: number) =>
    call<boolean>("save_reading_position", { documentId, locator, progress }),
  markDocumentOpened: (documentId: string) => call<void>("mark_document_opened", { documentId }),
  recordReadingSession: (s: { documentId: string; startedAt: number; endedAt: number; activeSeconds: number; pagesRead: number }) =>
    call<void>("record_reading_session", s),
  cacheGet: (documentId: string, key: string) => call<string | null>("cache_get", { documentId, key }),
  cacheSet: (documentId: string, key: string, value: string, contentHash?: string) =>
    call<void>("cache_set", { documentId, key, value, contentHash }),

  // search & stats
  search: (query: string, limit = 20, documentIds?: string[]) => call<SearchResults>("search", { query, limit, documentIds }),
  searchInDocument: (documentId: string, query: string) => call<ContentHit[]>("search_in_document", { documentId, query }),
  searchPassages: (query: string, documentId?: string | null, limit = 12) =>
    call<PassageHit[]>("search_passages", { query, documentId: documentId ?? null, limit }),
  getDocumentText: (
    documentId: string,
    opts?: { fromLocator?: string | null; toLocator?: string | null; sample?: boolean; maxChunks?: number },
  ) =>
    call<DocumentTextSlice>("get_document_text", {
      documentId,
      fromLocator: opts?.fromLocator ?? null,
      toLocator: opts?.toLocator ?? null,
      sample: opts?.sample ?? false,
      maxChunks: opts?.maxChunks ?? 32,
    }),
  getStats: (days = 30) => call<Stats>("get_stats", { days }),
  readingHistory: (limit = 300, before?: number) => call<HistoryEntry[]>("reading_history", { limit, before: before ?? null }),
  getResumeDetails: (documentId: string) =>
    call<{ section: string | null; activeSeconds: number; pagesRead: number }>("get_resume_details", { documentId }),

  // Android in-app updates (Kotlin bookshelf-android plugin)
  androidAppInfo: () => androidCall<AndroidAppInfo>("appInfo"),
  androidDownloadApk: (args: AndroidApkDownload) => androidCall<{ path: string }>("downloadApk", { ...args }),
  androidInstallApk: (path: string) => androidCall<void>("installApk", { path }),
  androidListUpdates: async () => (await androidCall<{ files: string[] }>("listUpdates")).files,
  androidDeleteUpdates: (files: string[]) => androidCall<void>("deleteUpdates", { files }),
  onAndroidUpdateProgress: (handler: (progress: { downloaded: number; total: number | null }) => void) =>
    listen<{ downloaded: number; total: number | null }>("bookshelf-android://update-progress", ({ payload }) => handler(payload)),

  // settings & data
  getSettings: () => call<Record<string, unknown>>("get_settings"),
  setSetting: (key: string, value: unknown) => call<void>("set_setting", { key, value }),
  libraryInfo: () => call<LibraryInfo>("library_info"),
  writeExport: (path: string, contents: string) => call<void>("write_export", { path, contents }),
  createBackup: (path: string) => call<number>("create_backup", { path }),
  restoreBackup: (path: string, preview = false, expectedDatabase?: string) =>
    call<{
      current: number;
      books: number;
      highlights: number;
      notes: number;
      failedCovers: string[];
      needsRelink: number;
      databaseHash: string;
    }>("restore_backup", {
      path,
      preview,
      expectedDatabase,
    }),
  runMaintenance: () =>
    call<{ integrity: string; sizeBefore: number; sizeAfter: number; orphanCoversRemoved: number; orphanFilesRemoved: number }>(
      "run_maintenance",
    ),
};

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}
