import { useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { api, errorMessage } from "@/services/api";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui";
import { useLibrary } from "@/stores/library";
import { cn, swatch, SWATCHES } from "@/utils";
import { toast } from "sonner";

export function TagChip({ name, color, onRemove, className }: { name: string; color: string; onRemove?: () => void; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-full border border-border bg-surface-2 ps-2 pe-2 text-[12px] text-fg",
        onRemove && "pe-1",
        className,
      )}
    >
      <span className="size-1.5 rounded-full" style={{ background: swatch(color) }} />
      <bdi dir="auto">{name}</bdi>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="grid size-4 place-items-center rounded-full text-subtle hover:bg-border hover:text-fg"
          aria-label={`Remove ${name}`}
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** Inline tag editor: shows selected tags and lets you add existing or new ones. */
export function TagPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const tags = useLibrary((s) => s.tags);
  const refreshTags = useLibrary((s) => s.refreshTags);
  const [input, setInput] = useState("");
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const selected = tags.filter((t) => value.includes(t.id));
  const suggestions = useMemo(() => {
    const q = input.trim().toLowerCase();
    return tags.filter((t) => !value.includes(t.id) && (!q || t.name.toLowerCase().includes(q))).slice(0, 8);
  }, [tags, value, input]);
  const exact = tags.find((t) => t.name.toLowerCase() === input.trim().toLowerCase());

  const add = async () => {
    const name = input.trim();
    if (!name) return;
    try {
      const tag = exact ?? (await api.createTag(name, Object.keys(SWATCHES)[tags.length % Object.keys(SWATCHES).length]));
      if (!value.includes(tag.id)) onChange([...value, tag.id]);
      setInput("");
      await refreshTags();
    } catch (e) {
      toast.error("Could not create tag", { description: errorMessage(e) });
    }
  };

  const showList = focused && (suggestions.length > 0 || (input.trim() && !exact));

  return (
    // The list lives in a portal so a dialog body or scroll area can't clip it, and Radix flips it when space runs out.
    <Popover open={!!showList} onOpenChange={(o) => !o && setFocused(false)}>
      <div ref={root}>
        <PopoverAnchor asChild>
          <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1.5 shadow-sm focus-within:border-accent/70 focus-within:ring-3 focus-within:ring-ring/40">
            {selected.map((t) => (
              <TagChip key={t.id} name={t.name} color={t.color} onRemove={() => onChange(value.filter((v) => v !== t.id))} />
            ))}
            <input
              dir="auto"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void add();
                } else if (e.key === "Backspace" && !input && selected.length) {
                  onChange(value.slice(0, -1));
                }
              }}
              placeholder={selected.length ? "Add tag…" : "Type to add tags…"}
              className="h-6 min-w-24 flex-1 bg-transparent text-[13px] outline-none placeholder:text-subtle"
            />
          </div>
        </PopoverAnchor>
        {showList && (
          <PopoverContent
            align="start"
            sideOffset={4}
            collisionPadding={8}
            container={root.current?.closest<HTMLElement>('[role="dialog"]')}
            className="max-h-[min(14rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) p-1"
            // Keep typing in the input; clicks on the field itself aren't "outside".
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={(e) => {
              if (e.target instanceof Node && root.current?.contains(e.target)) e.preventDefault();
            }}
          >
            {suggestions.map((t) => (
              <button
                type="button"
                key={t.id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange([...value, t.id]);
                  setInput("");
                }}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-[13px] max-md:min-h-12 max-md:rounded-xl max-md:text-base [overflow-wrap:anywhere] hover:bg-bg-subtle"
              >
                <span className="size-2 rounded-full" style={{ background: swatch(t.color) }} />
                <bdi dir="auto">{t.name}</bdi>
                <span dir="ltr" className="ms-auto text-[11px] text-subtle">
                  {t.documentCount}
                </span>
              </button>
            ))}
            {input.trim() && !exact && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void add()}
                className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-[13px] max-md:min-h-12 max-md:rounded-xl max-md:text-base [overflow-wrap:anywhere] text-accent hover:bg-bg-subtle"
              >
                <Plus className="size-3.5" />{" "}
                <span>
                  Create “<bdi dir="auto">{input.trim()}</bdi>”
                </span>
              </button>
            )}
          </PopoverContent>
        )}
      </div>
    </Popover>
  );
}
