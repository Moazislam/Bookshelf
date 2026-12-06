import { describe, expect, it } from "vitest";
import { pushPdfHistory, stepPdfHistory, type PdfHistory } from "./pdfHistory";

describe("PDF navigation history", () => {
  const empty: PdfHistory<string> = { back: [], forward: [] };

  it("steps between full positions in both directions", () => {
    const history = pushPdfHistory(pushPdfHistory(empty, "1@0.3"), "7@0.2");
    const back = stepPdfHistory(history, -1, "5@0.1")!;
    expect(back.position).toBe("7@0.2");
    const first = stepPdfHistory(back.history, -1, back.position)!;
    expect(first.position).toBe("1@0.3");
    expect(stepPdfHistory(first.history, -1, first.position)).toBeNull();
    const forward = stepPdfHistory(first.history, 1, first.position)!;
    expect(forward.position).toBe("7@0.2");
    expect(stepPdfHistory(forward.history, 1, forward.position)?.position).toBe("5@0.1");
  });

  it("drops the forward branch after a new jump", () => {
    const history = pushPdfHistory({ back: ["1"], forward: ["5", "4"] }, "3");
    expect(history).toEqual({ back: ["1", "3"], forward: [] });
  });

  it("bounds retained history on long reading sessions", () => {
    let history: PdfHistory<number> = { back: [], forward: [] };
    for (let page = 1; page <= 125; page++) history = pushPdfHistory(history, page);
    expect(history.back).toHaveLength(100);
    expect(history.back[0]).toBe(26);
    expect(history.back.at(-1)).toBe(125);
  });
});
