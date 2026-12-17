import { Picker } from "@/components/ui/Picker";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { BookOpen, Flame, Folder, Settings2 } from "lucide-react";
import { Button, EmptyState, Progress, Skeleton } from "@/components/ui";
import { BookTransitionCover, useOpenBook } from "@/components/library/DocumentCover";
import { useAsync, useBreadcrumbs } from "@/hooks";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { FirstBookCard } from "@/components/library/FirstBookCard";
import { backupDue } from "@/services/backup";
import { ReadingQueue } from "./ReadingQueue";
import { Section } from "./Section";
import { api } from "@/services/api";
import { formatDuration, relativeTime, swatch } from "@/utils";
import type { Document } from "@/types";
import { dashboardGreeting, estimateReadingTimeLeft, summarizeWeeks } from "./dashboardStats";

const ActivityChart = lazy(() => import("./ActivityChart"));

/** Keep the chart bundle and layout work off the startup path on short screens. */
function ReadingActivity({ days }: { days: { date: string; seconds: number }[] }) {
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (visible || !container.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { root: document.getElementById("main-scroll"), rootMargin: "200px 0px" },
    );
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div ref={container} className="h-full">
      {visible && (
        <Suspense fallback={<Skeleton className="h-full" />}>
          <ActivityChart days={days} />
        </Suspense>
      )}
    </div>
  );
}

function ResumeLabel() {
  return <span className="font-medium">Continue</span>;
}

function ContinueHero({ doc }: { doc: Document }) {
  const openBook = useOpenBook();
  const { data: details } = useAsync(
    () =>
      api.getResumeDetails(doc.id).catch((error) => {
        console.warn("Could not load resume details", error);
        return null;
      }),
    [doc.id, doc.progress, doc.openedAt, doc.contentHash],
  );
  const timeLeft = estimateReadingTimeLeft(doc, details);
  const fresh = doc.openedAt === null;

  return (
    <article className="resume-card flex items-center gap-5 rounded-2xl border border-border p-5 shadow-sm max-[340px]:gap-3 max-[340px]:p-3 md:gap-7 md:p-6">
      <BookTransitionCover
        source="dashboard-continue"
        doc={doc}
        className="aspect-[2/3] w-[30%] max-[340px]:w-16 shrink-0 rounded-[4px] shadow-md md:w-[136px]"
      />
      <div className="w-full min-w-0 flex-1">
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-accent">
          {fresh ? "Ready to read" : "In progress"}
        </div>
        <h3 className="line-clamp-3 break-words font-serif text-xl md:text-[26px] font-medium leading-tight">
          <bdi dir="auto">{doc.title}</bdi>
        </h3>
        {doc.author && (
          <p className="mt-1 line-clamp-2 break-words text-[14px] text-muted">
            <bdi dir="auto">{doc.author}</bdi>
          </p>
        )}
        {details?.section && (
          <p className="mt-2 line-clamp-2 break-words text-[13px] text-fg">
            <bdi dir="auto">{details.section}</bdi>
          </p>
        )}
        {!fresh && (
          <div className="mt-4 max-w-md">
            <p className="mb-2 flex flex-wrap justify-between gap-x-3 text-[12px] text-muted">
              <span dir="ltr">{Math.round(doc.progress * 100)}% read</span>
              {timeLeft !== null && <span dir="ltr">About {formatDuration(timeLeft)} left</span>}
            </p>
            <div aria-hidden="true">
              <Progress value={doc.progress} />
            </div>
          </div>
        )}
        <Button
          variant="primary"
          size="lg"
          className="mt-4 w-full rounded-full max-md:px-2 md:w-auto"
          aria-label={`${fresh ? "Start" : "Continue"} reading ${doc.title}`}
          onClick={() => openBook(`/read/${doc.id}`, "dashboard-continue")}
        >
          <BookOpen /> {fresh ? "Start reading" : <ResumeLabel />}
        </Button>
      </div>
    </article>
  );
}

function ContinueRow({ doc, unread = false }: { doc: Document; unread?: boolean }) {
  const openBook = useOpenBook();
  const label = unread ? "Start" : "Continue";
  return (
    <li className="flex min-w-0 items-center gap-3 px-3 py-2.5 md:px-4">
      <BookTransitionCover source="dashboard-continue" doc={doc} className="aspect-[2/3] w-9 shrink-0 rounded-[4px] shadow-sm" small />
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-[13px] font-medium leading-snug">
          <bdi dir="auto">{doc.title}</bdi>
        </h3>
        {!unread && (
          <>
            <p className="mt-1 text-[12px] tabular-nums text-muted">
              <bdi dir="ltr">{Math.round(doc.progress * 100)}% read</bdi>
            </p>
            <div className="mt-1.5 max-w-40" aria-hidden="true">
              <Progress value={doc.progress} />
            </div>
          </>
        )}
      </div>
      <Button
        size="sm"
        className="shrink-0 max-md:min-h-11"
        aria-label={`${label} reading ${doc.title}`}
        onClick={() => openBook(`/read/${doc.id}`, "dashboard-continue")}
      >
        {unread ? label : <ResumeLabel />}
      </Button>
    </li>
  );
}

