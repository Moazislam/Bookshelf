import { useRef } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Folders, Highlighter, LayoutDashboard, Library, Menu } from "lucide-react";
import { useGlide } from "@/components/ui/useGlide";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";

const TABS = [
  { to: "/", label: "Home", icon: LayoutDashboard, end: true },
  { to: "/library", label: "Library", icon: Library, tour: "nav-library" },
  { to: "/collections", label: "Collections", icon: Folders },
  { to: "/notes", label: "Notes", icon: Highlighter, tour: "nav-notes" },
];

function isTabActive(pathname: string, tab: (typeof TABS)[number]) {
  return tab.end ? pathname === tab.to : pathname === tab.to || pathname.startsWith(tab.to + "/");
}

/** Phone-only floating dock: one capsule for the main destinations, and a separate island whose "More" opens the rest as a drawer. */
export function BottomNav() {
  const { pathname } = useLocation();
  const active = TABS.find((t) => isTabActive(pathname, t))?.to ?? null;
  const open = useUI((s) => s.mobileNavOpen);
  const setNavOpen = useUI((s) => s.setMobileNavOpen);

  const capsule = useRef<HTMLDivElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  useGlide(capsule, indicator, active, '[aria-current="page"]');

  const island = "pointer-events-auto rounded-full border border-border bg-surface p-1 shadow-lg";
  const item =
    "relative flex h-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-full text-center leading-tight [font-size:min(0.6875rem,3.4vw)] font-medium motion-safe:transition-[color,background-color,scale] motion-safe:active:scale-95";
  return (
    // The strip itself lets taps through to the page; only the islands take them.
    <nav
      aria-label="Main"
      className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-(--dock-space) px-[12px] pb-[calc(env(safe-area-inset-bottom,0px)+12px)] md:hidden"
    >
      <div className="mx-auto flex h-full max-w-[30rem] gap-[8px]">
        <div ref={capsule} className={cn(island, "relative grid min-w-0 flex-1 grid-cols-[1fr_1.05fr_1.5fr_1fr]")}>
          <span
            ref={indicator}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 rounded-full bg-accent-soft duration-(--motion-normal) ease-(--motion-ease)"
          />
          {TABS.map(({ to, label, icon: Icon, end, tour }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              data-tour={tour}
              className={({ isActive }) => cn(item, isActive ? "text-accent" : "text-muted active:text-fg")}
            >
              <Icon aria-hidden="true" className="size-5 shrink-0" />
              {label}
            </NavLink>
          ))}
        </div>
        <div className={cn(island, "aspect-square h-full shrink-0")}>
          <button
            type="button"
            data-tour="more"
            aria-expanded={open}
            aria-haspopup="dialog"
            className={cn(
              item,
              "w-full",
              (active === null && !/^\/assistant\/?$/.test(pathname)) || open ? "bg-accent-soft text-accent" : "text-muted active:text-fg",
            )}
            onClick={() => setNavOpen(true)}
            aria-label="More"
          >
            <Menu aria-hidden="true" className="size-5 shrink-0" />
            More
          </button>
        </div>
      </div>
    </nav>
  );
}
