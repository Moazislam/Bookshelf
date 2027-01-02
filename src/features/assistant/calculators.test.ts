import { describe, expect, it } from "vitest";
import { analyzePassageMetrics, calculateReadingTime, formatCitationLabel } from "./calculators";

describe("assistant calculators", () => {
  const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);

  it("computes passage word count, sentences, read time, and readability", () => {
    const res = analyzePassageMetrics(
      "The sea was calm at sunrise. A small skiff drifted across the blue bay while seabirds circled overhead.",
      200,
    );
    expect(res.words).toBe(18);
    expect(res.sentences).toBe(2);
    expect(res.readSeconds).toBe(15); // minimum floor
    expect(res.readability.gradeLevel).toBeGreaterThanOrEqual(1);
    expect(res.keywords.length).toBeGreaterThan(0);
  });

  it("calculates book reading time and daily deadline targets deterministically", () => {
    const calc = calculateReadingTime({
      target: "book",
      bookTitle: "Dune",
      format: "pdf",
      progress: 0.25,
      pageCount: 400,
      totalWords: 120_000,
      resumeDetails: null,
      wpm: 250,
      targetDays: 10,
      nowMs,
    });
    // Remaining words: 90,000 -> 360 min = 6h -> 36 min/day, 30 pages/day
    expect(calc.remainingWords).toBe(90_000);
    expect(calc.remainingPages).toBe(300);
    expect(calc.remainingSeconds).toBe(360 * 60);
    expect(calc.metrics.find((m) => m.label === "Time left")?.value).toBe("6h");
    expect(calc.metrics.find((m) => m.label.startsWith("Daily target"))?.value).toBe("36 min/day");
    expect(calc.lead).toContain("36 minutes per day");
  });

  it("computes projected days from a daily minutes budget and chapter read time", () => {
    const budget = calculateReadingTime({
      target: "book",
      bookTitle: "Essays",
      format: "epub",
      progress: 0,
      pageCount: 12,
      totalWords: 23_000,
      resumeDetails: null,
      wpm: 230,
      minutesPerDay: 25,
      nowMs,
    });
    // 100 minutes total / 25 min per day = 4 days
    expect(budget.metrics.find((m) => m.label === "At 25m/day")?.value).toBe("4 days");

    const chapter = calculateReadingTime({
      target: "chapter",
      bookTitle: "Essays",
      format: "epub",
      progress: 0.5,
      pageCount: 12,
      totalWords: 23_000,
      sliceWords: 2_300,
      chapterTitle: "Chapter 4",
      resumeDetails: null,
      wpm: 230,
      nowMs,
    });
    expect(chapter.remainingSeconds).toBe(600);
    expect(chapter.lead).toContain("10m");
  });

  it("handles completed books, custom pages/hour, and citation labels", () => {
    const done = calculateReadingTime({
      target: "book",
      bookTitle: "Done",
      format: "pdf",
      progress: 1,
      pageCount: 100,
      totalWords: 20_000,
      resumeDetails: null,
      wpm: 230,
      nowMs,
    });
    expect(done.remainingSeconds).toBe(0);
    expect(done.lead).toContain("already marked complete");

    const pph = calculateReadingTime({
      target: "book",
      bookTitle: "Manual",
      format: "pdf",
      progress: 0,
      pageCount: 60,
      totalWords: 15_000,
      resumeDetails: null,
      wpm: 230,
      customPph: 30,
      nowMs,
    });
    expect(pph.remainingSeconds).toBe(7200);
    expect(pph.basis).toBe("30 pages/hr");
    expect(pph.metrics.find((metric) => metric.label === "Time left")).toEqual({
      label: "Time left",
      value: "2h",
      detail: "at 30 pages/hr",
    });

    expect(formatCitationLabel("pdf", "14", null)).toBe("p. 14");
    expect(formatCitationLabel("pptx", "5", null)).toBe("Slide 5");
    expect(formatCitationLabel("docx", "p9", null)).toBe("Paragraph 10");
    expect(formatCitationLabel("epub", "Text/ch1.xhtml", "Chapter 1")).toBe("Chapter 1");
  });
});
