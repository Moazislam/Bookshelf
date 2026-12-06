export interface PdfHistory<T> {
  back: T[];
  forward: T[];
}

const LIMIT = 100;

export function pushPdfHistory<T>(history: PdfHistory<T>, position: T): PdfHistory<T> {
  return { back: [...history.back.slice(1 - LIMIT), position], forward: [] };
}

export function stepPdfHistory<T>(history: PdfHistory<T>, direction: -1 | 1, current: T) {
  const from = direction === -1 ? "back" : "forward";
  const to = direction === -1 ? "forward" : "back";
  const position = history[from].at(-1);
  if (position === undefined) return null;
  return {
    position,
    history: { ...history, [from]: history[from].slice(0, -1), [to]: [...history[to], current] },
  };
}
