import { coverPalette } from "@/utils";

const MAX_SPINE = 64;
/** A page count we don't know gets a middling book. */
const TYPICAL_PAGES = 300;

/** Thicker books get wider spines. Phones start at a comfortable touch width. */
export function spineWidth(pageCount: number | null | undefined, phone: boolean) {
  const pages = pageCount && pageCount > 0 ? pageCount : TYPICAL_PAGES;
  return Math.round(Math.min(MAX_SPINE, Math.max(phone ? 44 : 34, 28 + pages * 0.036)));
}

/** A book keeps its looks: everything that varies between books comes from its id. */
function hashOf(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash ^ (hash >>> 15)) >>> 0;
}

/** Uneven heights, from 0.82 to 1. */
export const spineHeight = (id: string) => 0.82 + (hashOf(id) % 10) * 0.02;

const BINDINGS = ["cloth", "banded", "label", "paperback"] as const;
export const spineBinding = (id: string) => BINDINGS[(hashOf(id) >>> 8) % BINDINGS.length];

/**
 * Degrees that a shelf's last book leans on the one before it, or 0 to stand. `spare` is the empty space after it.
 * Only some lean, and only against a book tall enough to hold them.
 */
export function leanAngle(id: string, height: number, neighbourHeight: number, spare: number) {
  const hash = hashOf(id) >>> 12;
  const angle = 4 + (hash % 4);
  const radians = (angle * Math.PI) / 180;
  const fits = height * Math.sin(radians) + 2 <= spare && height * Math.cos(radians) <= neighbourHeight;
  return hash % 5 && fits ? angle : 0;
}

/** Fill shelves in order. Returns the index of each shelf's first book. */
export function packShelves(widths: number[], available: number, gap: number) {
  const starts: number[] = [];
  let used = Infinity;
  widths.forEach((width, i) => {
    if (used + gap + width > available) {
      starts.push(i);
      used = width;
    } else used += gap + width;
  });
  return starts;
}

/** The shelf holding a book. */
export function shelfOf(starts: number[], index: number) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= index) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The book nearest the same place on the shelf above or below. */
export function verticalNeighbour(widths: number[], starts: number[], gap: number, index: number, step: 1 | -1) {
  const shelf = shelfOf(starts, index);
  const target = shelf + step;
  if (target < 0 || target >= starts.length) return;
  const centres = (row: number) => {
    let x = 0;
    return widths.slice(starts[row], starts[row + 1]).map((width) => {
      const centre = x + width / 2;
      x += width + gap;
      return centre;
    });
  };
  const from = centres(shelf)[index - starts[shelf]];
  const distances = centres(target).map((centre) => Math.abs(centre - from));
  return starts[target] + distances.indexOf(Math.min(...distances));
}

function luminance(hex: string) {
  return [1, 3, 5].reduce((sum, at, i) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export function contrastRatio(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The cover's colour, or the generated cover's. One of white and black always reaches 4.5:1. */
export function spineColors(title: string, coverColor: string | null | undefined): [string, string] {
  if (!coverColor) return coverPalette(title);
  return [coverColor, contrastRatio(coverColor, "#ffffff") >= 4.5 ? "#ffffff" : "#000000"];
}
