import { useLayoutEffect, useMemo, useRef } from "react";
import { cn, formatDuration } from "@/utils";
import { chartKeyTarget } from "./rovingKeys";
import { calendarDate, layoutCalendar, shadeLevels, weekStart } from "./calendarLayout";

const SHADES = ["border border-border-strong/60 bg-bg-subtle", "bg-accent/25", "bg-accent/50", "bg-accent/75", "bg-accent"];
const STEPS = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };

/** One square per day, one column per week. One tab stop: arrow keys move by day and week. Time always runs left to right. */
export function YearCalendar({
  days,
  selected,
  onSelect,
}: {
  days: { date: string; seconds: number }[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const firstDay = weekStart();
  const { cells, weeks, months } = useMemo(() => layoutCalendar(days, firstDay), [days, firstDay]);
  const levels = useMemo(() => shadeLevels(days.map((day) => day.seconds)), [days]);
  // A narrow window scrolls: start at today.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [weeks]);

  const rows = Array.from({ length: 7 }, (_, weekday) => cells.flatMap((cell, i) => (cell.weekday === weekday ? [i] : [])));
  // 2 January 2028 is a Sunday.
  const weekdayName = (weekday: number) =>
    new Date(2028, 0, 2 + ((weekday + firstDay) % 7)).toLocaleDateString(undefined, { weekday: "short" });
  return (
    <div dir="ltr">
      <div className="flex gap-2">
        <div
          aria-hidden="true"
          className="grid shrink-0 grid-rows-[1rem_repeat(7,minmax(0,1fr))] gap-[3px] py-1 text-[11px] leading-none text-muted"
        >
          {[1, 3, 5].map((weekday) => (
            <span key={weekday} className="self-center" style={{ gridRow: weekday + 2 }}>
              {weekdayName(weekday)}
            </span>
          ))}
        </div>
        {/* p-1: room for the focus outline inside the scroller. */}
        <div ref={scroller} className="min-w-0 flex-1 overflow-x-auto p-1">
          <div
            role="grid"
            aria-label="Reading time by day"
            className="grid grid-rows-[1rem_repeat(7,auto)] gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${weeks}, minmax(10px, 1fr))` }}
          >
            {months.map(({ week, date }) => (
              <span
                key={date}
                aria-hidden="true"
                className="w-0 whitespace-nowrap text-[11px] leading-none text-muted"
                style={{ gridRow: 1, gridColumn: week + 1 }}
              >
                {calendarDate(date).toLocaleDateString(undefined, { month: "short" })}
              </span>
            ))}
            {rows.map((row, weekday) => (
              <div key={weekday} role="row" className="contents">
                {row.map((i) => {
                  const name = calendarDate(days[i].date).toLocaleDateString(undefined, { dateStyle: "medium" });
                  const label = name + ", " + (days[i].seconds ? formatDuration(days[i].seconds) : "no reading");
                  return (
                    <button
                      key={days[i].date}
                      type="button"
                      role="gridcell"
                      data-day={i}
                      aria-label={label}
                      title={label}
                      aria-selected={i === selected}
                      tabIndex={i === selected ? 0 : -1}
                      onClick={() => onSelect(i)}
                      onKeyDown={(event) => {
                        const next = chartKeyTarget(event, i, days.length, STEPS);
                        if (next === undefined) return;
                        onSelect(next);
                        scroller.current!.querySelector<HTMLElement>(`[data-day="${next}"]`)!.focus();
                      }}
                      className={cn(
                        "aspect-square w-full rounded-[3px]",
                        SHADES[levels[i]],
                        i === selected ? "ring-2 ring-fg" : "hover:ring-1 hover:ring-muted",
                      )}
                      style={{ gridRow: weekday + 2, gridColumn: cells[i].week + 1 }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="mt-1 flex items-center justify-end gap-[3px] text-[11px] text-muted">
        <span className="me-1">Less</span>
        {SHADES.map((shade) => (
          <span key={shade} className={cn("size-[11px] rounded-[3px]", shade)} />
        ))}
        <span className="ms-1">More</span>
      </div>
    </div>
  );
}
