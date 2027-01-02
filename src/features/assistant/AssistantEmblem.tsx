import { cn } from "@/utils";

/**
 * Lightweight geometric emblem colored from BookShelf's `--accent` tokens.
 * Static at rest (zero GPU/battery wakeups); breathes subtly via transform/opacity only while active.
 */
export function AssistantEmblem({
  size = "md",
  busy = false,
  className,
}: {
  size?: "sm" | "md" | "lg";
  busy?: boolean;
  className?: string;
}) {
  const dims = size === "sm" ? "size-6" : size === "lg" ? "size-11" : "size-8";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-grid shrink-0 place-items-center rounded-full border border-accent/25 bg-accent-soft text-accent shadow-sm",
        dims,
        className,
      )}
    >
      <span
        className={cn(
          "pointer-events-none absolute inset-0 rounded-full border border-accent/35",
          busy && "motion-safe:animate-[assistant-pulse_900ms_var(--motion-ease)_infinite]",
        )}
      />
      <svg viewBox="0 0 24 24" className={cn(size === "sm" ? "size-3.5" : size === "lg" ? "size-5" : "size-4")} fill="none">
        <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeOpacity="0.32" strokeWidth="1.4" />
        <path d="M12 5.2c.6 3.5 3.3 6.2 6.8 6.8-3.5.6-6.2 3.3-6.8 6.8-.6-3.5-3.3-6.2-6.8-6.8 3.5-.6 6.2-3.3 6.8-6.8Z" fill="currentColor" />
      </svg>
    </span>
  );
}
