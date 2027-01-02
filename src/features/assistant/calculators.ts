import { segmentSentences } from "@/features/readAloud/sentences";
import { estimateReadingTimeLeft } from "@/pages/Dashboard/dashboardStats";
import type { DocFormat } from "@/types";
import { formatDate, formatDuration } from "@/utils";
import { computeReadability, extractKeywords, tokenize } from "./text";
import type { AssistantMetric, ReadingTimeCalcContext } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export function formatCitationLabel(format: DocFormat, locator: string, label: string | null): string {
  const trimmed = label?.trim();
  if (trimmed) return trimmed;
  if (format === "pdf" || format === "cbz") return `p. ${locator}`;
  if (format === "pptx") return `Slide ${locator}`;
  if (format === "docx") {
    const n = /^p(\d+)/.exec(locator)?.[1];
    return n ? `Paragraph ${Number(n) + 1}` : "Section";
  }
  if (format === "txt" || format === "md") return "Passage";
  return (
    locator
      .split("/")
      .pop()
      ?.replace(/\.x?html?$/i, "") || "Section"
  );
}

export interface PassageMetricsResult {
  words: number;
  uniqueWords: number;
  lexicalDiversity: number;
  sentences: number;
  avgSentenceWords: number;
  readSeconds: number;
  readLabel: string;
  readability: ReturnType<typeof computeReadability>;
  keywords: string[];
}

export function analyzePassageMetrics(text: string, wpm: number): PassageMetricsResult {
  const tokens = tokenize(text);
  const words = tokens.length;
  const uniqueWords = new Set(tokens).size;
  const sentences = Math.max(1, segmentSentences(text, "en").length);
  const avgSentenceWords = Number((words / sentences).toFixed(1));
  const lexicalDiversity = words > 0 ? Math.round((uniqueWords / words) * 100) : 0;
  const safeWpm = Math.max(100, Math.min(600, wpm));
  const readSeconds = words > 0 ? Math.max(15, Math.round((words / safeWpm) * 60)) : 0;
  const readLabel = readSeconds < 60 ? `${readSeconds}s` : formatDuration(readSeconds);
  const readability = computeReadability(text);
  const keywords = extractKeywords(text, 8);
  return { words, uniqueWords, lexicalDiversity, sentences, avgSentenceWords, readSeconds, readLabel, readability, keywords };
}

export interface ReadingSpeed {
  value: number;
  unit: "WPM" | "pages/hr";
}

export interface ReadingTimeCalculation {
  lead: string;
  metrics: AssistantMetric[];
  basis: string;
  speed?: ReadingSpeed;
  remainingSeconds: number | null;
  remainingWords: number | null;
  remainingPages: number | null;
}

export function formatReadingTimeExport(title: string, calc: ReadingTimeCalculation) {
  const lines = calc.metrics.map(({ label, value, detail }) => ({
    label,
    value: value + (detail ? ` (${detail})` : ""),
  }));
  return {
    copyText: `${title}: ${calc.lead}\n${lines.map(({ label, value }) => `- ${label}: ${value}`).join("\n")}`,
    noteBody: `${calc.lead}\n\n${lines.map(({ label, value }) => `- **${label}:** ${value}`).join("\n")}`,
  };
}

