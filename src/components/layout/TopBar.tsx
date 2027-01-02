import { useRovingGroup } from "./useRovingGroup";
import { toast } from "sonner";
import { NotesTabs } from "./NotesTabs";
import { Picker } from "@/components/ui/Picker";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  Activity,
  ArrowLeft,
  Sparkles,
  ChevronRight,
  CircleCheck,
  CircleExclamationPoint,
  LoaderCircle,
  Monitor,
  Moon,
  PanelLeft,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import { useUI } from "@/stores/ui";
import { useSettings, type ThemeMode } from "@/stores/settings";
import { Button, IconButton, Kbd, Progress, ResponsivePopover } from "@/components/ui";
import { usePhoneLayout } from "@/components/ui/Sheet";
import { cn, relativeTime } from "@/utils";
import { EyeComfortToggle } from "./EyeComfort";
import { overallTaskProgress } from "./taskProgress";
import { CaptionStrip, WindowControls, dragRegion, ownTitleBar } from "./WindowControls";

const COMPLETION_MS = 2000;

function TaskProgressRing({ progress }: { progress: number | null }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      strokeWidth="2"
      className={cn("-rotate-90 text-accent", progress === null && "motion-safe:animate-spin")}
    >
      <circle cx="10" cy="10" r="8" stroke="currentColor" className="opacity-25" />
      <circle
        cx="10"
        cy="10"
        r="8"
        pathLength="1"
        stroke="currentColor"
        strokeDasharray="1"
        strokeDashoffset={1 - (progress ?? 0.25)}
        className="rtl:origin-center rtl:-scale-y-100 motion-safe:transition-[stroke-dashoffset] motion-safe:duration-300"
      />
    </svg>
  );
}

