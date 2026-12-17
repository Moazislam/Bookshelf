import { useRovingGroup } from "./useRovingGroup";
import { Link, NavLink, useNavigate } from "react-router-dom";
import {
  BookOpen,
  ChartColumn,
  ChevronDown,
  Folder,
  FolderOpen,
  HardDrive,
  Highlighter,
  LayoutDashboard,
  Library,
  MessageSquareHeart,
  Plus,
  RotateCcwClock,
  Settings,
  Star,
  Upload,
  Layers,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useLibrary } from "@/stores/library";
import { useUI } from "@/stores/ui";
import { useSetting } from "@/stores/settings";
import { useUpdates } from "@/stores/updates";
import { openFeedback } from "@/features/feedback/store";
import { cn, formatBytes, swatch } from "@/utils";
import { isMobile } from "@/services/api";
import { Button, Tooltip } from "@/components/ui";
import { offerDesktopImport } from "@/features/documents/ImportTarget";
import { pickAndImportFiles } from "@/features/documents/importer";
import { CollectionDialog } from "@/components/library/CollectionDialog";
import type { Collection } from "@/types";
import { dragRegion } from "./WindowControls";

const NAV = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/library", label: "My Library", icon: Library, tour: "nav-library" },
  { to: "/reading", label: "Currently Reading", icon: BookOpen },
  { to: "/favorites", label: "Favorites", icon: Star },
  { to: "/collections", label: "Collections", icon: Layers, end: true },
  { to: "/notes", label: "Notes & Highlights", icon: Highlighter, tour: "nav-notes" },
  { to: "/history", label: "Reading History", icon: RotateCcwClock },
  { to: "/stats", label: "Statistics", icon: ChartColumn },
];

function NavItem({
  to,
  label,
  icon: Icon,
  end,
  collapsed,
  count,
  badge,
  tour,
}: {
  tour?: string;
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  end?: boolean;
  collapsed: boolean;
  count?: number;
  badge?: boolean;
}) {
  const link = (
    <NavLink
      to={to}
      end={end}
      data-tour={tour}
      onClick={() => useUI.getState().setMobileNavOpen(false)}
      aria-label={badge ? label : undefined}
      className={({ isActive }) =>
        cn(
          "group flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors",
          isActive
            ? "relative bg-surface text-fg shadow-sm ring-1 ring-border before:absolute before:inset-y-1.5 before:start-0 before:w-0.5 before:rounded-full before:bg-accent"
            : "text-muted hover:bg-bg-subtle hover:text-fg",
          collapsed && "justify-center px-0",
          badge && "relative",
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon className={cn("size-4 shrink-0", isActive ? "text-accent" : "text-subtle group-hover:text-muted")} />
          {badge && <span aria-hidden="true" className="absolute start-1/2 top-1 ms-1.5 size-1.5 rounded-full bg-accent" />}
          {!collapsed && <span className="truncate">{label}</span>}
          {!collapsed && count !== undefined && count > 0 && (
            <span className="ms-auto text-[11px] tabular-nums text-subtle">
              <bdi dir="ltr">{count}</bdi>
            </span>
          )}
        </>
      )}
    </NavLink>
  );
  return collapsed ? (
    <Tooltip content={label} side="right">
      {link}
    </Tooltip>
  ) : (
    link
  );
}

