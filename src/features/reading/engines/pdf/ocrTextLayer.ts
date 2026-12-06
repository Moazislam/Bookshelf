import type { OcrLine } from "@/types";

const FONT_FAMILY = "sans-serif";
const MEASUREMENT_FONT_SIZE = 100;

interface OcrViewport {
  width: number;
  height: number;
  userUnit: number;
}

export function isRtlText(text: string) {
  const firstLetter = text.match(/\p{L}/u)?.[0] ?? "";
  return /[\p{Script_Extensions=Arabic}\p{Script=Hebrew}]/u.test(firstLetter);
}

export function sortOcrLines(lines: readonly OcrLine[]) {
  const sorted = [...lines].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: OcrLine[][] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    const first = row?.[0];
    // Fragments on one row can have slightly different tops because of diacritics.
    if (row && first && line.y - first.y <= Math.min(line.h, first.h) / 2) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => {
    const rtl = row.filter((line) => isRtlText(line.text)).length * 2 >= row.length;
    return row.sort((a, b) => rtl ? b.x - a.x : a.x - b.x);
  });
}

export function ocrLineStyle(
  line: Pick<OcrLine, "x" | "y" | "w" | "h">,
  viewport: OcrViewport,
  measuredWidth: number,
) {
  const height = line.h * viewport.height;
  return {
    left: `${line.x * 100}%`,
    top: `${line.y * 100}%`,
    fontHeight: `${height / viewport.userUnit}px`,
    scaleX: measuredWidth > 0 ? line.w * viewport.width * MEASUREMENT_FONT_SIZE / (height * measuredWidth) : 1,
  };
}

export function buildOcrTextLayer(container: HTMLElement, lines: readonly OcrLine[], viewport: OcrViewport) {
  // OCR boxes already use the orientation of the image rendered for recognition.
  container.removeAttribute("data-main-rotation");
  container.style.removeProperty("width");
  container.style.removeProperty("height");

  const doc = container.ownerDocument;
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (context) context.font = `${MEASUREMENT_FONT_SIZE}px ${FONT_FAMILY}`;
  const content = doc.createDocumentFragment();
  for (const line of sortOcrLines(lines)) {
    const span = doc.createElement("span");
    span.setAttribute("role", "presentation");
    const direction = isRtlText(line.text) ? "rtl" : "ltr";
    span.dir = direction;
    span.textContent = line.text;
    span.style.fontFamily = FONT_FAMILY;
    if (context) context.direction = direction;
    const { left, top, fontHeight, scaleX } = ocrLineStyle(line, viewport, context?.measureText(line.text).width ?? 0);
    span.style.left = left;
    span.style.top = top;
    // These are the same CSS variables pdf.js uses, so zoom needs no remeasurement.
    span.style.setProperty("--font-height", fontHeight);
    span.style.setProperty("--scale-x", String(scaleX));
    // Keep line breaks in the DOM text used to derive highlight quote offsets.
    if (content.hasChildNodes()) content.append("\n");
    content.append(span);
  }
  container.replaceChildren(content);
}
