import { describe, expect, it } from "vitest";
import type { DocumentTextChunk, PassageHit } from "@/types";
import {
  computeReadability,
  countSyllables,
  extractKeywords,
  highlightTextParts,
  isLikelyNonEnglish,
  scoreQuestionPassages,
  stemEnglish,
  summarizeExtractive,
} from "./text";

describe("assistant text utilities", () => {
  it("stems common English suffixes without mangling short words", () => {
    expect(stemEnglish("whales")).toBe("whale");
    expect(stemEnglish("running")).toBe("run");
    expect(stemEnglish("stories")).toBe("story");
    expect(stemEnglish("king")).toBe("king");
    expect(stemEnglish("red")).toBe("red");
    expect(stemEnglish("glass")).toBe("glass");
  });

  it("counts English syllables and computes readability deterministically", () => {
    expect(countSyllables("cat")).toBe(1);
    expect(countSyllables("reading")).toBe(2);
    expect(countSyllables("deterministic")).toBeGreaterThanOrEqual(4);

    const easy = computeReadability("The sun rose over the calm sea. Birds flew low above the warm water. The boy smiled.");
    const hard = computeReadability(
      "Thermodynamic irreversibility demonstrates that macroscopic statistical ensembles inevitably evolve toward equilibrium configurations characterized by maximal entropy.",
    );
    expect(easy.gradeLevel).toBeLessThan(hard.gradeLevel);
    expect(easy.fleschEase).toBeGreaterThan(hard.fleschEase);
  });

  it("extracts deterministic extractive summaries in reading order without noisy lines or duplicates", () => {
    const chunks: DocumentTextChunk[] = [
      {
        locator: "1",
        label: "Page 1",
        text: [
          "CHAPTER ONE ................. 1",
          "Santiago had gone eighty-four days without taking a single fish from the Gulf Stream.",
          "Santiago had gone eighty-four days without taking a fish in the Gulf Stream.",
          "The young boy Manolin carried his coiled lines and harpoon down to the harbor every evening.",
        ].join(" "),
      },
      {
        locator: "2",
        label: "Page 2",
        text: "Before dawn the old fisherman rowed far beyond the coastal shoals hoping to hook a giant marlin in deep water. He watched the flying fish skim across the dark current as the lantern lights faded behind him.",
      },
    ];

    const first = summarizeExtractive(chunks, { maxSentences: 3, titleHint: "The Old Man and the Marlin" });
    const second = summarizeExtractive(chunks, { maxSentences: 3, titleHint: "The Old Man and the Marlin" });
    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThanOrEqual(2);
    expect(first.length).toBeLessThanOrEqual(3);
    // Rejects TOC dot-leader noise
    expect(first.some((p) => p.text.includes("CHAPTER ONE"))).toBe(false);
    // Preserves chronological reading order
    for (let i = 1; i < first.length; i++) {
      expect(first[i].chunkIndex).toBeGreaterThanOrEqual(first[i - 1].chunkIndex);
    }
    // Deduplicates near-identical sentences via MMR
    expect(first.filter((p) => p.text.includes("eighty-four")).length).toBeLessThanOrEqual(1);
  });

  it("ranks question passages using phrase, coverage, and question cues", () => {
    const hits: PassageHit[] = [
      {
        documentId: "d1",
        documentTitle: "Sea",
        format: "pdf",
        locator: "4",
        label: "Page 4",
        text: "The harbor lantern flickered softly against the wooden pier.",
        score: -1.1,
      },
      {
        documentId: "d1",
        documentTitle: "Sea",
        format: "pdf",
        locator: "12",
        label: "Page 12",
        text: "In 1951 the fisherman sailed to Havana after waiting eighty-four days for a marlin.",
        score: -1.8,
      },
    ];
    const ranked = scoreQuestionPassages("When did the fisherman sail to Havana?", "when", hits, 3);
    expect(ranked[0].locator).toBe("12");
    expect(ranked[0].matchedTerms).toEqual(expect.arrayContaining(["fisherman", "havana"]));
  });

  it("extracts keywords, detects non-English text, and safely splits highlight parts", () => {
    const kw = extractKeywords("Captain Ahab hunted the white whale. The whale broke the ship while Ahab watched.", 4);
    expect(kw.map((k) => k.toLowerCase())).toEqual(expect.arrayContaining(["whale", "ahab"]));
    expect(isLikelyNonEnglish("مرحبا بكم في مكتبة الكتب", null)).toBe(true);
    expect(isLikelyNonEnglish("English prose here.", "de")).toBe(true);
    expect(isLikelyNonEnglish("English prose here.", "en-US")).toBe(false);

    const parts = highlightTextParts("The white whale breached.", ["whale"]);
    expect(parts).toEqual([
      { text: "The white ", hit: false },
      { text: "whale", hit: true },
      { text: " breached.", hit: false },
    ]);
  });
});