function CollectionTree({ collections, parentId, depth }: { collections: Collection[]; parentId: string | null; depth: number }) {
  const children = collections.filter((c) => c.parentId === parentId);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!children.length) return null;
  return (
    <div className="flex flex-col gap-px">
      {children.map((c) => {
        const hasKids = collections.some((k) => k.parentId === c.id);
        const isOpen = open[c.id] ?? false;
        return (
          <div key={c.id}>
            <NavLink
              to={`/collections/${c.id}`}
              className={({ isActive }) =>
                cn(
                  "group flex h-7 items-center gap-2 rounded-md pe-2 text-[13px] transition-colors",
                  isActive
                    ? "relative bg-surface text-fg shadow-sm ring-1 ring-border before:absolute before:inset-y-1.5 before:start-0 before:w-0.5 before:rounded-full before:bg-accent"
                    : "text-muted hover:bg-bg-subtle hover:text-fg",
                )
              }
              style={{ paddingInlineStart: 10 + depth * 14 }}
            >
              {hasKids ? (
                <button
                  className="-ms-1 grid size-4 place-items-center rounded hover:bg-border/60 max-md:size-11 max-md:shrink-0 max-md:active:bg-border/60"
                  onClick={(e) => {
                    e.preventDefault();
                    setOpen({ ...open, [c.id]: !isOpen });
                  }}
                  aria-label={isOpen ? "Collapse" : "Expand"}
                >
                  <ChevronDown className={cn("size-3 transition-transform", !isOpen && "-rotate-90 rtl:rotate-90")} />
                </button>
              ) : null}
              {isOpen ? (
                <FolderOpen className="size-3.5 shrink-0" style={{ color: swatch(c.color) }} />
              ) : (
                <Folder className="size-3.5 shrink-0" style={{ color: swatch(c.color) }} />
              )}
              <span dir="auto" className="truncate">
                {c.name}
              </span>
              <span className="ms-auto text-[11px] tabular-nums text-subtle opacity-0 group-hover:opacity-100">
                <bdi dir="ltr">{c.documentCount}</bdi>
              </span>
            </NavLink>
            {hasKids && isOpen && <CollectionTree collections={collections} parentId={c.id} depth={depth + 1} />}
          </div>
        );
      })}
    </div>
  );
}

