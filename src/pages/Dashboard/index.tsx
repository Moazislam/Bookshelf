import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BookOpen, Flame, Folder, Library, Settings2, Upload } from "lucide-react";
import { Bar, BarChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis } from "recharts";
import { Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger, EmptyState, Progress, Skeleton } from "@/components/ui";
import { BookTransitionCover, useOpenBook } from "@/components/library/DocumentCover";
import { useAsync, useBreadcrumbs } from "@/hooks";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { api, isMobile } from "@/services/api";
import { pickAndImportFiles, SUPPORTED_FORMATS_TEXT } from "@/features/documents/importer";
import { formatDuration, relativeTime, swatch } from "@/utils";
import type { Document } from "@/types";
import { dashboardGreeting, estimateReadingTimeLeft, summarizeWeeks } from "./dashboardStats";

function Section({ title, to, children, action }: { title: string; to?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="animate-slide-up motion-reduce:animate-none">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-serif text-[19px] font-medium">{title}</h2>
        {action ?? (to && (
          <Link to={to} aria-label={to === "/reading" ? "See all books in your reading list" : `See all ${title.toLowerCase()}`} className="flex shrink-0 items-center gap-1 text-[13px] text-muted hover:text-fg max-md:min-h-11">
            See all <ArrowRight className="size-3.5 rtl:-scale-x-100" aria-hidden="true" />
          </Link>
        ))}
      </div>
      {children}
    </section>
  );
}

function ContinueHero({ doc }: { doc: Document }) {
  const openBook = useOpenBook();
  const { data: details } = useAsync(() => api.getResumeDetails(doc.id).catch((error) => {
    console.warn("Could not load resume details", error);
    return null;
  }), [doc.id, doc.progress, doc.openedAt, doc.contentHash]);
  const timeLeft = estimateReadingTimeLeft(doc, details);

  return (
    <article className="flex flex-col items-start gap-5 rounded-xl border border-border bg-surface p-5 shadow-sm md:flex-row md:items-center md:gap-7 md:p-6">
      <BookTransitionCover source="dashboard-continue" doc={doc} className="aspect-[2/3] w-[112px] shrink-0 rounded-[4px] shadow-md md:w-[136px]" />
      <div className="w-full min-w-0 flex-1">
        <h3 className="break-words font-serif text-[26px] font-medium leading-tight"><bdi dir="auto">{doc.title}</bdi></h3>
        {doc.author && <p className="mt-1 break-words text-[14px] text-muted"><bdi dir="auto">{doc.author}</bdi></p>}
        {details?.section && <p className="mt-2 break-words text-[13px] text-fg"><bdi dir="auto">{details.section}</bdi></p>}
        <div className="mt-4 max-w-md">
          <p className="mb-2 flex flex-wrap justify-between gap-x-3 text-[12px] text-muted">
            <span><bdi dir="ltr">{Math.round(doc.progress * 100)}%</bdi> read</span>
            {timeLeft !== null && <span>About <bdi dir="ltr">{formatDuration(timeLeft)}</bdi> left</span>}
          </p>
          <div aria-hidden="true">
            <Progress value={doc.progress} />
          </div>
        </div>
        <Button variant="primary" size="lg" className="mt-5 w-full max-md:min-h-11 md:w-auto" aria-label={`Continue reading ${doc.title}`} onClick={() => openBook(`/read/${doc.id}`, "dashboard-continue")}>
          <BookOpen /> Continue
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
        <h3 className="line-clamp-2 text-[13px] font-medium leading-snug"><bdi dir="auto">{doc.title}</bdi></h3>
        {!unread && (
          <>
            <p className="mt-1 text-[12px] tabular-nums text-muted"><bdi dir="ltr">{Math.round(doc.progress * 100)}%</bdi> read</p>
            <div className="mt-1.5 max-w-40" aria-hidden="true">
              <Progress value={doc.progress} />
            </div>
          </>
        )}
      </div>
      <Button size="sm" className="shrink-0 max-md:min-h-11" aria-label={`${label} reading ${doc.title}`} onClick={() => openBook(`/read/${doc.id}`, "dashboard-continue")}>
        {label}
      </Button>
    </li>
  );
}

