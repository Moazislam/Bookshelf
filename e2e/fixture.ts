// Vite-only test entry. Production builds load src/main.tsx directly.
import { mockIPC, mockWindows, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { version } from "../package.json";
mockWindows("main");
mockConvertFileSrc("windows");
const titles = [
  "The Night Library",
  "A Room by the Sea",
  "A Field Guide to Clouds",
  "The Glass Orchard",
  "Travels in Upper Egypt",
  "Tidal Patterns",
  "Under the Cedar",
  "Notes on Architecture",
  "The Map Room",
  "Letters from Alexandria",
  "Small Hours",
  "The Blue Garden",
];
const authors = ["Mira Adel", "Clara Woods", "Karim Omar", "Evelyn Hart", "Tariq Nour", "Jo Park"];
const now = Date.now();
const books = titles.map((title, i) => ({
  title,
  id: String(i),
  path: title + ".txt",
  fileName: title + ".txt",
  author: authors[i % authors.length],
  contentHash: "fixture" + i,
  format: "txt",
  fileSize: 1024000 + i * 12000,
  status: i < 3 ? "reading" : "unread",
  progress: i < 3 ? 0.62 - i * 0.22 : 0,
  addedAt: now - (i + 1) * 86400000,
  updatedAt: now,
  openedAt: i < 3 ? now - i * 7200000 : null,
  textIndexed: true,
  metadataReady: true,
  missing: false,
  remoteOnly: false,
  collectionIds: [],
  tagIds: [],
  highlightCount: i === 0 ? 1 : 0,
  noteCount: 0,
}));
if (location.search.includes("many")) {
  const arabic = ["موسم الهجرة إلى الشمال", "الأيام", "ثلاثية القاهرة"];
  const template = books[5];
  for (let i = books.length; i < 1000; i++) {
    const title = i % 9 === 4 ? arabic[Math.floor(i / 9) % 3] + " " + i : titles[i % 12] + " " + i;
    books.push({
      ...template,
      id: String(i),
      title,
      author: authors[i % 6],
      contentHash: "fixture" + i,
      addedAt: now - (i + 1) * 86400000,
    });
  }
  books.forEach((book, i) =>
    Object.assign(book, {
      pageCount: i % 7 === 3 ? null : 60 + ((i * 137) % 1100),
      hasCover: i === 1 || i === 4,
      favorite: i % 11 === 2,
      missing: i % 13 === 6,
    }),
  );
}
if (location.search.includes("finished")) books[1].status = "completed";
const fresh = location.search.includes("fresh");
if (location.search.includes("pdf")) books[0].format = "pdf";
if (location.search.includes("large")) books[0].addedAt = now - 15 * 86400000;
if (location.search.includes("range"))
  Object.assign(books[0], { format: "pdf", fileName: "range.pdf", fileSize: 210 * 1024 * 1024, textIndexed: false });
const collections = location.search.includes("collections")
  ? [
      { id: "science", name: "Science", parentId: null, color: "ink", documentCount: 14 },
      { id: "space", name: "Space and the very long history of looking up", parentId: "science", color: "plum", documentCount: 6 },
      { id: "mars", name: "كتب المريخ", parentId: "space", color: "rose", documentCount: 2 },
      { id: "fiction", name: "Fiction", parentId: null, color: "moss", documentCount: 31 },
    ]
  : [];
const quote = "At dusk the library grew a second door.";
const page =
  quote +
  "\n\nMira was shelving the last atlas when she heard a brass bell. Beyond the new door a little ferry waited, its lantern mirrored in the black water. The ferryman held out his hand for her library card.\n\n‘How long may I borrow the boat?’ she asked.\n\n‘Until the end of this chapter.’";
// The usual text fits on one screen; the long one has to be read to its end.
const long = location.search.includes("long");
const text = long ? Array(12).fill(page).join("\n\n") : page;
const settings = { "app.tourState": "skipped", "app.lastSeenVersion": version, "appearance.theme": "light", "app.checkUpdates": false };
const syncMode = new URLSearchParams(location.search).get("sync");
const isMobileUA = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
if (syncMode === "remote" || syncMode === "remote-offline") {
  Object.assign(books[3], { missing: true, remoteOnly: true, hasCover: false });
  Object.assign(books[4], { missing: true, remoteOnly: true, hasCover: false });
}
const syncState: {
  enabled: boolean;
  supportsListening: boolean;
  deviceName: string;
  port: number | null;
  addresses: string[];
  pairingOpen: boolean;
  restorePending: boolean;
  peers: Array<{
    deviceId: string;
    name: string;
    platform: string;
    lastSyncAt: number | null;
    state: "idle" | "syncing" | "offline" | "firstMerge" | "removals" | "unpaired" | "error";
    message: string | null;
    removals: number;
    pendingChanges?: number;
    manualSync?: boolean;
    syncStartedAt?: number | null;
    awaitingRemoteCombine?: boolean;
    pendingSends?: number;
  }>;
  mergeBackups: Array<{
    id: string;
    peerDeviceId: string;
    peerName: string;
    createdAt: number;
    booksAdded: number;
    booksMatched: number;
    booksRemoved: number;
  }>;
  recentActivity: Array<{
    id: string;
    timestamp: number;
    peerDeviceId: string;
    peerName: string;
    direction: string;
    summary: string;
  }>;
} = {
  enabled: Boolean(syncMode) && syncMode !== "start",
  supportsListening: !isMobileUA,
  deviceName: isMobileUA ? "My Phone" : "Desk PC",
  port: isMobileUA ? null : 51234,
  addresses: isMobileUA ? [] : ["192.168.1.12"],
  pairingOpen: false,
  restorePending: false,
  mergeBackups:
    syncMode === "status"
      ? [
          {
            id: "backup-1",
            peerDeviceId: "phone-1",
            peerName: "Pixel 9",
            createdAt: now - 3600_000,
            booksAdded: 3,
            booksMatched: 8,
            booksRemoved: 0,
          },
        ]
      : [],
  recentActivity:
    syncMode === "status"
      ? [
          {
            id: "act-1",
            timestamp: now - 7200_000,
            peerDeviceId: "phone-1",
            peerName: "Pixel 9",
            direction: "received",
            summary: "2 books added, reading progress updated",
          },
        ]
      : [],
  peers:
    syncMode === "first"
      ? [{ deviceId: "phone-1", name: "My Phone", platform: "android", lastSyncAt: null, state: "firstMerge", message: null, removals: 0 }]
      : syncMode === "removals"
        ? [
            {
              deviceId: "phone-1",
              name: "My Phone",
              platform: "android",
              lastSyncAt: now - 600000,
              state: "removals",
              message: null,
              removals: 14,
            },
          ]
        : syncMode === "remote"
          ? [
              {
                deviceId: "desk-1",
                name: "Desk PC",
                platform: "windows",
                lastSyncAt: now - 300000,
                state: "idle",
                message: null,
                removals: 0,
              },
            ]
          : syncMode === "remote-offline"
            ? [
                {
                  deviceId: "desk-1",
                  name: "Desk PC",
                  platform: "windows",
                  lastSyncAt: now - 7200_000,
                  state: "offline",
                  message: null,
                  removals: 0,
                },
              ]
            : syncMode === "status"
              ? [
                  {
                    deviceId: "phone-1",
                    name: "Pixel 9",
                    platform: "android",
                    lastSyncAt: now - 7200_000,
                    state: "offline",
                    message: null,
                    removals: 0,
                    pendingChanges: 3,
                  },
                ]
              : [],
};
let pendingPairResolve: ((peer: (typeof syncState.peers)[number]) => void) | null = null;
let pendingPairReject: ((err: Error) => void) | null = null;
let firewallBlocked = new URLSearchParams(location.search).has("blocked");
const qrPath =
  "M0 0h7v1h-7zM14 0h7v1h-7zM0 1h1v5h-1zM6 1h1v5h-1zM14 1h1v5h-1zM20 1h1v5h-1zM2 2h3v3h-3zM16 2h3v3h-3zM0 6h7v1h-7zM14 6h7v1h-7z";
let pairingPromptTimer: ReturnType<typeof setTimeout> | undefined;
const canceledDownloads = new Set<string>();
const cloneSyncStatus = () => ({
  ...syncState,
  addresses: [...syncState.addresses],
  peers: syncState.peers.map((p) => ({ ...p })),
  mergeBackups: syncState.mergeBackups.map((b) => ({ ...b })),
  recentActivity: syncState.recentActivity.map((a) => ({ ...a })),
});
// As in the app: the pairing event comes first, and the first sync is ready a moment later.
const addPeer = (peer: (typeof syncState.peers)[number]) => {
  syncState.peers = [...syncState.peers.filter((p) => p.deviceId !== peer.deviceId), peer];
  void emit("sync-pairing-ended", { paired: true, deviceId: peer.deviceId, message: null });
  void emit("sync-status", cloneSyncStatus());
  setTimeout(() => {
    syncState.peers = syncState.peers.map((p) => (p.deviceId === peer.deviceId ? { ...p, state: "firstMerge" as const } : p));
    void emit("sync-status", cloneSyncStatus());
  }, 500);
};
mockIPC(
  async (command, args: any) => {
    switch (command) {
      case "get_settings":
        return {
          ...settings,
          ...(location.search.includes("translate") ? { "translate.books": { "0": { from: "en", to: "de" } } } : {}),
          ...(location.search.includes("large") ? { "appearance.textSize": "larger", "appearance.direction": "rtl" } : {}),
          ...(fresh ? { "app.tourState": sessionStorage.getItem("tour") ?? "new", "app.lastSeenVersion": "0.6.0" } : {}),
          "app.readerTourSeen": sessionStorage.getItem("readerTourSeen") === "true",
          "reading.sideTrim": JSON.parse(sessionStorage.getItem("trim") ?? "{}"),
          "library.queue": JSON.parse(sessionStorage.getItem("queue") ?? "[]"),
          ...JSON.parse(sessionStorage.getItem("view") ?? "{}"),
          lastBackupAt: Number(sessionStorage.getItem("lastBackupAt")),
        };
      case "set_setting":
        if (args.key === "app.tourState") sessionStorage.setItem("tour", args.value);
        if (args.key === "app.readerTourSeen") sessionStorage.setItem("readerTourSeen", String(args.value));
        if (args.key === "reading.sideTrim") sessionStorage.setItem("trim", JSON.stringify(args.value));
        if (args.key === "library.queue") sessionStorage.setItem("queue", JSON.stringify(args.value));
        if (args.key === "library.view" || args.key === "library.layout")
          sessionStorage.setItem("view", JSON.stringify({ ...JSON.parse(sessionStorage.getItem("view") ?? "{}"), [args.key]: args.value }));
        if (args.key === "lastBackupAt") sessionStorage.setItem("lastBackupAt", String(args.value));
        return;
      case "plugin:app|version":
        return version;
      case "open_sample":
        sessionStorage.setItem("sample", "yes");
        return "0";
      case "library_painted":
        document.body.dataset.paintCount = String(Number(document.body.dataset.paintCount ?? 0) + 1);
        document.body.dataset.booksAtPaint = String(document.querySelectorAll('main a[href^="#/read/"]').length);
        return;
      case "load_library":
        if (location.search.includes("stall"))
          await new Promise<void>((resolve) => window.addEventListener("resume-library", () => resolve(), { once: true }));
        if (location.search.includes("fail-load")) throw new Error("Fixture library unavailable");
        return { documents: fresh && !sessionStorage.getItem("sample") ? [] : structuredClone(books), tags: [], collections };
      case "list_documents":
        return structuredClone(books);
      case "list_tags":
        return [];
      case "list_collections":
        return collections;
      case "language_status":
        if (location.search.includes("translate")) return [{ id: "en-de", installed: true }];
        return [];
      case "ocr_status":
        // The OCR journey runs with PaddleOCR "installed"; everywhere else OCR is unavailable.
        return location.search.includes("range")
          ? { supported: true, installedPacks: ["core"], packs: [] }
          : { supported: false, installedPacks: [], packs: [] };
      case "ocr_recognise_image": {
        // Stands in for PaddleOCR: only a page with dark pixels (the scanned words) yields text.
        const bitmap = await createImageBitmap(new Blob([args as Uint8Array], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        let dark = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 200) dark++;
        return { text: dark > 100 ? "Lantern Library" : "", lines: [] };
      }
      case "index_document_text":
        sessionStorage.setItem("indexed", JSON.stringify(args.chunks));
        books[0].textIndexed = args.done;
        Object.assign(books[0], { textSource: args.ocr ? "ocr" : args.chunks.length ? "native" : "none" });
        if (args.ocr) sessionStorage.setItem("ocrBatch", JSON.stringify(args));
        return;
      case "save_reading_position": {
        const book = books[Number(args.documentId)];
        if (!long || args.progress < 0.995 || book.status !== "reading") return false;
        book.status = "completed";
        return true;
      }
      case "get_resume_details":
        return long ? { section: null, activeSeconds: 12240, pagesRead: 180 } : null;
      case "get_document":
        return structuredClone(books[Number(args.id)]);
      case "create_highlight": {
        const saved = JSON.parse(sessionStorage.getItem("highlights") ?? "[]");
        const highlight = { ...args.input, id: String(saved.length), createdAt: Date.now() };
        sessionStorage.setItem("highlights", JSON.stringify([...saved, highlight]));
        return highlight;
      }
      case "list_highlights":
        if (books[0].format === "pdf") return JSON.parse(sessionStorage.getItem("highlights") ?? "[]");
        return [
          {
            id: "sample",
            documentId: "0",
            documentTitle: "The Night Library",
            label: location.search.includes("large") ? "Page 123" : "Start",
            locator: "c0",
            text: location.search.includes("large") ? "\u0643\u062a\u0627\u0628 Library 2026" : quote,
            color: "yellow",
            anchor: { kind: "text", start: 0, end: quote.length, quote: { exact: quote, prefix: "", suffix: "" } },
            createdAt: now,
          },
        ];
      case "read_text_document":
        return text;
      case "list_notes":
        if (!location.search.includes("large")) return [];
        return [
          {
            id: "note-rtl",
            title: "Bilingual note",
            body: "English / \u0645\u0643\u062a\u0628\u0629",
            documentId: "0",
            documentTitle: "The Night Library",
            tagIds: [],
            createdAt: now - 120000,
            updatedAt: now - 120000,
          },
        ];
      case "list_bookmarks":
      case "list_languages":
        return [];
      case "search":
        return {
          documents: books.filter(
            (b) => b.title.toLowerCase().includes(args.query.toLowerCase()) && (!args.documentIds || args.documentIds.includes(b.id)),
          ),
          notes: [],
          content: [],
          highlights: [],
        };
      case "plugin:dialog|open": {
        const folder = "C:/Documents/Reading group/Shared reference library/December selections/";
        if (args.options?.directory) return args.options.multiple ? [folder + "Books"] : "C:/Private backups";
        return args.options?.multiple ? [folder + "sample.txt"] : "backup.zip";
      }
      case "plugin:dialog|save":
        return "backup.zip";
      case "create_backup": {
        const paths = JSON.parse(sessionStorage.getItem("backupPaths") ?? "[]");
        sessionStorage.setItem("backupPaths", JSON.stringify([...paths, args.path]));
        return 1024;
      }
      case "restore_backup":
        return {
          databaseHash: "preview",
          current: 12,
          books: 3,
          highlights: 2,
          notes: 1,
          needsRelink: !args.preview && location.search.includes("relink") ? 1 : 0,
          failedCovers: args.preview ? [] : ["cover.jpg"],
        };
      case "import_paths": {
        const attempt = Number(sessionStorage.getItem("importCount")) + 1;
        const jobId = "import-" + attempt;
        sessionStorage.setItem("importCount", String(attempt));
        sessionStorage.setItem("importRequest", JSON.stringify(args));
        setTimeout(
          () =>
            void emit("import-complete", {
              jobId,
              imported: attempt === 1 ? ["0"] : [],
              relinked: [],
              duplicates: [],
              warnings: [],
              pdfPending: [],
              errors: [{ fileName: "broken.pdf", message: attempt === 1 ? "Invalid PDF" : "Still invalid", path: "broken.pdf" }],
            }),
          50,
        );
        return { jobId, total: attempt === 1 ? 2 : 1 };
      }
      case "get_stats":
        return {
          totals: {
            documents: 12,
            reading: 3,
            sessions: 53,
            pagesRead: 523,
            readingSeconds: 72000,
            highlights: 18,
            bookmarks: 6,
            notes: 9,
          },
          activity: Array.from({ length: args.days }, (_, i) => ({
            date: new Date(now - (args.days - 1 - i) * 86400000).toISOString().slice(0, 10),
            // Long ranges have days without reading.
            seconds: args.days > 90 && i % 6 === 0 ? 0 : 600 + ((i * 701) % 2400),
            pages: 5 + (i % 10),
            highlights: i % 3,
            completed: 0,
            sessions: 2,
          })),
          byStatus: [
            { key: "reading", count: 3 },
            { key: "unread", count: 9 },
          ],
          byFormat: [{ key: "txt", count: 12, seconds: 72000 }],
          byCollection: [],
          addedPerMonth: [],
          streakDays: 7,
        };
      case "sync_status":
        return cloneSyncStatus();
      case "sync_set_enabled":
        syncState.enabled = Boolean(args.on);
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_set_device_name":
        syncState.deviceName = String(args.name ?? syncState.deviceName);
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_set_active":
        return;
      case "sync_request_permission":
        return "granted";
      case "sync_position_device":
        return null;
      case "sync_position_info":
        return {
          device: null,
          previousLocator: null,
          previousProgress: null,
          syncedLocator: null,
          syncedProgress: null,
          updatedAt: null,
        };
      case "sync_clear_position_undo":
        return;
      case "sync_undo_merge": {
        const backup = syncState.mergeBackups.find((b) => b.id === args.backupId);
        syncState.mergeBackups = syncState.mergeBackups.filter((b) => b.id !== args.backupId);
        if (backup) {
          syncState.peers = syncState.peers.filter((p) => p.deviceId !== backup.peerDeviceId);
          syncState.recentActivity.unshift({
            id: "act-undo",
            timestamp: Date.now(),
            peerDeviceId: backup.peerDeviceId,
            peerName: backup.peerName,
            direction: "undone",
            summary: `Undid combining libraries with ${backup.peerName}`,
          });
        }
        void emit("sync-applied", { documents: [] });
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      }
      case "sync_send_book": {
        const peer = syncState.peers.find((p) => p.deviceId === args.deviceId);
        if (peer) peer.pendingSends = (peer.pendingSends ?? 0) + 1;
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      }
      case "sync_open_pairing":
        syncState.pairingOpen = true;
        clearTimeout(pairingPromptTimer);
        if (syncMode === "pair") {
          pairingPromptTimer = setTimeout(() => {
            if (syncState.pairingOpen) {
              void emit("sync-pairing", { code: "482917", deviceName: "My Phone", platform: "android" });
            }
          }, 60);
        }
        void emit("sync-status", cloneSyncStatus());
        return { qr: { size: 21, path: qrPath }, expiresInMs: 180_000 };
      case "sync_firewall_blocked":
        return firewallBlocked;
      case "sync_allow_firewall":
        firewallBlocked = false;
        return;
      case "sync_pair_with_code": {
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (String(args.code).includes("expired")) return { peer: null, problem: "expired", computer: "Desk PC" };
        const peer = {
          deviceId: "desk-1",
          name: "Desk PC",
          platform: "windows",
          lastSyncAt: null,
          state: "idle" as const,
          message: null,
          removals: 0,
        };
        addPeer(peer);
        return { peer, problem: null, computer: "Desk PC" };
      }
      case "sync_cancel_pairing":
        syncState.pairingOpen = false;
        clearTimeout(pairingPromptTimer);
        if (pendingPairReject) {
          const reject = pendingPairReject;
          pendingPairResolve = null;
          pendingPairReject = null;
          void emit("sync-pairing-ended", { paired: false, message: "Pairing was cancelled." });
          reject(new Error("Pairing was cancelled."));
        }
        return;
      case "sync_find_devices":
        return syncMode === "pair" ? [{ name: "Desk PC", address: "192.168.1.12:51234" }] : [];
      case "sync_pair_with":
        return new Promise((resolve, reject) => {
          pendingPairResolve = resolve;
          pendingPairReject = reject;
          setTimeout(() => {
            void emit("sync-pairing", { code: "482917", deviceName: "Desk PC", platform: "windows" });
          }, 40);
        });
      case "sync_answer_pairing": {
        syncState.pairingOpen = false;
        const accepted = Boolean(args.accept);
        if (accepted) {
          const peer = {
            deviceId: pendingPairResolve ? "desk-1" : "phone-1",
            name: pendingPairResolve ? "Desk PC" : "My Phone",
            platform: pendingPairResolve ? "windows" : "android",
            lastSyncAt: null,
            state: "idle" as const,
            message: null,
            removals: 0,
          };
          const resolve = pendingPairResolve;
          pendingPairResolve = null;
          pendingPairReject = null;
          addPeer(peer);
          resolve?.(peer);
        } else {
          const reject = pendingPairReject;
          pendingPairResolve = null;
          pendingPairReject = null;
          void emit("sync-pairing-ended", { paired: false, message: "The code did not match." });
          reject?.(new Error("The code did not match."));
        }
        return;
      }
      case "sync_preview": {
        const peer = syncState.peers.find((p) => p.deviceId === args.deviceId);
        if (peer?.state === "removals") {
          return {
            booksAdded: [],
            addedCount: 0,
            booksMatched: 0,
            booksRemoved: ["Old Atlas", "River Notes", "Winter Letters", "Harbour Guide", "Paper Boats"],
            removedCount: 14,
            tagsMerged: [],
            tagsMergedCount: 0,
          };
        }
        if (peer?.state !== "firstMerge") throw new Error("Sync first to preview these changes.");
        return {
          booksAdded: ["Cedar Atlas", "Harbour Tales", "Morning Pages", "Old Maps", "City Sketches", "Starlight"],
          addedCount: 17,
          booksMatched: 3,
          booksRemoved: [],
          removedCount: 0,
          tagsMerged: ["History"],
          tagsMergedCount: 1,
          peerPreview: isMobileUA ? { added: 4, matched: 3, removed: 0, tagsMerged: 1 } : null,
        };
      }
      case "sync_approve": {
        const peer = syncState.peers.find((p) => p.deviceId === args.deviceId);
        syncState.peers = syncState.peers.map((p) =>
          p.deviceId === args.deviceId ? { ...p, state: "idle", lastSyncAt: Date.now(), removals: 0, pendingChanges: 0 } : p,
        );
        if (peer) {
          syncState.mergeBackups.unshift({
            id: "backup-new",
            peerDeviceId: peer.deviceId,
            peerName: peer.name,
            createdAt: Date.now(),
            booksAdded: 17,
            booksMatched: 3,
            booksRemoved: 0,
          });
          syncState.recentActivity.unshift({
            id: "act-combine",
            timestamp: Date.now(),
            peerDeviceId: peer.deviceId,
            peerName: peer.name,
            direction: "combined",
            summary: "Combined libraries: 17 books added, 3 books on both",
          });
        }
        void emit("sync-status", cloneSyncStatus());
        void emit("sync-applied", { documents: [] });
        return cloneSyncStatus();
      }
      case "sync_keep_books":
        syncState.peers = syncState.peers.map((p) => (p.deviceId === args.deviceId ? { ...p, state: "idle", removals: 0 } : p));
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_now":
        syncState.peers = syncState.peers.map((p) =>
          !args.deviceId || p.deviceId === args.deviceId ? { ...p, state: "idle", lastSyncAt: Date.now() } : p,
        );
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_unpair":
        syncState.peers = syncState.peers.filter((p) => p.deviceId !== args.deviceId);
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_resolve_restore":
        syncState.restorePending = false;
        void emit("sync-status", cloneSyncStatus());
        return cloneSyncStatus();
      case "sync_download_book": {
        const docId = String(args.documentId);
        canceledDownloads.delete(docId);
        await emit("sync-download", { documentId: docId, state: "downloading", received: 50, total: 100, message: null });
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (canceledDownloads.has(docId)) {
          await emit("sync-download", { documentId: docId, state: "canceled", received: 50, total: 100, message: null });
          throw new Error("Download cancelled");
        }
        const target = books.find((b) => b.id === docId);
        if (target) Object.assign(target, { remoteOnly: false, missing: false });
        await emit("sync-download", { documentId: docId, state: "done", received: 100, total: 100, message: null });
        return;
      }
      case "sync_cancel_download":
        canceledDownloads.add(String(args.documentId));
        return;
      default:
        return null;
    }
  },
  { shouldMockEvents: true },
);
await import("../src/main");
