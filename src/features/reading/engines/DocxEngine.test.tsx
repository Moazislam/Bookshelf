// @vitest-environment jsdom

import { renderAsync } from "docx-preview";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { fileUrl } from "@/services/api";
import type { Document } from "@/types";
import { useReader } from "../store";
import { DocxEngine } from "./DocxEngine";

vi.mock("docx-preview", () => ({ renderAsync: vi.fn() }));

it("keeps DOCX content and its generated stylesheet inside the sandboxed reader frame", async () => {
  const book = { id: "test-docx", format: "docx", language: "de-DE" } as Document;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("")));
  vi.spyOn(fileUrl, "document").mockReturnValue("/book.docx");
  useReader.getState().reset(book);

  // docx-preview builds nodes with the global document before appending them to its targets.
  const stylesheet = document.createElement("style");
  stylesheet.id = "test-docx-stylesheet";
  stylesheet.textContent = "p { color: rgb(1, 2, 3); }";
  const content = document.createElement("div");
  content.className = "bs-docx-wrapper";
  content.innerHTML = '<section class="bs-docx"><article><p>A Word document.</p></article></section>';
  vi.mocked(renderAsync).mockImplementation(async (_data, body, styles) => {
    styles?.append(stylesheet);
    body.append(content);
  });

  try {
    await act(async () => root.render(<DocxEngine doc={book} initial={null} />));

    const frame = host.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("allow-same-origin");
    const frameDocument = frame?.contentDocument;
    // Pages lay out in standards mode, as they did in the app document.
    expect(frameDocument?.compatMode).toBe("CSS1Compat");
    expect(renderAsync).toHaveBeenCalledOnce();
    const [, body, styles] = vi.mocked(renderAsync).mock.calls[0];
    expect(body.ownerDocument).toBe(frameDocument);
    expect(styles?.ownerDocument).toBe(frameDocument);
    expect(frameDocument?.getElementById(stylesheet.id)).toBe(stylesheet);
    expect(frameDocument?.body.contains(content)).toBe(true);
    expect(body.lang).toBe("de-DE");
    expect(document.getElementById(stylesheet.id)).toBeNull();
    expect(document.body.contains(content)).toBe(false);

    await act(async () => useReader.getState().set({ findQuery: "Word" }));
    expect(frameDocument?.querySelector("mark.bs-search")?.textContent).toBe("Word");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useReader.getState().reset(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
