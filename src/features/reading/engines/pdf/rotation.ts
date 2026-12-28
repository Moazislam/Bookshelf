export interface PdfPoint {
  x: number;
  y: number;
}

interface PdfRect extends PdfPoint {
  w: number;
  h: number;
}

export function normalizePdfRotation(degrees: number) {
  return ((degrees % 360) + 360) % 360;
}

export function rotatePdfPoint({ x, y }: PdfPoint, degrees: number): PdfPoint {
  switch (normalizePdfRotation(degrees)) {
    case 90:
      return { x: 1 - y, y: x };
    case 180:
      return { x: 1 - x, y: 1 - y };
    case 270:
      return { x: y, y: 1 - x };
    default:
      return { x, y };
  }
}

// Saved anchors use the page's original displayed orientation. The view's
// rotation is applied only when converting to or from viewport coordinates.
export function rotatePdfRect<T extends PdfRect>(rect: T, degrees: number): T {
  if (normalizePdfRotation(degrees) === 0) return rect;
  const a = rotatePdfPoint(rect, degrees);
  const b = rotatePdfPoint({ x: rect.x + rect.w, y: rect.y + rect.h }, degrees);
  return {
    ...rect,
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}
