import { useState } from "react";
import { ActivityBars } from "@/components/charts/ActivityBars";
import { calendarDate } from "@/components/charts/calendarLayout";
import { formatDuration } from "@/utils";

const dayLabel = (day: string) => calendarDate(day).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** The last two weeks as bars, with the selected day (at first, the one with most time) spelled out above them. */
export function ActivityChart({ days }: { days: { date: string; seconds: number }[] }) {
  const [selection, select] = useState<number>();
  const busiest = days.reduce((best, day, i) => (day.seconds > days[best].seconds ? i : best), 0);
  const selected = selection !== undefined && selection < days.length ? selection : busiest;
  const current = days[selected];
  return (
    <div className="flex h-full flex-col">
      <p aria-live="polite" className="mb-2 flex flex-wrap justify-between gap-x-2 text-[12px] text-muted">
        <span>
          {selection === undefined && "Most time · "}
          <bdi>{dayLabel(current.date)}</bdi>
        </span>
        <strong className="font-medium text-fg">
          <bdi>{formatDuration(current.seconds)}</bdi>
        </strong>
      </p>
      <ActivityBars
        className="min-h-0 flex-1"
        bars={days.map((day) => ({ label: dayLabel(day.date), seconds: day.seconds }))}
        selected={selected}
        onSelect={select}
      />
      <div dir="ltr" aria-hidden="true" className="mt-1 flex justify-between text-[11px] text-subtle">
        <span>{dayLabel(days[0].date)}</span>
        <span>{dayLabel(days[days.length - 1].date)}</span>
      </div>
    </div>
  );
}
