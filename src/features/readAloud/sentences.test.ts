import { afterEach, describe, expect, it, vi } from "vitest";
import { segmentSentences } from "./sentences";

const passages = [
  {
    language: "en",
    text: "Mr. Reed has 3.5 books. Would you like one? Yes!",
    sentences: ["Mr. Reed has 3.5 books.", "Would you like one?", "Yes!"],
  },
  {
    language: "de",
    text: "Dr. Keller liest z. B. dieses Buch. Und was liest du?",
    sentences: ["Dr. Keller liest z. B. dieses Buch.", "Und was liest du?"],
  },
  {
    language: "fr",
    text: "M. Dupont lit le livre. «Où est-il ?» Ensuite, il part.",
    sentences: ["M. Dupont lit le livre.", "«Où est-il ?»", "Ensuite, il part."],
  },
  { language: "ar", text: "هذا هو الكتاب. هل تقرأ الآن؟ نعم، أقرأ!", sentences: ["هذا هو الكتاب.", "هل تقرأ الآن؟", "نعم، أقرأ!"] },
];

afterEach(() => vi.unstubAllGlobals());

describe.each(["Intl.Segmenter", "fallback"])("%s", (mode) => {
  function installMode() {
    if (mode === "fallback") vi.stubGlobal("Intl", Object.assign(Object.create(Intl), { Segmenter: undefined }));
  }

  it.each(passages)("segments $language punctuation and common titles", ({ language, text, sentences }) => {
    installMode();
    const result = segmentSentences(text, language);
    expect(result.map((sentence) => sentence.text)).toEqual(sentences);
    for (const sentence of result) expect(text.slice(sentence.start, sentence.end)).toBe(sentence.text);
  });

  it("joins soft line wraps while retaining source offsets and paragraph boundaries", () => {
    installMode();
    const text = "  The reader began\r\n  the next page. \r\n \r\n  Another chapter";
    const result = segmentSentences(text, "en");
    expect(result.map((sentence) => sentence.text)).toEqual(["The reader began the next page.", "Another chapter"]);
    expect(result.map(({ start, end }) => text.slice(start, end))).toEqual(["The reader began\r\n  the next page.", "Another chapter"]);
    expect(segmentSentences("\n … \n\n -- ")).toEqual([]);
  });

  it("preserves UTF-16 offsets across Arabic sentence marks and supplementary characters", () => {
    installMode();
    const text = "📖 هذا؟نعم۔ حسنًا!";
    const result = segmentSentences(text, "ar");
    expect(result.map((sentence) => sentence.text)).toEqual(["📖 هذا؟", "نعم۔", "حسنًا!"]);
    expect(result.map(({ start, end }) => text.slice(start, end))).toEqual(["📖 هذا؟", "نعم۔", "حسنًا!"]);
  });
});
