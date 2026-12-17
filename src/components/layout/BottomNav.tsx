import { NavLink, useLocation } from "react-router-dom";
import { Folders, Highlighter, LayoutDashboard, Library, Menu } from "lucide-react";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";

const TABS = [
  { to: "/", label: "Home", icon: LayoutDashboard, end: true },
  { to: "/library", label: "Library", icon: Library, tour: "nav-library" },
  { to: "/collections", label: "Collections", icon: Folders },
  { to: "/notes", label: "Notes", icon: Highlighter, tour: "nav-notes" },
];

/** Phone-only tab bar for the main destinations; "More" opens secondary destinations as a drawer. */
export function BottomNav() {
  const { pathname } = useLocation();
  const secondary = !TABS.some((t) => pathname === t.to || pathname.startsWith(t.to + "/"));
  const open = useUI((s) => s.mobileNavOpen);
  const setNavOpen = useUI((s) => s.setMobileNavOpen);
  const item =
    "flex min-h-16 min-w-0 px-0.5 text-center [overflow-wrap:anywhere] flex-col items-center justify-center gap-1 [font-size:min(0.6875rem,3.4vw)] font-medium motion-safe:transition-colors active:bg-bg-subtle";
  return (
    <nav className="grid grid-cols-[1fr_1.15fr_1.65fr_1fr_1fr] shrink-0 border-t border-border bg-bg pb-safe-b md:hidden" aria-label="Main">
      {TABS.map(({ to, label, icon: Icon, end, tour }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          data-tour={tour}
          className={({ isActive }) => cn(item, isActive ? "text-accent [&_span]:bg-accent-soft" : "text-muted")}
        >
          <span className="grid h-7 w-14 max-w-full place-items-center rounded-full motion-safe:transition-colors">
            <Icon className="size-5" />
          </span>
          {label}
        </NavLink>
      ))}
      <button
        data-tour="more"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(item, secondary || open ? "text-accent [&_span]:bg-accent-soft" : "text-muted")}
        onClick={() => setNavOpen(true)}
        aria-label="More"
      >
        <span className="grid h-7 w-14 max-w-full place-items-center rounded-full motion-safe:transition-colors">
          <Menu className="size-5" />
        </span>
        More
      </button>
    </nav>
  );
}
