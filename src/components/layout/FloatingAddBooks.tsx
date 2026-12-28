import { useLayoutEffect, useState } from "react";
import { Plus } from "lucide-react";
import { pickAndImportFiles } from "@/features/documents/importer";
import { cn } from "@/utils";

export function showFloatingAdd(phone: boolean, pathname: string, populated: boolean) {
  return phone && populated && (pathname === "/" || pathname === "/library");
}

export function FloatingAddBooks() {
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
      const visible = viewport && Math.abs(viewport.scale - 1) <= 0.01 ? viewport.height : window.innerHeight;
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
    <div className="floating-import relative h-0 shrink-0">
      <button
        type="button"
        aria-label="Add books"
        data-tour="add"
        onClick={() => void pickAndImportFiles()}
        className="absolute bottom-[calc(var(--dock-space)+16px)] end-[16px] z-20 flex h-[56px] items-center rounded-full bg-accent px-[16px] text-sm font-medium text-accent-fg shadow-lg motion-safe:transition-transform motion-safe:active:scale-95 active:brightness-95"
      >
        <Plus aria-hidden="true" className="size-[24px] shrink-0" />
        <span
          aria-hidden="true"
          className={cn(
            // The narrowest phones have no room for the words beside the page's own controls.
            "grid whitespace-nowrap max-[359px]:hidden motion-safe:transition-[grid-template-columns,opacity]",
            compact ? "grid-cols-[0fr] opacity-0" : "grid-cols-[1fr] opacity-100",
          )}
        >
          <span className="min-w-0 overflow-hidden">
            <span className="ps-2 pe-1">Add books</span>
          </span>
        </span>
      </button>
    </div>
  );
}
