import { describe, expect, it } from "vitest";
import type { OcrLine } from "@/types";
import { isRtlText, ocrLineStyle, sortOcrLines } from "./ocrTextLayer";

function line(text: string, x: number, y: number): OcrLine {
  return { text, x, y, w: 0.25, h: 0.04, conf: 1 };
}

describe("sortOcrLines", () => {
  it("reads top to bottom and groups fragments with slightly different tops", () => {
    const lines = [
      line("bottom", 0.1, 0.2),
      line("right", 0.6, 0.1),
      line("left", 0.1, 0.105),
    ];
    expect(sortOcrLines(lines).map(({ text }) => text)).toEqual(["left", "right", "bottom"]);
    expect(lines[0].text).toBe("bottom");
  });

  it("reads fragments in RTL rows from right to left", () => {
    const lines = [line("العربية", 0.2, 0.1), line("فارسی", 0.6, 0.105), line("اردو", 0.1, 0.2)];
    expect(sortOcrLines(lines).map(({ text }) => text)).toEqual(["فارسی", "العربية", "اردو"]);
  });
});

describe("isRtlText", () => {
  it.each(["العربية", "اردو", "فارسی", "(۱۲۳) فارسی"])("recognises RTL text in %s", (text) => {
    expect(isRtlText(text)).toBe(true);
  });

  it.each(["A فارسی", "123", "中文"])("leaves %s in LTR order", (text) => {
    expect(isRtlText(text)).toBe(false);
  });
});

describe("ocrLineStyle", () => {
  it("positions the line from its page box and scales its measured text to fit", () => {
    const box = { x: 0.125, y: 0.25, w: 0.5, h: 0.05 };
    expect(ocrLineStyle(box, { width: 600, height: 800, userUnit: 2 }, 250)).toEqual({
      left: "12.5%",
      top: "25%",
      fontHeight: "20px",
      scaleX: 3,
    });
  });

  it("uses unit scale when the browser cannot measure a width", () => {
    expect(ocrLineStyle(line("test", 0, 0), { width: 500, height: 800, userUnit: 1 }, 0).scaleX).toBe(1);
  });
});
