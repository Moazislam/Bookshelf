import { describe, expect, it, vi } from "vitest";
import { modelUrls, planRoute, requiredPacks, splitParagraphs } from "./translator";

describe("planRoute", () => {
  it("uses one model to or from English", () => {
    expect(planRoute("de", "en")).toEqual([{ from: "de", to: "en", pack: "en-de", pair: "deen" }]);
    expect(planRoute("en", "ar")).toEqual([{ from: "en", to: "ar", pack: "en-ar", pair: "enar" }]);
  });

  it("pivots other pairs through English", () => {
    expect(planRoute("de", "fr")).toEqual([
      { from: "de", to: "en", pack: "en-de", pair: "deen" },
      { from: "en", to: "fr", pack: "en-fr", pair: "enfr" },
    ]);
    expect(planRoute("ar", "de").map((s) => s.pair)).toEqual(["aren", "ende"]);
    expect(requiredPacks("fr", "ar")).toEqual(["en-fr", "en-ar"]);
  });

  it("needs nothing for the same language", () => {
    expect(planRoute("fr", "fr")).toEqual([]);
    expect(requiredPacks("fr", "fr")).toEqual([]);
  });

  it("names Firefox's model files", () => {
    // What Tauri does outside Windows and Android: <scheme>://localhost/<encoded path>.
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: { convertFileSrc: (path: string, scheme: string) => `${scheme}://localhost/${encodeURIComponent(path)}` },
    });
    const urls = modelUrls(planRoute("en", "de")[0]);
    expect(urls.model).toMatch(/model\/en-de\/model\.ende\.intgemm\.alphas\.bin$/);
    expect(urls.lex).toMatch(/model\/en-de\/lex\.50\.50\.ende\.s2t\.bin$/);
    expect(urls.vocab).toBe("bookfile://localhost/model/en-de/vocab.ende.spm");
    vi.unstubAllGlobals();
  });
});

describe("splitParagraphs", () => {
  it("splits on blank lines and joins wrapped lines", () => {
    const text = "Der Hund lief über\ndie Straße und\nbellte laut.\n\n  Dann kam die Katze. \r\n\r\nEnde";
    expect(splitParagraphs(text)).toEqual({
      paragraphs: ["Der Hund lief über die Straße und bellte laut.", "Dann kam die Katze.", "Ende"],
      truncated: false,
    });
  });

  it("treats a line break after a sentence end as a paragraph break", () => {
    expect(splitParagraphs("First line ends here.\nSecond paragraph\ncontinues.").paragraphs).toEqual([
      "First line ends here.",
      "Second paragraph continues.",
    ]);
  });

  it("collapses runs of spaces and drops empty text", () => {
    expect(splitParagraphs("  a \t  b  ").paragraphs).toEqual(["a b"]);
    expect(splitParagraphs(" \n \n ")).toEqual({ paragraphs: [], truncated: false });
  });

  it("cuts long text at a sentence or word within the limit", () => {
    const sentence = "This is one sentence. ";
    const { paragraphs, truncated } = splitParagraphs(sentence.repeat(10), 50);
    expect(truncated).toBe(true);
    expect(paragraphs).toEqual(["This is one sentence. This is one sentence."]);
    const words = splitParagraphs("alpha beta gamma delta", 12);
    expect(words).toEqual({ paragraphs: ["alpha beta"], truncated: true });
    const second = splitParagraphs("short.\n\nanother paragraph that is long", 20);
    expect(second).toEqual({ paragraphs: ["short.", "another"], truncated: true });
  });
});