export function calculateReadingTime(ctx: ReadingTimeCalcContext): ReadingTimeCalculation {
  const progress = Math.max(0, Math.min(1, ctx.progress));
  const remainingFrac = Math.max(0, 1 - progress);
  const safeWpm = Math.max(100, Math.min(600, ctx.wpm));
  const metrics: AssistantMetric[] = [];

  // Chapter-scoped reading time calculator
  if (ctx.target === "chapter" && ctx.sliceWords && ctx.sliceWords > 0) {
    const chapterSec = Math.max(30, Math.round((ctx.sliceWords / safeWpm) * 60));
    const chapterName = ctx.chapterTitle ? `“${ctx.chapterTitle}”` : "this chapter";
    metrics.push(
      { label: "Chapter read time", value: formatDuration(chapterSec), detail: `at ${safeWpm} WPM` },
      { label: "Chapter words", value: ctx.sliceWords.toLocaleString() },
    );
    if (ctx.totalWords > 0) {
      const share = Math.max(1, Math.round((ctx.sliceWords / ctx.totalWords) * 100));
      metrics.push({ label: "Share of book", value: `${share}%`, detail: `${ctx.totalWords.toLocaleString()} total` });
    }
    return {
      lead: `${chapterName} is about ${ctx.sliceWords.toLocaleString()} words — roughly ${formatDuration(chapterSec)} at ${safeWpm} WPM.`,
      metrics,
      basis: `${safeWpm} WPM`,
      speed: { value: safeWpm, unit: "WPM" },
      remainingSeconds: chapterSec,
      remainingWords: ctx.sliceWords,
      remainingPages: null,
    };
  }

  const remainingWords = ctx.totalWords > 0 ? Math.round(ctx.totalWords * remainingFrac) : null;
  const remainingPages =
    ctx.pageCount && ctx.pageCount > 0 && (ctx.format === "pdf" || ctx.format === "pptx" || ctx.format === "cbz")
      ? Math.max(0, Math.round(ctx.pageCount * remainingFrac))
      : null;

  // Determine speed basis and remaining seconds
  let remainingSeconds: number | null = null;
  let basis = `${safeWpm} WPM`;
  let speed: ReadingSpeed | undefined;

  if (ctx.customPph && ctx.customPph > 0 && remainingPages !== null) {
    remainingSeconds = remainingPages > 0 ? Math.max(60, Math.round((remainingPages / ctx.customPph) * 3600)) : 0;
    basis = `${ctx.customPph} pages/hr`;
    speed = { value: ctx.customPph, unit: "pages/hr" };
  } else {
    const measured =
      ctx.resumeDetails && ctx.resumeDetails.activeSeconds >= 120 && ctx.resumeDetails.pagesRead >= 2
        ? estimateReadingTimeLeft({ format: ctx.format, pageCount: ctx.pageCount, progress }, ctx.resumeDetails)
        : null;
    if (measured !== null && ctx.wpm === 0) {
      remainingSeconds = measured;
      const pph = Math.round((ctx.resumeDetails!.pagesRead / ctx.resumeDetails!.activeSeconds) * 3600);
      basis = `measured pace (${pph} pages/hr)`;
    } else if (remainingWords !== null && remainingWords > 0) {
      remainingSeconds = Math.max(60, Math.round((remainingWords / safeWpm) * 60));
      basis = `${safeWpm} WPM`;
      speed = { value: safeWpm, unit: "WPM" };
      if (measured !== null) {
        const pph = Math.round((ctx.resumeDetails!.pagesRead / ctx.resumeDetails!.activeSeconds) * 3600);
        basis = `${safeWpm} WPM (measured: ${formatDuration(measured)} at ${pph} p/h)`;
      }
    } else if (measured !== null) {
      remainingSeconds = measured;
      const pph = Math.round((ctx.resumeDetails!.pagesRead / ctx.resumeDetails!.activeSeconds) * 3600);
      basis = `measured pace (${pph} pages/hr)`;
    } else if (remainingPages !== null && remainingPages > 0) {
      // Fallback for unindexed/image-only fixed-page books (~30 pages/hr)
      remainingSeconds = Math.max(60, Math.round((remainingPages / 30) * 3600));
      basis = "30 pages/hr estimate (no indexed text)";
    }
  }

  if (progress >= 0.995) {
    metrics.push({ label: "Progress", value: "100%", detail: "Finished" });
    if (ctx.totalWords > 0) metrics.push({ label: "Total words", value: ctx.totalWords.toLocaleString() });
    return {
      lead: `“${ctx.bookTitle}” is already marked complete (${Math.round(progress * 100)}%).`,
      metrics,
      basis,
      remainingSeconds: 0,
      remainingWords: 0,
      remainingPages: 0,
    };
  }

  if (remainingSeconds !== null) {
    metrics.push({
      label: "Time left",
      value: formatDuration(remainingSeconds),
      detail: `at ${speed ? `${speed.value} ${speed.unit}` : basis}`,
    });
  }
  metrics.push({ label: "Progress", value: `${Math.round(progress * 100)}%`, detail: `${Math.round(remainingFrac * 100)}% remaining` });
  if (remainingWords !== null) {
    metrics.push({
      label: "Words left",
      value: remainingWords.toLocaleString(),
      detail: `of ${ctx.totalWords.toLocaleString()}`,
    });
  }
  if (remainingPages !== null) {
    metrics.push({
      label: ctx.format === "pptx" ? "Slides left" : "Pages left",
      value: remainingPages.toLocaleString(),
      detail: `of ${ctx.pageCount}`,
    });
  }

  // Deadline or daily-budget calculation
  const targetDays =
    ctx.targetDays && ctx.targetDays > 0
      ? ctx.targetDays
      : ctx.targetDateMs && ctx.targetDateMs > ctx.nowMs
        ? Math.max(1, Math.ceil((ctx.targetDateMs - ctx.nowMs) / DAY_MS))
        : undefined;

  let goalSentence = "";
  if (targetDays && remainingSeconds !== null && remainingSeconds > 0) {
    const minsPerDay = Math.max(1, Math.ceil(remainingSeconds / 60 / targetDays));
    const finishDate = formatDate(ctx.nowMs + targetDays * DAY_MS);
    metrics.push({
      label: `Daily target (${targetDays}d)`,
      value: `${minsPerDay} min/day`,
      detail: remainingPages ? `~${Math.max(1, Math.ceil(remainingPages / targetDays))} pages/day · by ${finishDate}` : `by ${finishDate}`,
    });
    goalSentence = ` To finish in ${targetDays} ${targetDays === 1 ? "day" : "days"} (${finishDate}), read about ${minsPerDay} minutes per day${
      remainingPages ? ` (~${Math.max(1, Math.ceil(remainingPages / targetDays))} pages/day)` : ""
    }.`;
  } else if (ctx.minutesPerDay && ctx.minutesPerDay > 0 && remainingSeconds !== null && remainingSeconds > 0) {
    const daysNeeded = Math.max(1, Math.ceil(remainingSeconds / 60 / ctx.minutesPerDay));
    const finishDate = formatDate(ctx.nowMs + daysNeeded * DAY_MS);
    metrics.push({
      label: `At ${ctx.minutesPerDay}m/day`,
      value: `${daysNeeded} ${daysNeeded === 1 ? "day" : "days"}`,
      detail: `Finish around ${finishDate}`,
    });
    goalSentence = ` At ${ctx.minutesPerDay} minutes a day, you will finish in about ${daysNeeded} ${daysNeeded === 1 ? "day" : "days"} (${finishDate}).`;
  } else if (ctx.pagesPerDay && ctx.pagesPerDay > 0 && remainingPages !== null && remainingPages > 0) {
    const daysNeeded = Math.max(1, Math.ceil(remainingPages / ctx.pagesPerDay));
    const finishDate = formatDate(ctx.nowMs + daysNeeded * DAY_MS);
    metrics.push({
      label: `At ${ctx.pagesPerDay}p/day`,
      value: `${daysNeeded} ${daysNeeded === 1 ? "day" : "days"}`,
      detail: `Finish around ${finishDate}`,
    });
    goalSentence = ` At ${ctx.pagesPerDay} pages a day, you will finish in about ${daysNeeded} ${daysNeeded === 1 ? "day" : "days"} (${finishDate}).`;
  }

  const lead =
    remainingSeconds !== null
      ? `About ${formatDuration(remainingSeconds)} left in “${ctx.bookTitle}” (${basis}).${goalSentence}`
      : `BookShelf does not have indexed text or page count for “${ctx.bookTitle}” yet, so reading time cannot be estimated.`;

  return { lead, metrics, basis, speed, remainingSeconds, remainingWords, remainingPages };
}
