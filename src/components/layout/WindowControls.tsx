import { useEffect, useState, type MouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { cn } from "@/utils";
import { isMobile, isTauri } from "@/services/api";

/** Windows only: the native title bar is turned off there (tauri.windows.conf.json), so the app draws its own buttons. */
export const ownTitleBar = () => isTauri() && !isMobile() && /Windows/.test(navigator.userAgent);

/** Spread onto a bar to make it drag the window (Windows only). "deep": its non-interactive children drag too;
 * buttons, links and inputs keep working. A double-click maximises. */
export const dragRegion = (on = true): { "data-tauri-drag-region"?: string } =>
  on && ownTitleBar() ? { "data-tauri-drag-region": "deep" } : {};

const btn =
  "flex h-full w-11.5 items-center justify-center text-muted transition-colors hover:bg-fg/10 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

/** Like the native caption buttons, a click doesn't take focus (or leave a focus ring behind). */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** Minimise, maximise/restore and close, drawn like Windows 11's caption buttons, flush with the bar's right edge. */
export function WindowControls({ className }: { className?: string }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!ownTitleBar()) return;
    const win = getCurrentWindow();
    let alive = true;
    const sync = () =>
      win
        .isMaximized()
        .then((m) => alive && setMaximized(m))
        .catch(() => {});
    sync();
    const off = win.onResized(sync);
    return () => {
      alive = false;
      off.then((f) => f()).catch(() => {});
    };
  }, []);
  if (!ownTitleBar()) return null;
  const win = getCurrentWindow();
  return (
    <div className={cn("flex self-stretch", className)}>
      <button type="button" onMouseDown={keepFocus} aria-label="Minimise" title="Minimise" className={btn} onClick={() => win.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M0 5h10" stroke="currentColor" />
        </svg>
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        aria-label={maximized ? "Restore" : "Maximise"}
        title={maximized ? "Restore" : "Maximise"}
        className={btn}
        onClick={() => win.toggleMaximize()}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
            <path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" stroke="currentColor" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
            <path d="M.5.5h9v9h-9z" stroke="currentColor" />
          </svg>
        )}
      </button>
      <button
        type="button"
        onMouseDown={keepFocus}
        aria-label="Close"
        title="Close"
        className={cn(btn, "hover:bg-[#c42b1c] hover:text-white")}
        onClick={() => win.close()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" />
        </svg>
      </button>
    </div>
  );
}

/** A thin draggable strip with the window buttons, for full-page screens that have no bar of their own. */
export function CaptionStrip() {
  if (!ownTitleBar()) return null;
  return (
    <div {...dragRegion()} className="flex h-8 shrink-0 justify-end">
      <WindowControls />
    </div>
  );
}
