import { createContext, useContext, useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { FileWarning } from "lucide-react";
import { Link } from "react-router-dom";
import { Button, buttonVariants, Spinner } from "@/components/ui";
import { useSettings, type ReadingTheme } from "@/stores/settings";
import { READING_LINE_LENGTHS, typographyFromSettings, type ReadingTypography } from "../typography";

export function EngineLoading({ label = "Opening document…" }: { label?: string }) {
  return (
    <div className="grid h-full place-items-center">
      <div className="flex items-center gap-3 text-[13px] text-muted">
        <Spinner /> {label}
      </div>
    </div>
  );
}

export const ReaderRetry = createContext<(() => void) | undefined>(undefined);

export function EngineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const retryEngine = useContext(ReaderRetry);
  const retry = onRetry ?? retryEngine;
  return (
    <div className="grid h-full overflow-y-auto place-items-center px-5 py-8">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 grid size-12 place-items-center rounded-xl border border-border bg-surface">
          <FileWarning className="size-5 text-danger" />
        </div>
        <h3 className="font-serif text-lg font-medium">This document could not be opened</h3>
        <p role="alert" dir="auto" className="mt-2 break-words text-sm text-muted">
          {message}
        </p>
        <p className="mt-1 text-[12px] text-subtle">
          The file may be damaged, password-protected, or moved. If it moved, choose “Locate file…” from its library menu.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Link to="/library" replace className={buttonVariants()}>
            Back to library
          </Link>
          {retry && (
            <Button variant="primary" onClick={retry}>
              Try again
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ReadingPalette {
  bg: string;
  fg: string;
  muted: string;
  link: string;
  dark: boolean;
}

/** Resolve the reading theme (auto follows the app theme). */
export function readingPalette(theme: ReadingTheme): ReadingPalette {
  if (theme === "auto") {
    const root = document.documentElement;
    const css = getComputedStyle(root);
    const v = (n: string, f: string) => css.getPropertyValue(n).trim() || f;
    const dark = root.classList.contains("dark");
    const fallback = readingPalette(dark ? "dark" : "light");
    return {
      bg: v("--bg", fallback.bg),
      fg: v("--fg", fallback.fg),
      muted: v("--fg-muted", fallback.muted),
      link: v("--accent", fallback.link),
      dark,
    };
  }
  switch (theme) {
    case "sepia":
      return { bg: "#f4ecd8", fg: "#4a3b28", muted: "#7d6b52", link: "#9a5b2b", dark: false };
    case "dark":
      return { bg: "#18181b", fg: "#dedbd4", muted: "#9a968e", link: "#e0a37f", dark: true };
    case "true-black":
      return { bg: "#000000", fg: "#e8e6e1", muted: "#9a968e", link: "#e0a37f", dark: true };
    default:
      return { bg: "#fffdf9", fg: "#24211d", muted: "#6c675f", link: "#a5502b", dark: false };
  }
}

function subscribeToAppPalette(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-palette", "data-accent"] });
  return () => observer.disconnect();
}

function appPaletteSnapshot() {
  const root = document.documentElement;
  return `${root.classList.contains("dark")}/${root.dataset.palette}/${root.dataset.accent}`;
}

export function useReadingPalette(theme: ReadingTheme) {
  const appPalette = useSyncExternalStore(subscribeToAppPalette, appPaletteSnapshot);
  return useMemo(() => readingPalette(theme), [theme, appPalette]);
}

export const FONT_STACKS: Record<ReadingTypography["font"], string> = {
  literata: "'Literata Variable', Georgia, serif",
  serif: "'Source Serif 4 Variable', Georgia, 'Times New Roman', serif",
  sans: "'Inter Variable', 'Segoe UI', system-ui, sans-serif",
  publisher: "",
};

export const ReadingTypographyContext = createContext<ReadingTypography | null>(null);

export function useGlobalTypography() {
  const values = useSettings((s) => s.values);
  return useMemo(() => typographyFromSettings(values), [values]);
}

export function useTypography() {
  const book = useContext(ReadingTypographyContext);
  const defaults = useGlobalTypography();
  return book ?? defaults;
}

export function readingTextStyle(typography: ReadingTypography) {
  return {
    fontFamily: FONT_STACKS[typography.font] || undefined,
    fontSize: (18 * typography.fontSize) / 100,
    lineHeight: typography.lineHeight,
    textAlign: typography.align,
    maxWidth: `${READING_LINE_LENGTHS[typography.width]}ch`,
  } satisfies CSSProperties;
}