function TaskIndicator() {
  const tasks = Object.values(useUI((s) => s.tasks)).sort((a, b) => b.updatedAt - a.updatedAt);
  const removeTask = useUI((s) => s.removeTask);
  const running = tasks.some((t) => t.status === "running");
  const hasErrors = tasks.some((t) => t.status === "error");
  const completedAt = tasks.find((t) => t.status === "done")?.updatedAt;
  const [expiredThrough, setExpiredThrough] = useState(() => Date.now() - COMPLETION_MS);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (completedAt === undefined) return;
    const timeout = setTimeout(() => setExpiredThrough(completedAt), Math.max(0, completedAt + COMPLETION_MS - Date.now()));
    return () => clearTimeout(timeout);
  }, [completedAt]);

  const showCompletion = completedAt !== undefined && completedAt > expiredThrough;
  // Keep the current popover or sheet available until the user closes it.
  if (!open && !running && !hasErrors && !showCompletion && !tasks.some((t) => t.kind === "import")) return null;
  const progress = overallTaskProgress(tasks);
  const label = running
    ? progress === null
      ? "Background tasks in progress"
      : `Background tasks, ${Math.round(progress * 100)}% complete`
    : hasErrors
      ? "Background task errors"
      : showCompletion
        ? "Background tasks complete"
        : "Background tasks";

  return (
    <ResponsivePopover
      title="Activity"
      align="end"
      className="w-80 p-0"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          for (const task of tasks) {
            if (task.kind === "import" && task.status === "error") toast.dismiss(task.id);
          }
        }
      }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={label}>
          {running ? (
            <TaskProgressRing progress={progress} />
          ) : hasErrors ? (
            <CircleExclamationPoint className="text-danger" />
          ) : showCompletion ? (
            <CircleCheck className="text-success" />
          ) : (
            <Activity />
          )}
        </Button>
      }
    >
      <div className="hidden border-b border-border px-3.5 py-2.5 text-[12px] font-medium text-subtle md:block">Activity</div>
      {!tasks.length ? (
        <p className="px-3.5 py-6 text-center text-[13px] text-muted">No background tasks.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-border overflow-y-auto">
          {tasks.map((t) => (
            <li key={t.id} className="px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                {t.status === "running" ? (
                  <LoaderCircle className="size-3.5 text-accent motion-safe:animate-spin" />
                ) : t.status === "error" ? (
                  <CircleExclamationPoint className="size-3.5 text-danger" />
                ) : (
                  <CircleCheck className="size-3.5 text-success" />
                )}
                <span className="truncate text-[13px] font-medium">{t.label}</span>
                {t.status !== "running" && (
                  <button
                    className="ms-auto text-[11px] text-subtle hover:text-fg max-md:min-h-11 max-md:px-2 max-md:active:bg-bg-subtle"
                    onClick={() => {
                      removeTask(t.id);
                      toast.dismiss(t.id);
                    }}
                  >
                    Dismiss
                  </button>
                )}
              </div>
              {t.detail && (
                <p className="mt-0.5 break-words ps-5.5 text-[12px] text-muted">
                  <bdi dir="auto">{t.detail}</bdi>
                </p>
              )}
              {t.failures?.map((failure, index) => (
                <div key={index} className="mt-2 rounded-lg border border-danger/30 p-2 text-sm text-danger">
                  <p className="break-all font-medium">
                    <bdi>{failure.fileName}</bdi>
                  </p>
                  <p className="break-words">{failure.message}</p>
                  <Button size="sm" className="mt-1" onClick={failure.retry}>
                    Retry
                  </Button>
                </div>
              ))}
              {t.retry && (
                <Button size="sm" onClick={t.retry}>
                  Retry
                </Button>
              )}
              {t.status === "running" && t.progress !== null && <Progress value={t.progress} className="mt-2 ms-5.5 w-auto" />}
              {t.status !== "running" && (
                <p className="ps-5.5 text-[11px] text-subtle">
                  <bdi dir="ltr">{relativeTime(t.updatedAt)}</bdi>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </ResponsivePopover>
  );
}

const THEME_ICON: Record<ThemeMode, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

export function ThemeToggle() {
  const theme = useSettings((s) => s.values["appearance.theme"]);
  const set = useSettings((s) => s.set);
  const Icon = THEME_ICON[theme];
  return (
    <Picker
      title="Theme"
      value={theme}
      onChange={(mode) => set("appearance.theme", mode)}
      trigger={
        <Button variant="ghost" size="icon" aria-label="Theme">
          <Icon />
        </Button>
      }
      options={[
        { id: "light", label: "Light", icon: Sun },
        { id: "dark", label: "Dark", icon: Moon },
        { id: "system", label: "System", icon: Monitor },
      ]}
    />
  );
}

export function TopBar() {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const assistantEnabled = useSettings((s) => s.values["assistant.enabled"]);
  const inChat = /^\/assistant\/?$/.test(pathname);
  const fullSearch = pathname === "/" || /^\/library\/?$/.test(pathname);
  const phone = usePhoneLayout();
  const toggleSidebar = useUI((s) => s.toggleSidebar);
  const setSearchOpen = useUI((s) => s.setSearchOpen);
  const crumbs = useUI((s) => s.breadcrumbs);
  const group = useRovingGroup(!phone);
  return (
    <header ref={group} {...dragRegion()} className="shrink-0 border-b border-border bg-bg pt-safe-t md:bg-bg/80 md:backdrop-blur">
      {phone && <CaptionStrip />}
      <div className={cn("flex h-13 items-center gap-2 px-3", !phone && ownTitleBar() && "pe-0")}>
        {!phone && (
          <IconButton label="Toggle sidebar" shortcut="Ctrl+B" onClick={toggleSidebar}>
            <PanelLeft className="rtl:-scale-x-100" />
          </IconButton>
        )}
        {inChat ? (
          <>
            <IconButton label="Back from assistant" onClick={() => (state?.fromToolbar ? navigate(-1) : navigate("/", { replace: true }))}>
              <ArrowLeft className="rtl:-scale-x-100" />
            </IconButton>
            <h1 className="truncate font-serif text-[19px] font-medium tracking-tight">Reading assistant</h1>
            {assistantEnabled && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted max-[360px]:hidden">
                <span className="size-1.5 rounded-full bg-success" />
                Offline
              </span>
            )}
          </>
        ) : (
          <nav className="hidden min-w-0 items-center gap-1 text-[13px] md:flex" aria-label="Breadcrumb">
            {crumbs.map((c, i) => (
              <span key={i} className="flex min-w-0 items-center gap-1">
                {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-subtle rtl:-scale-x-100" />}
                {c.to && i < crumbs.length - 1 ? (
                  <Link to={c.to} dir="auto" className="truncate text-muted hover:text-fg">
                    {c.label}
                  </Link>
                ) : (
                  <span dir="auto" className={cn("truncate", i === crumbs.length - 1 ? "font-medium text-fg" : "text-muted")}>
                    {c.label}
                  </span>
                )}
              </span>
            ))}
          </nav>
        )}

        {!fullSearch ? (
          <>
            {phone && pathname === "/notes" && (
              <>
                <h1 className="sr-only">Notes &amp; Highlights</h1>
                <NotesTabs />
              </>
            )}
            <IconButton data-tour="search" label="Search library" className="ms-auto" onClick={() => setSearchOpen(true)}>
              <Search />
            </IconButton>
          </>
        ) : (
          <button
            data-tour="search"
            onClick={() => setSearchOpen(true)}
            className="mx-auto flex h-8.5 w-full min-w-0 md:max-w-[420px] flex-1 items-center md:flex-initial gap-2 rounded-md border border-border bg-surface px-3 text-[13px] text-subtle shadow-sm transition-colors hover:border-border-strong max-md:h-11 max-md:active:bg-bg-subtle max-md:motion-reduce:transition-none"
          >
            <Search className="size-4" />
            <span className="truncate">
              {phone ? (
                <>
                  Search<span className="max-[360px]:sr-only"> your library</span>
                </>
              ) : (
                "Search documents, notes, highlights…"
              )}
            </span>
            <span className="ms-auto hidden md:block">
              <span dir="ltr" className="flex gap-0.5">
                <Kbd>Ctrl</Kbd>
                <Kbd>K</Kbd>
              </span>
            </span>
          </button>
        )}

        {assistantEnabled && !inChat && (
          <Link
            to="/assistant"
            state={{ fromToolbar: true }}
            aria-label="Ask assistant"
            className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent px-3.5 text-[13px] font-semibold text-accent-fg shadow-sm transition-[filter,transform] hover:brightness-110 active:brightness-95 motion-safe:active:scale-[0.97] md:h-8.5"
          >
            <Sparkles className="size-4" aria-hidden />
            <span className={cn(phone && pathname === "/notes" && "max-[360px]:hidden")}>
              Ask<span className={cn("max-[360px]:hidden md:max-lg:hidden", phone && pathname === "/notes" && "hidden")}> assistant</span>
            </span>
          </Link>
        )}
        <div className="flex shrink-0 items-center gap-0.5 max-md:contents">
          {!phone && (
            <Link to="/notes?new=1" aria-label="New note" className="rounded-lg p-2 hover:bg-bg-subtle">
              <Plus className="size-4" />
            </Link>
          )}
          <TaskIndicator />
          {!phone && (
            <>
              <EyeComfortToggle />
              <ThemeToggle />
            </>
          )}
        </div>
        {!phone && <WindowControls className="ms-1" />}
      </div>
    </header>
  );
}
