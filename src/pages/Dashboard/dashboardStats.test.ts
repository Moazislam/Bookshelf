import { describe, expect, it } from "vitest";
import { dashboardGreeting, estimateReadingTimeLeft, summarizeWeeks } from "./dashboardStats";

describe("dashboardGreeting", () => {
  it.each([
    [11, "Good morning"],
    [12, "Good afternoon"],
    [17, "Good afternoon"],
    [18, "Good evening"],
  ])("uses the local hour %i", (hour, greeting) => {
    expect(dashboardGreeting("  Ada  ", new Date(2026, 0, 2, hour))).toBe(`${greeting}, Ada`);
  });

  it("leaves out the comma for a blank name", () => {
    expect(dashboardGreeting("  ", new Date(2026, 0, 2, 21))).toBe("Good evening");
  });
});

describe("summarizeWeeks", () => {
  const day = (date: string, pages: number, completed: number, highlights: number) => ({
    date,
    pages,
    completed,
    highlights,
    seconds: pages * 10,
    sessions: 1,
  });

  it("compares the local week to date with the previous calendar week across a year boundary", () => {
    expect(
      summarizeWeeks(
        [
          day("2025-12-21", 100, 9, 90),
          day("2025-12-22", 8, 2, 2),
          day("2025-12-28", 1, 0, 1),
          day("2025-12-29", 1, 1, 1),
          day("2026-01-01", 4, 1, 3),
          day("2026-01-03", 100, 3, 9),
        ],
        new Date(2026, 0, 2),
      ),
    ).toEqual({
      thisWeek: { pages: 5, completed: 2, highlights: 4, seconds: 50 },
      change: { pages: -4, completed: 0, highlights: 1 },
    });
  });

  it("starts a fresh week on Monday", () => {
    expect(summarizeWeeks([day("2026-01-04", 2, 1, 3)], new Date(2026, 0, 5))).toEqual({
      thisWeek: { pages: 0, completed: 0, highlights: 0, seconds: 0 },
      change: { pages: -2, completed: -1, highlights: -3 },
    });
  });
});

describe("estimateReadingTimeLeft", () => {
  const book = { format: "pdf", pageCount: 100, progress: 0.4 } as const;
  const activity = { activeSeconds: 1200, pagesRead: 40 };

  it("uses the recorded pace over the remaining fixed pages", () => {
    expect(estimateReadingTimeLeft(book, activity)).toBe(1800);
  });

  it("omits estimates without progress, recorded pace, or compatible page counts", () => {
    expect(estimateReadingTimeLeft({ ...book, progress: 0 }, activity)).toBeNull();
    expect(estimateReadingTimeLeft({ ...book, progress: 1 }, activity)).toBeNull();
    expect(estimateReadingTimeLeft({ ...book, pageCount: null }, activity)).toBeNull();
    expect(estimateReadingTimeLeft({ ...book, format: "epub" }, activity)).toBeNull();
    expect(estimateReadingTimeLeft(book, null)).toBeNull();
    expect(estimateReadingTimeLeft(book, { ...activity, pagesRead: 0 })).toBeNull();
  });
});
