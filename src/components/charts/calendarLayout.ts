/** First day of the week for a locale, 0 = Sunday. Monday where the runtime doesn't know. */
export function weekStart(locale: string = navigator.language): number {
  type WeekInfo = { firstDay: number };
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo };
    // Intl numbers Monday 1 to Sunday 7.
    return ((info.getWeekInfo?.() ?? info.weekInfo)?.firstDay ?? 1) % 7;
  } catch {
    return 1;
  }
}

/** Noon keeps the date the same in every time zone and across clock changes. */
export const calendarDate = (day: string) => new Date(day + "T12:00");

/**
 * Place consecutive days in week columns. Positions come from the index, so leap days and clock changes need no special case.
 */
export function layoutCalendar(days: { date: string }[], firstDay: number) {
  const offset = days.length ? (calendarDate(days[0].date).getDay() - firstDay + 7) % 7 : 0;
  const cells = days.map((_, i) => ({ week: Math.floor((i + offset) / 7), weekday: (i + offset) % 7 }));
  const weeks = days.length ? cells[cells.length - 1].week + 1 : 0;
  const months: { week: number; date: string }[] = [];
  days.forEach(({ date }, i) => {
    if (i && !date.endsWith("-01")) return;
    // A short first month would run into the next label.
    if (months.length === 1 && cells[i].week - months[0].week < 3) months.pop();
    // No room for a label that would run off the end.
    if (!i || cells[i].week <= weeks - 2) months.push({ week: cells[i].week, date });
  });
  return { cells, weeks, months };
}

/** Shade 0 (nothing) to 4. Measured against the 95th percentile, so one marathon day doesn't fade the rest. */
export function shadeLevels(seconds: number[]) {
  const read = seconds.filter((s) => s > 0).sort((a, b) => a - b);
  const top = read[Math.ceil(read.length * 0.95) - 1];
  return seconds.map((s) => (s > 0 ? Math.min(4, Math.ceil((s / top) * 4)) : 0));
}
