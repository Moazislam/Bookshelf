import { expect, it } from "vitest";
import { layoutCalendar, shadeLevels, weekStart } from "./calendarLayout";

function daysFrom(start: string, count: number) {
  const date = new Date(start + "T12:00Z");
  return Array.from({ length: count }, () => {
    const day = { date: date.toISOString().slice(0, 10) };
    date.setUTCDate(date.getUTCDate() + 1);
    return day;
  });
}

it("starts weeks on the locale's first day", () => {
  expect(weekStart("en-US")).toBe(0);
  expect(weekStart("en-GB")).toBe(1);
  expect(weekStart("ar-EG")).toBe(6);
  expect(weekStart("not a locale")).toBe(1);
});

it("gives every day its own cell on the right weekday, through a leap day", () => {
  const days = daysFrom("2027-06-01", 366);
  expect(days.some((d) => d.date === "2028-02-29")).toBe(true);
  for (const firstDay of [0, 1, 6]) {
    const { cells, weeks } = layoutCalendar(days, firstDay);
    expect(new Set(cells.map((c) => c.week * 7 + c.weekday)).size).toBe(366);
    cells.forEach((cell, i) => expect((cell.weekday + firstDay) % 7).toBe(new Date(days[i].date + "T12:00").getDay()));
    expect(weeks).toBeLessThanOrEqual(54);
  }
});

it("labels months in order without crowding the first one or running off the end", () => {
  const { months, weeks } = layoutCalendar(daysFrom("2025-12-27", 365), 0);
  expect(months.map((m) => m.date.slice(0, 7))).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`));
  for (let i = 1; i < months.length; i++) expect(months[i].week - months[i - 1].week).toBeGreaterThanOrEqual(3);
  expect(months[months.length - 1].week).toBeLessThanOrEqual(weeks - 2);
  expect(layoutCalendar([], 0)).toEqual({ cells: [], weeks: 0, months: [] });
});

it("shades days by reading time without letting one long day fade the rest", () => {
  expect(shadeLevels([0, 0])).toEqual([0, 0]);
  expect(shadeLevels([0, 600, 600])).toEqual([0, 4, 4]);
  expect(shadeLevels([0, 100, 200, 300, 400])).toEqual([0, 1, 2, 3, 4]);
  const levels = shadeLevels([...Array<number>(40).fill(1200), 36000]);
  expect(levels[0]).toBe(4);
  expect(levels[40]).toBe(4);
});