function StatTile({ label, value, change }: { label: string; value: number; change: number }) {
  const delta = new Intl.NumberFormat(undefined, { signDisplay: "exceptZero" }).format(change);
  return (
    <div className="rounded-xl border border-border bg-surface p-3 shadow-sm sm:p-4">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="mt-2 font-serif text-[26px] font-medium tabular-nums leading-none"><bdi dir="ltr">{value.toLocaleString()}</bdi></div>
      <div className="mt-2 text-[12px] tabular-nums text-muted"><bdi dir="ltr">{delta}</bdi> vs last week</div>
    </div>
  );
}

export function DashboardPage() {
  useBreadcrumbs([{ label: "Dashboard" }]);
  const openBook = useOpenBook();
  const loaded = useLibrary((s) => s.loaded);
  const loadFailed = useLibrary((s) => s.loadFailed);
  const documents = useLibrary((s) => s.documents);
  const collections = useLibrary((s) => s.collections);
  const sections = useSettings((s) => s.values["dashboard.sections"]);
  const name = useSettings((s) => s.values["profile.name"]);
  const setSetting = useSettings((s) => s.set);
  const reducedMotion = useReducedMotion();
  const stats = useAsync(() => api.getStats(14).catch((error) => {
    console.warn("Could not load Dashboard statistics", error);
    throw error;
  }), [documents]);

  const [hero, ...continuations] = useMemo(() => documents
    .filter((d) => d.status === "reading" && d.openedAt !== null && !d.missing)
    .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0)).slice(0, 4), [documents]);
  const unread = useMemo(() => documents
    .filter((d) => d.status === "unread" && d.openedAt === null && !d.missing)
    .sort((a, b) => b.addedAt - a.addedAt).slice(0, 3), [documents]);
  const continueRows = hero ? continuations : unread;
  const recent = useMemo(() => [...documents].sort((a, b) => b.addedAt - a.addedAt).slice(0, 8), [documents]);
  const now = new Date();
  const greeting = dashboardGreeting(name, now);
  const date = now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const week = stats.data && summarizeWeeks(stats.data.activity, now);
  const weekSeconds = week?.thisWeek.seconds ?? 0;

  if (loaded && !loadFailed && documents.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8 md:px-8 md:py-12">
        <h1 className="font-serif text-[32px] font-medium leading-tight">{greeting}</h1>
        <p className="mt-1.5 text-[14px] text-muted">{date}</p>
        <div className="mt-7 rounded-2xl border border-dashed border-border-strong bg-surface px-5 py-8 text-center md:mt-10 md:p-10">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent">
            <Library className="size-6" aria-hidden="true" />
          </div>
          <p className="mt-5 font-serif text-xl font-medium">BookShelf keeps your books, reading progress and highlights in one place.</p>
          <p className="mx-auto mt-2 max-w-md text-[14px] text-muted">{SUPPORTED_FORMATS_TEXT}</p>
          <Button data-tour="add" variant="primary" size="lg" className="mt-6 max-md:min-h-11" onClick={() => pickAndImportFiles()}>
            <Upload /> Add books
          </Button>
          {!isMobile() && <p className="mt-3 hidden text-[13px] text-muted md:block">You can also drop files or folders here.</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-[1240px] flex-col gap-9 px-4 md:px-8 py-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-serif text-[32px] font-medium leading-tight">{greeting}</h1>
          <p className="mt-1.5 text-[14px] text-muted">{date}</p>
          <p className="mt-2 text-[13px] text-muted">
            <bdi dir="ltr">{documents.length}</bdi> {documents.length === 1 ? "document" : "documents"} in your library
            {weekSeconds > 0 ? <> · <bdi dir="ltr">{formatDuration(weekSeconds)}</bdi> read this week</> : " · no reading logged this week yet"}
            {stats.data && stats.data.streakDays > 1 && <> · <bdi dir="ltr">{stats.data.streakDays}-day streak</bdi></>}
          </p>
        </div>
        <div className="flex gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" aria-label="Customize dashboard"><Settings2 /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-52">
              <DropdownMenuLabel>Show sections</DropdownMenuLabel>
              {(
                [
                  ["continue", "Continue reading"],
                  ["stats", "Quick statistics"],
                  ["recent", "Recently added"],
                  ["collections", "Collections"],
                  ["activity", "Reading activity"],
                ] as const
              ).map(([k, label]) => (
                <DropdownMenuCheckboxItem key={k} checked={sections[k]} onSelect={(e) => { e.preventDefault(); setSetting("dashboard.sections", { ...sections, [k]: !sections[k] }); }}>
                  {label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="primary" className="hidden md:inline-flex" onClick={() => pickAndImportFiles()}>
            <Upload /> Add books
          </Button>
        </div>
      </header>

      {sections.continue && (
        <Section title="Continue reading" to="/reading">
          {hero ? (
            <ContinueHero key={hero.id} doc={hero} />
          ) : !loaded ? (
            <Skeleton className="h-52 rounded-xl" />
          ) : null}
          {continueRows.length > 0 ? (
            <ul className="mt-3 divide-y divide-border rounded-xl border border-border bg-surface shadow-sm">
              {continueRows.map((d) => <ContinueRow key={d.id} doc={d} unread={!hero} />)}
            </ul>
          ) : loaded && !hero ? (
            <div className="rounded-xl border border-dashed border-border-strong px-6 py-8 text-center text-[13px] text-muted">
              No books to continue.
            </div>
          ) : null}
        </Section>
      )}

      {sections.stats && (
        <Section title="This week" to="/stats">
          {week ? (
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              <StatTile label="Pages read" value={week.thisWeek.pages} change={week.change.pages} />
              <StatTile label="Completed" value={week.thisWeek.completed} change={week.change.completed} />
              <StatTile label="Highlights" value={week.thisWeek.highlights} change={week.change.highlights} />
            </div>
          ) : stats.error ? (
            <p className="text-[13px] text-muted">Reading statistics are unavailable.</p>
          ) : (
            <div className="grid grid-cols-3 gap-2 sm:gap-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-[104px] rounded-xl" />)}</div>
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
                <BookTransitionCover source="dashboard-recent" doc={d} className="aspect-[2/3] w-full rounded-[4px] shadow-md transition-transform duration-(--motion-fast) ease-(--motion-ease) md:group-hover:shadow-lg motion-safe:md:group-hover:-translate-y-0.5 motion-safe:[@media(pointer:coarse)]:group-active:scale-[0.98]" />
                <div className="mt-2 line-clamp-2 text-[13px] font-medium leading-snug"><bdi dir="auto">{d.title}</bdi></div>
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
                {collections.filter((c) => !c.parentId).slice(0, 6).map((c) => (
                  <Link key={c.id} to={`/collections/${c.id}`} className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3 shadow-sm transition-colors hover:border-border-strong max-md:active:bg-bg-subtle max-md:motion-reduce:transition-none">
                    <div className="grid size-9 shrink-0 place-items-center rounded-lg" style={{ background: `color-mix(in srgb, ${swatch(c.color)} 18%, var(--surface))` }}>
                      <Folder className="size-4" style={{ color: swatch(c.color) }} />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium"><bdi dir="auto">{c.name}</bdi></div>
                      <div className="text-[12px] text-subtle"><bdi dir="ltr">{c.documentCount}</bdi> documents</div>
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <EmptyState icon={Folder} title="No collections" description="Group related documents into collections." className="rounded-xl border border-dashed border-border-strong py-8" />
            )}
          </Section>
        )}
        {sections.activity && (
          <Section title="Reading activity" action={<span className="text-[12px] text-subtle">Last 14 days</span>}>
            <div className="h-[200px] rounded-xl border border-border bg-surface p-4 shadow-sm">
              {stats.data ? (
                stats.data.activity.some((d) => d.seconds > 0) ? (
                  <ResponsiveContainer dir="ltr" width="100%" height="100%">
                    <BarChart data={stats.data.activity.map((d) => ({ ...d, minutes: Math.round(d.seconds / 60), label: new Date(d.date + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" }) }))}>
                      <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--fg-subtle)" }} axisLine={false} tickLine={false} interval={1} />
                      <ChartTooltip cursor={{ fill: "var(--bg-subtle)" }} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} formatter={(v) => [`${v} min`, "Reading"]} />
                      <Bar dataKey="minutes" fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={!reducedMotion} />
                    </BarChart>
                  </ResponsiveContainer>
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
