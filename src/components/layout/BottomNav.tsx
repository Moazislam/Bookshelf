import { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { Folders, Highlighter, LayoutDashboard, Library, Menu, Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { pickAndImportFiles } from "@/features/documents/importer";
import { useUI } from "@/stores/ui";
import { cn } from "@/utils";

const TABS = [
  { to: "/", label: "Home", icon: LayoutDashboard, end: true },
  { to: "/library", label: "Library", icon: Library, tour: "nav-library" },
  { to: "/collections", label: "Collections", icon: Folders },
  { to: "/notes", label: "Notes", icon: Highlighter, tour: "nav-notes" },
];

/** Phone-only tab bar for the main destinations; "More" opens the full sidebar as a drawer. */
export function BottomNav() {
  const setNavOpen = useUI((s) => s.setMobileNavOpen);
  const item = "flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium active:bg-bg-subtle";
  return (
    <nav className="flex shrink-0 border-t border-border bg-bg/95 pb-safe-b backdrop-blur md:hidden" aria-label="Main">
      {TABS.map(({ to, label, icon: Icon, end, tour }) => (
        <NavLink key={to} to={to} end={end} data-tour={tour} className={({ isActive }) => cn(item, isActive ? "text-accent" : "text-muted")}>
          <Icon className="size-5" />
          {label}
        </NavLink>
      ))}
      <button data-tour="more" className={cn(item, "text-muted")} onClick={() => setNavOpen(true)} aria-label="More">
        <Menu className="size-5" />
        More
      </button>
    </nav>
  );
}

export function AddBooksButton() {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const parent = document.getElementById("main-scroll");
    if (!parent) return;
    let anchor = parent.scrollTop;
    const onScroll = () => {
      const top = Math.max(0, parent.scrollTop);
      if (top <= 8 || Math.abs(top - anchor) >= 12) {
        setHidden(top > 8 && top > anchor);
        anchor = top;
      }
    };
    parent.addEventListener("scroll", onScroll, { passive: true });
    return () => parent.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <Button
      variant="primary"
      size="lg"
      data-tour="add"
      tabIndex={hidden ? -1 : undefined}
      aria-hidden={hidden || undefined}
      className={cn(
        "fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] right-[max(1rem,env(safe-area-inset-right,0px))] z-20 h-12 rounded-full px-4 shadow-lg motion-safe:transition-[translate,opacity] md:hidden",
        hidden && "pointer-events-none translate-y-2 opacity-0",
      )}
      onClick={() => void pickAndImportFiles()}
    >
      <Plus /> Add books
    </Button>
  );
}
