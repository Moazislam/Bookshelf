import type { Document, Stats } from "@/types";

export function dashboardGreeting(name: string, now: Date) {
  const hour = now.getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const displayName = name.trim();
  return displayName ? `${greeting}, ${displayName}` : greeting;
}

function localDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function emptyWeek() {
  return { pages: 0, completed: 0, highlights: 0, seconds: 0 };
}

export function summarizeWeeks(activity: Stats["activity"], now: Date) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const lastMonday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7);
  const today = localDay(now);
  const thisWeekStart = localDay(monday);
  const lastWeekStart = localDay(lastMonday);
  const thisWeek = emptyWeek();
  const lastWeek = emptyWeek();

  for (const day of activity) {
    if (day.date < lastWeekStart || day.date > today) continue;
    const week = day.date >= thisWeekStart ? thisWeek : lastWeek;
    week.pages += day.pages;
    week.completed += day.completed;
    week.highlights += day.highlights;
    week.seconds += day.seconds;
  }

  return {
    thisWeek,
    change: {
      pages: thisWeek.pages - lastWeek.pages,
      completed: thisWeek.completed - lastWeek.completed,
      highlights: thisWeek.highlights - lastWeek.highlights,
    },
  };
}

export function estimateReadingTimeLeft(
  book: Pick<Document, "format" | "pageCount" | "progress">,
  activity: { activeSeconds: number; pagesRead: number } | null,
) {
  const { format, pageCount, progress } = book;
  // Reflowable books count viewed screens, and comics can count two-page spreads.
  if (format !== "pdf" && format !== "pptx") return null;
  if (!pageCount || progress <= 0 || progress >= 0.995 || !activity?.pagesRead || !activity.activeSeconds) return null;
  const seconds = pageCount * (1 - progress) * (activity.activeSeconds / activity.pagesRead);
  return Math.max(60, Math.round(seconds / 60) * 60);
}
