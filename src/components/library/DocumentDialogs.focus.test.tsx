// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLibrary } from "@/stores/library";
import type { Document } from "@/types";
import { DocumentDialogs, useDocDialogs } from "./DocumentDialogs";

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

let root: Root;
let showOpener = true;
let host: HTMLDivElement;

function Library() {
  const doc = useLibrary((s) => s.byId[book.id]);
  return (
    <>
      {showOpener && (
        <button type="button" data-testid="opener">
          More actions
        </button>
      )}
      {doc && (
        <button type="button" data-book-target={doc.id}>
          {doc.title}
        </button>
      )}
      <DocumentDialogs />
    </>
  );
}

// Radix moves focus back in a timer after the dialog unmounts.
const settle = () => act(async () => new Promise((done) => setTimeout(done, 0)));

function dialogButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === label)!;
}

beforeEach(async () => {
  showOpener = true;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useLibrary.getState().upsertDocuments([book]);
  await act(async () => root.render(<Library />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useLibrary.getState().dropDocuments([book.id]);
  useDocDialogs.getState().close();
  vi.unstubAllGlobals();
});

async function openEditFrom(control: HTMLElement) {
  await act(async () => {
    control.focus();
    useDocDialogs.getState().openEdit(book.id);
  });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
}

it("returns focus to the opener after Cancel in the edit dialog", async () => {
  const opener = host.querySelector<HTMLElement>('[data-testid="opener"]')!;
  await openEditFrom(opener);
  await act(async () => dialogButton("Cancel").click());
  await settle();
  expect(document.activeElement).toBe(opener);
});

it("returns focus to the opener after Escape in the edit dialog", async () => {
  const opener = host.querySelector<HTMLElement>('[data-testid="opener"]')!;
  await openEditFrom(opener);
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await settle();
  expect(document.activeElement).toBe(opener);
});

it("falls back to the document's row when the opener has gone", async () => {
  const opener = host.querySelector<HTMLElement>('[data-testid="opener"]')!;
  await openEditFrom(opener);
  showOpener = false;
  await act(async () => root.render(<Library />));
  await act(async () => dialogButton("Cancel").click());
  await settle();
  expect(document.activeElement).toBe(host.querySelector('[data-book-target="book"]'));
});

it("returns focus to the opener after Cancel in the remove dialog", async () => {
  const opener = host.querySelector<HTMLElement>('[data-testid="opener"]')!;
  await act(async () => {
    opener.focus();
    useDocDialogs.getState().openRemove([book.id]);
  });
  await act(async () => dialogButton("Cancel").click());
  await settle();
  expect(document.activeElement).toBe(opener);
});
