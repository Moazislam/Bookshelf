// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "@/services/api";
import { useLibrary } from "@/stores/library";
import type { Document } from "@/types";
import { DocumentMenu } from "./DocumentMenu";

vi.mock("./DocumentDialogs", () => ({
  requestLibraryRemoval: vi.fn(),
  useDocDialogs: () => ({ openEdit: vi.fn(), openRemove: vi.fn() }),
}));

const book: Document = {
  id: "book",
  title: "Test book",
  contentHash: "hash",
  path: "/book.epub",
  fileName: "book.epub",
  format: "epub",
  author: null,
  description: null,
  publisher: null,
  published: null,
  language: null,
  fileSize: 100,
  pageCount: null,
  hasCover: false,
  status: "unread",
  favorite: false,
  progress: 0,
  addedAt: 1,
  openedAt: null,
  updatedAt: 1,
  missing: false,
  remoteOnly: false,
  metadataReady: true,
  textIndexed: false,
  textSource: null,
  tagIds: [],
  collectionIds: [],
  highlightCount: 0,
  noteCount: 0,
};
const tags = ["Fiction", "Travel"].map((name) => ({ id: name.toLowerCase(), name, color: "blue", documentCount: 0, noteCount: 0 }));

function Card() {
  const doc = useLibrary((state) => state.byId[book.id]);
  return (
    <DocumentMenu doc={doc} className="">
      {(menu) => <div>{menu}</div>}
    </DocumentMenu>
  );
}

let root: Root;
let host: HTMLDivElement;
let savedTagIds: string[];
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: true }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  savedTagIds = [];
  useLibrary.getState().upsertDocuments([book]);
  useLibrary.setState({ tags });
  vi.spyOn(api, "getDocument").mockImplementation(async () => ({ ...book, tagIds: savedTagIds }));
  vi.spyOn(api, "listDocuments").mockImplementation(async () => [{ ...book, tagIds: savedTagIds }]);
  vi.spyOn(api, "listTags").mockResolvedValue(tags);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Card />
      </MemoryRouter>,
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click());
  const tagSection = [...document.querySelectorAll("details")].find(
    (details) => details.querySelector("summary")?.textContent?.trim() === "Tags",
  );
  tagSection!.open = true;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useLibrary.getState().dropDocuments([book.id]);
  useLibrary.setState({ tags: [] });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function tagButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((button) => button.textContent === label)!;
}

function deferWrite() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function persistTags(_id: string, ids: string[]) {
  savedTagIds = ids;
}

it("keeps both tags when two choices are made before the first write settles", async () => {
  const firstWrite = deferWrite();
  const write = vi
    .spyOn(api, "setDocumentTags")
    .mockImplementationOnce(async (id, ids) => {
      await firstWrite.promise;
      await persistTags(id, ids);
    })
    .mockImplementation(persistTags);

  await act(async () => {
    tagButton("Fiction").click();
    tagButton("Travel").click();
  });
  await act(async () => firstWrite.resolve());

  expect(write.mock.calls).toEqual([
    [book.id, ["fiction"]],
    [book.id, ["fiction", "travel"]],
  ]);
  expect(savedTagIds).toEqual(["fiction", "travel"]);
  expect(tagButton("Fiction").getAttribute("aria-pressed")).toBe("true");
  expect(tagButton("Travel").getAttribute("aria-pressed")).toBe("true");
});

it("reports a rejected write and retains the following successful choice", async () => {
  const firstWrite = deferWrite();
  const notify = vi.spyOn(toast, "error").mockImplementation(() => 0);
  const write = vi.spyOn(api, "setDocumentTags").mockReturnValueOnce(firstWrite.promise).mockImplementation(persistTags);

  await act(async () => {
    tagButton("Fiction").click();
    tagButton("Travel").click();
  });
  await act(async () => firstWrite.reject(new Error("Cannot write tags")));

  expect(write.mock.calls).toEqual([
    [book.id, ["fiction"]],
    [book.id, ["travel"]],
  ]);
  expect(notify).toHaveBeenCalledWith("Could not update tags", { description: "Cannot write tags" });
  expect(tagButton("Fiction").getAttribute("aria-pressed")).toBe("false");
  expect(tagButton("Travel").getAttribute("aria-pressed")).toBe("true");
});

it("preserves a committed tag when the library refresh fails before another tap", async () => {
  const notify = vi.spyOn(toast, "error").mockImplementation(() => 0);
  const write = vi.spyOn(api, "setDocumentTags").mockImplementation(persistTags);
  vi.mocked(api.listDocuments).mockRejectedValueOnce(new Error("Cannot refresh documents"));

  await act(async () => tagButton("Fiction").click());
  expect(tagButton("Fiction").getAttribute("aria-pressed")).toBe("false");
  expect(notify).toHaveBeenCalledWith("Could not refresh tags", { description: "Cannot refresh documents" });
  await act(async () => tagButton("Travel").click());

  expect(write).toHaveBeenLastCalledWith(book.id, ["fiction", "travel"]);
  expect(savedTagIds).toEqual(["fiction", "travel"]);
  expect(tagButton("Fiction").getAttribute("aria-pressed")).toBe("true");
  expect(tagButton("Travel").getAttribute("aria-pressed")).toBe("true");
});
