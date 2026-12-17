import { open } from "@tauri-apps/plugin-dialog";
import { toast } from "sonner";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import type { Document } from "@/types";
import { relinkDocument } from "./actions";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/services/api", () => ({ api: { relinkDocument: vi.fn() }, errorMessage: (e: Error) => e.message }));
vi.mock("@/components/ui/ConfirmDialog", () => ({ ask: vi.fn() }));
vi.mock("@/services/pdfProcessing", () => ({ enqueuePdfProcessing: vi.fn() }));
vi.mock("@/stores/library", () => ({ useLibrary: {}, refreshLibrary: vi.fn() }));
vi.mock("@/features/undoRemoval", () => ({ flushUndoRemovals: vi.fn(), queueUndoRemoval: vi.fn() }));

const missing = { id: "missing", fileName: "reading.pdf", format: "pdf", missing: true } as Document;

beforeEach(() => {
  vi.clearAllMocks();
});

it("leaves a missing book alone when the reader cancels Locate", async () => {
  vi.mocked(open).mockResolvedValueOnce(null);
  await relinkDocument(missing);
  expect(toast.error).not.toHaveBeenCalled();
  expect(api.relinkDocument).not.toHaveBeenCalled();
});

it("reports a rejected Locate picker without attempting to change the book", async () => {
  vi.mocked(open).mockRejectedValueOnce(new Error("Picker unavailable"));
  await relinkDocument(missing);
  expect(toast.error).toHaveBeenCalledWith("Could not open the file picker", { description: "Picker unavailable" });
  expect(api.relinkDocument).not.toHaveBeenCalled();
});
