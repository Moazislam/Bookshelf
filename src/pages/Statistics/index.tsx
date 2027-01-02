import { useState } from "react";
import { Link } from "react-router-dom";
import { ChartColumn } from "lucide-react";
import { api } from "@/services/api";
import { useAsync, useBreadcrumbs } from "@/hooks";
import { useSync } from "@/stores/sync";
import { Badge, Button, Disclosure, EmptyState, SegmentedControl, Skeleton } from "@/components/ui";
import { formatDuration, FORMAT_LABEL, STATUS_LABEL } from "@/utils";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { ActivityBars } from "@/components/charts/ActivityBars";
import { YearCalendar } from "@/components/charts/YearCalendar";
import { calendarDate } from "@/components/charts/calendarLayout";
import type { DocFormat, ReadingStatus, Stats } from "@/types";

const ranges = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "Year" },
] as const;

function dateLabel(day: string) {
  return calendarDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Activity({ days }: { days: Stats["activity"] }) {
  const [selection, select] = useState<number>();
  // A year is one square per day, except on phones, where 53 weeks would be too small to tap.
  const phone = usePhoneLayout();
  const daily = days.length > 90 && !phone;
  // Limit the bars to six or seven large touch targets, including the final partial interval.
  const step = daily || days.length === 7 ? 1 : Math.ceil(days.length / 6);
  const groups = [];
  for (let i = 0; i < days.length; i += step) {
    const block = days.slice(i, i + step);
    const first = dateLabel(block[0].date);
    const last = dateLabel(block[block.length - 1].date);
    groups.push({
      label: first === last ? first : first + " – " + last,
      seconds: block.reduce((n, d) => n + d.seconds, 0),
      pages: block.reduce((n, d) => n + d.pages, 0),
    });
  }
  const peak = Math.max(...groups.map((g) => g.seconds));
  if (!peak)
    return <p className="py-6 text-[13px] text-muted">No reading time recorded in this period. Open a book to start tracking your time.</p>;
  const index = selection ?? groups.findIndex((g) => g.seconds === peak);
  const current = groups[index];
  return (
    <div className="mt-4">
      <p className="mb-2 text-[12px] text-muted">
        {daily ? "Select a day for its date, time and pages." : "Select a bar for its dates, time and pages."}
      </p>
      {daily ? (
        <YearCalendar days={days} selected={index} onSelect={select} />
      ) : (
        <>
          <ActivityBars className="h-28" bars={groups} selected={index} onSelect={select} />
          <div dir="ltr" className="mt-1 flex justify-between text-[12px] text-muted">
            <span>{dateLabel(days[0].date)}</span>
            <span>{dateLabel(days[days.length - 1].date)}</span>
          </div>
        </>
      )}
      <div aria-live="polite" className="mt-3 flex flex-wrap justify-between gap-1 rounded-xl bg-accent-soft p-3 text-[13px]">
        <span>
          {selection === undefined && "Most time · "}
          <bdi>{current.label}</bdi>
        </span>
        <strong>
          <bdi>
            {formatDuration(current.seconds)} · {current.pages} {current.pages === 1 ? "page" : "pages"}
          </bdi>
        </strong>
      </div>
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: [string, string | number][] }) {
  return (
    <Disclosure title={title} className="rounded-xl border border-border bg-surface px-4 shadow-sm" headerClassName="min-h-12 font-medium">
      <dl className="divide-y divide-border border-t border-border pb-1 text-[13px]">
        {rows.map(([key, value], i) => (
          <div key={i} className="flex flex-wrap justify-between gap-2 py-2">
            <dt className="min-w-0 text-muted [overflow-wrap:anywhere]">
              <bdi>{key}</bdi>
            </dt>
            <dd className="font-medium tabular-nums">
              <bdi>{value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
    </Disclosure>
  );
}

export function StatisticsPage() {
  useBreadcrumbs([{ label: "Statistics" }]);
  const [range, setRange] = useState<(typeof ranges)[number]["value"]>("7");
  const syncRevision = useSync((s) => s.revision);
  const phone = usePhoneLayout();
  // Keep the range with its numbers, so the old ones aren't shown under the new heading while it loads.
  const {
    data: loaded,
    error,
    reload,
  } = useAsync(async () => ({ stats: await api.getStats(Number(range)), shown: range }), [range, syncRevision]);
  if (error)
    return (
      <EmptyState
        icon={ChartColumn}
        title="Couldn’t load reading statistics"
        description={error}
        action={<Button onClick={reload}>Try again</Button>}
      />
    );
  if (!loaded)
    return (
      <div className="p-5">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="mt-5 h-72 rounded-xl" />
      </div>
    );
  const { stats: data, shown } = loaded;
  const t = data.totals;
  if (!t.documents && !t.sessions)
    return (
      <EmptyState
        icon={ChartColumn}
        title="Your reading starts here"
        description="Add a book and start reading to see your time, pages and streak."
        action={
          <Link className="text-accent underline" to="/library">
            Go to My Library
          </Link>
        }
        className="h-full"
      />
    );
  const days = data.activity.slice(-Number(shown));
  const sum = (field: "seconds" | "pages" | "completed" | "highlights" | "sessions") => days.reduce((total, day) => total + day[field], 0);
  const active = days.filter((d) => d.seconds > 0).length;
  const collections = data.byCollection.filter((b) => b.seconds > 0);
  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-8">
      <h1 className="font-serif text-[28px] font-medium leading-tight">Reading statistics</h1>
      <SegmentedControl
        className="my-4 flex w-full flex-wrap [&_button]:flex-1 [&_button]:px-2"
        value={range}
        onChange={setRange}
        options={[...ranges]}
      />
      <section className="rounded-xl border border-border bg-surface p-4 shadow-sm md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-[19px] font-medium">Reading time</h2>
          <span className="text-[13px] text-muted">Last {shown} days</span>
        </div>
        <p className="mt-2 font-serif text-4xl font-medium tabular-nums">
          <bdi>{formatDuration(sum("seconds"))}</bdi>
        </p>
        <p className="mt-1 text-[13px] text-muted">
          {active} active {active === 1 ? "day" : "days"} · {sum("sessions")} {sum("sessions") === 1 ? "session" : "sessions"}
        </p>
        <Activity key={shown + (phone ? "-phone" : "")} days={days} />
        <dl className="mt-4 grid grid-cols-3 gap-2 [overflow-wrap:anywhere]">
          {(
            [
              ["Pages read", "pages"],
              ["Finished", "completed"],
              ["Highlights", "highlights"],
            ] as const
          ).map(([label, field]) => (
            <div key={field}>
              <dt className="text-[13px] text-muted">{label}</dt>
              <dd className="text-xl font-semibold">{sum(field).toLocaleString()}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[12px] text-muted">Pages include screens viewed for at least 4 seconds.</p>
      </section>
      <div className="my-5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-[19px] font-medium">All time</h2>
        <Badge tone="accent" className="px-2.5 py-1 text-[13px]">
          Current streak · {data.streakDays} {data.streakDays === 1 ? "day" : "days"}
        </Badge>
      </div>
      <div className="grid items-start gap-3 md:grid-cols-2">
        <Breakdown
          title="Reading totals"
          rows={[
            ["Reading time", formatDuration(t.readingSeconds)],
            ["Pages read", t.pagesRead],
            ["Sessions", t.sessions],
            ["Highlights", t.highlights],
            ["Notes", t.notes],
            ["Bookmarks", t.bookmarks],
          ]}
        />
        <Breakdown
          title={"Library · " + t.documents}
          rows={data.byStatus.map((b) => [STATUS_LABEL[b.key as ReadingStatus] ?? b.key, b.count])}
        />
        <Breakdown
          title="Documents by format"
          rows={data.byFormat.map((b) => [FORMAT_LABEL[b.key as DocFormat] ?? b.key, b.count + " · " + formatDuration(b.seconds)])}
        />
        {!!collections.length && (
          <Breakdown title="Reading time by collection" rows={collections.map((b) => [b.key, formatDuration(b.seconds)])} />
        )}
        {!!data.addedPerMonth.length && (
          <Breakdown
            title="Added in the last 12 months"
            rows={data.addedPerMonth
              .slice()
              .reverse()
              .map((b) => [new Date(b.key + "-01T12:00").toLocaleDateString(undefined, { month: "long", year: "numeric" }), b.count])}
          />
        )}
      </div>
    </div>
  );
}
