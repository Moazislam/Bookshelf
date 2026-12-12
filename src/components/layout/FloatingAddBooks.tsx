import { useLayoutEffect, useState } from "react";
import { Plus } from "lucide-react";
import { pickAndImportFiles } from "@/features/documents/importer";
import { cn } from "@/utils";

export function showFloatingAdd(phone: boolean, pathname: string, populated: boolean) {
  return phone && populated && (pathname === "/" || pathname === "/library");
}

export function FloatingAddBooks({ docked = false }: { docked?: boolean }) {
  const [compact, setCompact] = useState(false);
  const [keyboard, setKeyboard] = useState(false);

  useLayoutEffect(() => {
    const main = document.getElementById("main-scroll");
    if (!main) return;
    let last = main.scrollTop;
    const onScroll = () => {
      // Ignore tiny reversals and overscroll at either edge.
      const top = Math.max(0, Math.min(main.scrollTop, main.scrollHeight - main.clientHeight));
      if (top > 0 && Math.abs(top - last) < 8) return;
      setCompact(top > 0 && top > last);
      last = top;
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => main.removeEventListener("scroll", onScroll);
  }, []);

  useLayoutEffect(() => {
    // Android WebViews can shrink either viewport when the IME opens.
    const viewport = window.visualViewport;
    let height = window.innerHeight;
    let width = window.innerWidth;
    const update = () => {
      const editing = document.activeElement?.matches('input, textarea, [contenteditable="true"]');
      if (!editing || window.innerWidth !== width) {
        width = window.innerWidth;
        height = window.innerHeight;
      }
      const visible = viewport?.scale === 1 ? viewport.height : window.innerHeight;
      setKeyboard(Math.max(height, window.innerHeight) - visible > 80);
    };
    update();
    viewport?.addEventListener("resize", update);
    window.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
    };
  }, []);

  if (keyboard) return null;
  return (
    // Home reserves a permanent row so neither button width can cover a card.
    // The library grid keeps its overlay and end-of-list clearance.
    <div className={cn("floating-import relative shrink-0", docked ? "h-[88px] border-t border-border bg-bg" : "h-0")}>
      <button
        type="button"
        aria-label="Add books"
        data-tour="add"
        onClick={() => void pickAndImportFiles()}
        className="absolute bottom-[16px] end-[16px] z-20 flex h-[56px] items-center rounded-full bg-accent px-[16px] text-sm font-semibold text-accent-fg shadow-lg ring-1 ring-black/5 motion-safe:transition-transform motion-safe:duration-200 motion-safe:active:scale-95 active:brightness-95"
      >
        <Plus aria-hidden="true" className="size-[24px] shrink-0" />
        <span aria-hidden="true" className={cn(
          "overflow-hidden whitespace-nowrap motion-safe:transition-[max-width,opacity] motion-safe:duration-200 motion-safe:ease-(--motion-ease)",
          compact ? "max-w-0 opacity-0" : "max-w-[8em] opacity-100",
        )}>
          <span className="ps-2 pe-1">Add books</span>
        </span>
      </button>
    </div>
  );
}