export function Sidebar({ drawer = false }: { drawer?: boolean }) {
  // As a phone drawer it is always shown expanded, with taller touch rows.
  const collapsed = useUI((s) => s.sidebarCollapsed) && !drawer;
  const documents = useLibrary((s) => s.documents);
  const collections = useLibrary((s) => s.collections);
  const profileName = useSetting("profile.name");
  const updateAvailable = useUpdates((s) => s.available);
  const settingsLabel = updateAvailable ? "Settings (update available)" : "Settings";
  const navigate = useNavigate();
  const [newCollection, setNewCollection] = useState(false);
  // The phone drawer stays open while feedback opens, so close it first.
  const sendFeedback = () => {
    useUI.getState().setMobileNavOpen(false);
    openFeedback();
  };

  const counts = useMemo(() => {
    let reading = 0,
      favorites = 0,
      size = 0;
    for (const d of documents) {
      if (d.status === "reading") reading++;
      if (d.favorite) favorites++;
      size += d.fileSize;
    }
    return { reading, favorites, size, total: documents.length };
  }, [documents]);

  const group = useRovingGroup(!drawer);
  return (
    <aside
      ref={group}
      className={cn(
        "flex h-full shrink-0 flex-col border-e border-border bg-sidebar",
        collapsed ? "w-[60px]" : "w-[248px]",
        drawer
          ? "w-[284px] max-w-[85vw] pt-safe-t pb-safe-b [&_nav_a]:min-h-12 [&_nav_a]:text-[14px] [&_nav_a:active]:bg-bg-subtle"
          : collapsed
            ? "motion-safe:animate-[sidebar-collapse_var(--motion-normal)_var(--motion-ease)]"
            : "motion-safe:animate-[sidebar-expand_var(--motion-normal)_var(--motion-ease)]",
      )}
    >
      <div {...dragRegion()} className={cn("flex h-13 items-center gap-2.5 px-4", collapsed && "justify-center px-0")}>
        <div className="grid size-7 place-items-center rounded-lg bg-accent text-accent-fg shadow-sm">
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M5 4h4v16H5zM11 4h3v16h-3zM16.5 5.2l2.8-.7 3 14.6-2.8.7z" />
          </svg>
        </div>
        {!collapsed && <span className="font-serif text-[17px] font-medium tracking-tight">BookShelf</span>}
      </div>

      {!drawer && (
        <div className={cn("px-3 pb-3", collapsed && "px-2.5")}>
          {isMobile() ? (
            <Button
              variant="primary"
              className="min-h-11 w-full"
              aria-label="Add books"
              data-tour="add"
              onClick={() => void pickAndImportFiles()}
            >
              <Upload />
              {!collapsed && "Add books"}
            </Button>
          ) : (
            <Button
              data-tour="add"
              variant="primary"
              className={cn("w-full", collapsed && "px-0")}
              aria-label="Add books"
              onClick={() => offerDesktopImport([])}
            >
              <Upload />
              {!collapsed && "Add books"}
            </Button>
          )}
        </div>
      )}

      <nav
        className={cn("flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3", collapsed && "px-2.5")}
        aria-label={drawer ? "More" : "Main"}
      >
        {drawer && <h2 className="mb-2 px-2.5 font-serif text-2xl">More</h2>}
        {NAV.filter((n) => !drawer || !["/", "/library", "/notes", "/collections"].includes(n.to)).map((n) => (
          <NavItem
            key={n.to}
            {...n}
            collapsed={collapsed}
            count={
              n.to === "/library"
                ? counts.total
                : n.to === "/reading"
                  ? counts.reading
                  : n.to === "/favorites"
                    ? counts.favorites
                    : undefined
            }
          />
        ))}

        {drawer && (
          <div className="mt-3 border-t border-border pt-3">
            <NavItem to="/settings" label={settingsLabel} icon={Settings} collapsed={false} badge={updateAvailable} tour="settings" />
            <Link
              className="flex items-center gap-2.5 rounded-md px-2.5 text-muted"
              to="/notes?new=1"
              onClick={() => useUI.getState().setMobileNavOpen(false)}
            >
              <Plus className="size-4" /> New note
            </Link>
            <button
              className="flex min-h-12 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-muted active:bg-bg-subtle"
              onClick={sendFeedback}
            >
              <MessageSquareHeart className="size-4" /> Send feedback
            </button>
          </div>
        )}
        {!collapsed && !drawer && (
          <div className="mt-5">
            <div className="mb-1 flex items-center justify-between px-2.5">
              <span className="text-[12px] font-medium text-subtle">Collections</span>
              <Tooltip content="New collection" side="right">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6"
                  onClick={() => setNewCollection(true)}
                  aria-label="New collection"
                >
                  <Plus />
                </Button>
              </Tooltip>
            </div>
            {collections.length ? (
              <CollectionTree collections={collections} parentId={null} depth={0} />
            ) : (
              <button
                onClick={() => setNewCollection(true)}
                className="w-full rounded-md px-2.5 py-1.5 text-start text-[12px] text-subtle hover:text-muted max-md:min-h-11 max-md:active:bg-bg-subtle"
              >
                Group documents into collections…
              </button>
            )}
          </div>
        )}
      </nav>

      <div className={cn("border-t border-border p-3", collapsed && "px-2.5")}>
        {!collapsed ? (
          <div className="flex items-center gap-2.5">
            <div className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-soft font-serif text-[13px] font-medium text-accent">
              {(profileName || "My").slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">
                {profileName ? (
                  <>
                    <bdi dir="auto">{profileName}</bdi>'s Library
                  </>
                ) : (
                  "My Library"
                )}
              </div>
              <div className="flex min-w-0 items-center gap-1 text-[11px] text-subtle">
                <HardDrive className="size-3 shrink-0" />
                <bdi dir="ltr" className="flex flex-wrap gap-x-2">
                  <span className="whitespace-nowrap">{counts.total} docs</span>
                  <span className="whitespace-nowrap">{formatBytes(counts.size)}</span>
                </bdi>
              </div>
            </div>
            {!drawer && (
              <>
                <Tooltip content="Send feedback" side="top">
                  <Button variant="ghost" size="icon-sm" onClick={sendFeedback} aria-label="Send feedback">
                    <MessageSquareHeart />
                  </Button>
                </Tooltip>
                <Tooltip content={settingsLabel} side="top">
                  <Button
                    data-tour="settings"
                    variant="ghost"
                    size="icon-sm"
                    className="relative"
                    onClick={() => navigate("/settings")}
                    aria-label={settingsLabel}
                  >
                    <Settings />
                    {updateAvailable && <span aria-hidden="true" className="absolute end-1 top-1 size-1.5 rounded-full bg-accent" />}
                  </Button>
                </Tooltip>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            <Tooltip content="Send feedback" side="right">
              <button
                type="button"
                onClick={sendFeedback}
                aria-label="Send feedback"
                className="group flex h-8 items-center justify-center gap-2.5 rounded-md px-0 text-[13px] font-medium text-muted transition-colors hover:bg-bg-subtle hover:text-fg"
              >
                <MessageSquareHeart className="size-4 shrink-0 text-subtle group-hover:text-muted" />
              </button>
            </Tooltip>
            <NavItem to="/settings" label={settingsLabel} icon={Settings} collapsed badge={updateAvailable} tour="settings" />
          </div>
        )}
      </div>
      <CollectionDialog open={newCollection} onOpenChange={setNewCollection} />
    </aside>
  );
}