function StatTile({ label, value, change }: { label: string; value: number; change: number }) {
  const delta = new Intl.NumberFormat(undefined, { signDisplay: "exceptZero" }).format(change);
  return (
    <div className="rounded-xl border border-border bg-surface p-3 shadow-sm md:p-4">
      {/* Keep the numbers at the leading edge. On phones wrap the text clear
          of the floating action, allowing for its icon, inset and scaled label. */}
      <div className="max-md:flex max-md:max-w-[calc(100%-80px-4rem)] max-md:flex-wrap max-md:items-center max-md:gap-x-2 max-md:gap-y-1">
        <div className="text-[12px] text-muted">{label}</div>
        <div className="font-serif text-xl font-medium tabular-nums leading-none md:mt-2 md:text-[26px]">
          <bdi dir="ltr">{value.toLocaleString()}</bdi>
        </div>
        {change !== 0 && (
          <div className="text-[12px] tabular-nums text-muted max-sm:basis-full md:mt-2">
            <bdi dir="ltr">{delta} vs full last week</bdi>
          </div>
        )}
      </div>
    </div>
  );
}

export function DashboardPage() {
  useBreadcrumbs([{ label: "Dashboard" }]);
  const openBook = useOpenBook();
  const loaded = useLibrary((s) => s.loaded);
  const loadFailed = useLibrary((s) => s.loadFailed);
  const documents = useLibrary((s) => s.documents);
  const lastBackup = useSettings((s) => s.values.lastBackupAt);
  const collections = useLibrary((s) => s.collections);
  const sections = useSettings((s) => s.values["dashboard.sections"]);
  const name = useSettings((s) => s.values["profile.name"]);
  const setSetting = useSettings((s) => s.set);
  const stats = useAsync(
    () =>
      !loaded || !documents.length
        ? Promise.resolve(null)
        : api.getStats(14).catch((error) => {
            console.warn("Could not load Dashboard statistics", error);
            throw error;
          }),
    [documents, loaded],
  );

  const [current, ...continuations] = useMemo(
    () =>
      documents
        .filter((d) => d.status === "reading" && d.openedAt !== null && !d.missing)
        .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
        .slice(0, 4),
    [documents],
  );
  const unread = useMemo(
    () =>
      documents
        .filter((d) => d.status === "unread" && d.openedAt === null && !d.missing)
        .sort((a, b) => b.addedAt - a.addedAt)
        .slice(0, 3),
    [documents],
  );
  const hero = current ?? unread[0];
  const continueRows = current ? continuations : unread.slice(1);
  const recent = useMemo(() => [...documents].sort((a, b) => b.addedAt - a.addedAt).slice(0, 8), [documents]);
  const now = new Date();
  const greeting = dashboardGreeting(name, now);
  const date = now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const week = stats.data && summarizeWeeks(stats.data.activity, now);
  const weekSeconds = week?.thisWeek.seconds ?? 0;

  if (!loaded) {
    return (
      <div className="mx-auto max-w-[1240px] px-4 py-7 md:px-8" role="status" aria-label="Opening your library">
        <Skeleton className="h-9 w-52" />
        <Skeleton className="mt-3 h-4 w-36" />
        <Skeleton className="mt-9 h-48 rounded-2xl" />
      </div>
    );
  }

  if (loadFailed || documents.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-serif text-[32px] font-medium leading-tight">{greeting}</h1>
        <p className="mt-1.5 text-[14px] text-muted">{date}</p>
        <div className="mt-7 md:mt-10">
          <FirstBookCard welcome />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-[1240px] flex-col gap-6 px-4 py-5 md:gap-9 md:px-8 md:py-8">
      <header className="flex items-start justify-between gap-3 md:items-end">
        <div className="min-w-0 break-words">
          <h1 className="font-serif text-[28px] md:text-[32px] font-medium leading-tight">{greeting}</h1>
          <p className="mt-1.5 text-[14px] text-muted">{date}</p>
          <p dir="ltr" className="mt-2 text-[13px] text-muted rtl:text-right">
            <bdi dir="ltr">{documents.length}</bdi> {documents.length === 1 ? "document" : "documents"} in your library
            {weekSeconds > 0 ? (
              <>
                {" "}
                · <bdi dir="ltr">{formatDuration(weekSeconds)}</bdi> read this week
              </>
            ) : null}
            {stats.data && stats.data.streakDays > 1 && (
              <>
                {" "}
                · <bdi dir="ltr">{stats.data.streakDays}-day streak</bdi>
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Picker
            title="Show sections"
            trigger={
              <Button size="icon" aria-label="Customize dashboard">
                <Settings2 />
              </Button>
            }
            options={[
              { id: "continue", label: "Continue reading", checked: sections.continue },
              { id: "queue", label: "Reading queue", checked: sections.queue },
              { id: "stats", label: "Quick statistics", checked: sections.stats },
              { id: "recent", label: "Recently added", checked: sections.recent },
              { id: "collections", label: "Collections", checked: sections.collections },
              { id: "activity", label: "Reading activity", checked: sections.activity },
            ]}
            onChange={(key) => setSetting("dashboard.sections", { ...sections, [key]: !sections[key] })}
          />
        </div>
      </header>
      {backupDue(documents, lastBackup) && (
        <Link to="/settings" state={{ section: "data" }} className="rounded-xl border border-border bg-surface p-4 text-sm">
          Protect your progress and highlights. <span className="font-medium text-accent underline">Back up your library</span>
        </Link>
      )}

      {sections.continue && (
        <Section title={current ? "Continue reading" : "Up next"} to={current ? "/reading" : "/library"}>
          {hero ? <ContinueHero key={hero.id} doc={hero} /> : null}
          {continueRows.length > 0 ? (
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-surface shadow-sm">
              {continueRows.map((d) => (
                <ContinueRow key={d.id} doc={d} unread={!current} />
              ))}
            </ul>
          ) : !hero ? (
            <div className="rounded-xl border border-dashed border-border-strong px-6 py-8 text-center text-[13px] text-muted">
              No books to continue.
            </div>
          ) : null}
        </Section>
      )}

      {sections.queue && <ReadingQueue />}

      {sections.stats && (
        <Section title="This week" to="/stats">
          {week ? (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-3">
              <StatTile label="Pages read" value={week.thisWeek.pages} change={week.change.pages} />
              <StatTile label="Completed" value={week.thisWeek.completed} change={week.change.completed} />
              <StatTile label="Highlights" value={week.thisWeek.highlights} change={week.change.highlights} />
            </div>
          ) : stats.error ? (
            <p className="text-[13px] text-muted">Reading statistics are unavailable.</p>
          ) : (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-[104px] rounded-xl" />
              ))}
            </div>
          )}
        </Section>
      )}

      {sections.recent && (
        <Section title="Recently added" to="/library">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-4">
            {recent.map((d) => (
              <Link
                key={d.id}
                to={`/read/${d.id}`}
                className="group"
                onClick={(e) => {
                  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  openBook(`/read/${d.id}`, "dashboard-recent");
                }}
              >
                <BookTransitionCover
                  source="dashboard-recent"
                  doc={d}
                  className="aspect-[2/3] w-full rounded-[4px] shadow-md transition-transform duration-(--motion-fast) ease-(--motion-ease) md:group-hover:shadow-lg motion-safe:md:group-hover:-translate-y-0.5 motion-safe:[@media(pointer:coarse)]:group-active:scale-[0.98]"
                />
                <div className="mt-2 line-clamp-2 text-[13px] font-medium leading-snug">
                  <bdi dir="auto">{d.title}</bdi>
                </div>
                <div className="truncate text-[12px] text-muted">{relativeTime(d.addedAt)}</div>
              </Link>
            ))}
          </div>
        </Section>
      )}

      <div className="grid gap-9 lg:grid-cols-[1fr_1.3fr]">
        {sections.collections && (
          <Section title="Collections" to="/collections">
            {collections.filter((c) => !c.parentId).length ? (
              <div className="grid grid-cols-2 gap-2.5">
                {collections
                  .filter((c) => !c.parentId)
                  .slice(0, 6)
                  .map((c) => (
                    <Link
                      key={c.id}
                      to={`/collections/${c.id}`}
                      className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3 shadow-sm transition-colors hover:border-border-strong max-md:active:bg-bg-subtle max-md:motion-reduce:transition-none"
                    >
                      <div
                        className="grid size-9 shrink-0 place-items-center rounded-lg"
                        style={{ background: `color-mix(in srgb, ${swatch(c.color)} 18%, var(--surface))` }}
                      >
                        <Folder className="size-4" style={{ color: swatch(c.color) }} />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium">
                          <bdi dir="auto">{c.name}</bdi>
                        </div>
                        <div className="text-[12px] text-subtle">
                          <bdi dir="ltr">{c.documentCount} documents</bdi>
                        </div>
                      </div>
                    </Link>
                  ))}
              </div>
            ) : (
              <EmptyState
                icon={Folder}
                title="No collections"
                description="Group related documents into collections."
                className="rounded-xl border border-dashed border-border-strong py-8"
              />
            )}
          </Section>
        )}
        {sections.activity && (
          <Section title="Reading activity" action={<span className="text-[12px] text-subtle">Last 14 days</span>}>
            <div className="h-[200px] rounded-xl border border-border bg-surface p-4 shadow-sm">
              {stats.data ? (
                stats.data.activity.some((d) => d.seconds > 0) ? (
                  <ReadingActivity days={stats.data.activity} />
                ) : (
                  <div className="grid h-full place-items-center text-center text-[13px] text-muted">
                    <div>
                      <Flame className="mx-auto mb-2 size-5 text-subtle" />
                      Your reading time will appear here as you read.
                    </div>
                  </div>
                )
              ) : stats.error ? (
                <div className="grid h-full place-items-center text-center text-[13px] text-muted">Reading activity is unavailable.</div>
              ) : (
                <Skeleton className="h-full w-full" />
              )}
            </div>
          </Section>
        )}
      </div>
    </div>
  );
}
