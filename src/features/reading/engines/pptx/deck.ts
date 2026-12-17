import { readPptx, type PptxSourceModel } from "@pptx-glimpse/document";
import { renderPptxSourceModelToSvg } from "pptx-glimpse";
import { api, fileUrl } from "@/services/api";
import { useLibrary } from "@/stores/library";
import type { PptxDeck } from "./slides";

function readNotes(source: PptxSourceModel) {
  const { rawParts, relationships } = source.packageGraph;
  const parts = new Map(rawParts?.map((part) => [part.partPath as string, part]));
  const rels = new Map(relationships.map(({ sourcePartPath, relationships }) => [sourcePartPath, relationships]));
  const decoder = new TextDecoder();
  const parser = new DOMParser();
  return source.presentation.slidePartPaths.map((path) => {
    const rel = rels.get(path)?.find((rel) => rel.type.endsWith("/notesSlide") && rel.targetMode !== "External");
    if (!rel) return "";
    // Resolve the package path even when the notes part number differs from the slide number.
    let target: string;
    try {
      target = new URL(rel.target, new URL(path, "https://package.invalid/")).pathname.slice(1);
    } catch {
      return "";
    }
    const part = parts.get(target);
    if (part?.kind !== "binary") return "";
    const xml = parser.parseFromString(decoder.decode(part.bytes), "application/xml");
    const paragraphs: string[] = [];
    for (const shape of xml.getElementsByTagNameNS("*", "sp")) {
      const placeholder = shape.getElementsByTagNameNS("*", "ph")[0];
      if (placeholder && placeholder.getAttribute("type") !== "body") continue;
      for (const paragraph of shape.getElementsByTagNameNS("*", "p")) {
        const text = [...paragraph.children]
          .map((run) => (run.localName === "br" ? "\n" : (run.getElementsByTagNameNS("*", "t")[0]?.textContent ?? "")))
          .join("");
        paragraphs.push(text);
      }
    }
    return paragraphs.join("\n").trim();
  });
}

export async function loadPptx(id: string, signal: AbortSignal): Promise<PptxDeck> {
  const response = await fetch(fileUrl.document(id), { signal });
  if (!response.ok) throw new Error(`PowerPoint file could not be loaded (HTTP ${response.status}).`);
  const source = readPptx(new Uint8Array(await response.arrayBuffer()));
  const total = source.presentation.slidePartPaths.length;
  if (!total) throw new Error("This presentation has no slides.");
  const size = source.presentation.slideSize;
  const aspect = size && size.width > 0 && size.height > 0 ? size.width / size.height : 16 / 9;
  const cache = new Map<number, Promise<string>>();
  return {
    id,
    total,
    aspect,
    notes: readNotes(source),
    slide(page) {
      const pending =
        cache.get(page) ??
        renderPptxSourceModelToSvg(source, { slides: [page] })
          .then(({ slides }) => {
            const slide = slides[0];
            if (!slide) throw new Error(`Slide ${page} could not be rendered.`);
            return slide.svg;
          })
          .catch((error) => {
            cache.delete(page);
            throw error;
          });
      cache.delete(page);
      cache.set(page, pending);
      // Main slides and thumbnails share recent renders without retaining an entire large deck.
      if (cache.size > 24) cache.delete(cache.keys().next().value!);
      return pending;
    },
  };
}

export async function savePptxCover(deck: PptxDeck, signal: AbortSignal) {
  const url = URL.createObjectURL(new Blob([await deck.slide(1)], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (signal.aborted || useLibrary.getState().byId[deck.id]?.hasCover) return;
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = Math.max(1, Math.round(canvas.width / deck.aspect));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob || signal.aborted || useLibrary.getState().byId[deck.id]?.hasCover) return;
    const doc = await api.setCoverImage(deck.id, Array.from(new Uint8Array(await blob.arrayBuffer())));
    useLibrary.getState().upsertDocuments([doc]);
  } finally {
    URL.revokeObjectURL(url);
  }
}
