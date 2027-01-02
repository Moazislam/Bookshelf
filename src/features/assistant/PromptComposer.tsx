import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, BookOpen, Library, Slash, Square } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { Picker } from "@/components/ui/Picker";
import { cn } from "@/utils";
import { SLASH_COMMANDS } from "./answer";
import type { Document } from "@/types";
import type { SlashCommand } from "./types";

/**
 * Composable auto-growing prompt composer (beUI PromptInput + Origin UI surface + 21ar/open-ui slash menu).
 * Supports Enter-to-send, Shift+Enter newlines, inline `/` slash commands with arrow navigation,
 * and embedded book/chapter scope context.
 */
export function PromptComposer({
  mode,
  value,
  onChange,
  onSubmit,
  onStop,
  busy = false,
  placeholder,
  scopeLabel,
  documents,
  selectedDocId,
  onSelectDocId,
  autoFocus = false,
}: {
  mode: "reader" | "global";
  value: string;
  onChange: (value: string) => void;
  onSubmit: (query: string) => void;
  busy?: boolean;
  onStop: () => void;
  placeholder: string;
  scopeLabel?: string;
  documents?: Document[];
  selectedDocId?: string | null;
  onSelectDocId?: (docId: string | null) => void;
  autoFocus?: boolean;
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [menu, setMenu] = useState<"open" | "closed" | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const slashPrefix = value.startsWith("/") ? value.split(/\s/, 1)[0].toLowerCase() : null;
  const typingSlash = slashPrefix !== null && !/\s/.test(value);
  const slashOpen = !busy && (menu === "open" || (menu !== "closed" && typingSlash));

  const commands = useMemo(() => {
    const allowed = SLASH_COMMANDS.filter((c) => mode === "reader" || !c.readerOnly);
    if (!typingSlash || !slashPrefix || slashPrefix === "/") return allowed;
    return allowed.filter((c) => c.command.startsWith(slashPrefix) || c.label.toLowerCase().includes(slashPrefix.slice(1)));
  }, [mode, typingSlash, slashPrefix]);

  const safeIndex = commands.length ? Math.min(activeIndex, commands.length - 1) : 0;

  useEffect(() => {
    if (slashOpen) document.getElementById(listId + "-" + safeIndex)?.scrollIntoView?.({ block: "nearest" });
  }, [slashOpen, listId, safeIndex]);

  // Auto-grow textarea between 1 and 5 lines
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [value]);

  const applyCommand = (cmd: SlashCommand) => {
    setMenu("closed");
    if (cmd.submitImmediately) {
      onChange("");
      onSubmit(cmd.command);
    } else {
      onChange(cmd.insert);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const submitNow = () => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setMenu("closed");
    onChange("");
    onSubmit(trimmed);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (slashOpen && commands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % commands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + commands.length) % commands.length);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        applyCommand(commands[safeIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenu("closed");
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitNow();
      return;
    }
    if (e.key === "Escape") {
      e.stopPropagation();
      inputRef.current?.blur();
    }
  };

  const pickerOptions = useMemo(() => {
    if (!documents) return [];
    const sorted = [...documents].sort((a, b) => {
      const aReading = a.status === "reading" ? 0 : 1;
      const bReading = b.status === "reading" ? 0 : 1;
      if (aReading !== bReading) return aReading - bReading;
      return (b.openedAt ?? b.addedAt) - (a.openedAt ?? a.addedAt);
    });
    return [{ id: "", label: "All indexed books" }, ...sorted.map((d) => ({ id: d.id, label: d.title }))];
  }, [documents]);

  const selectedTitle = useMemo(
    () => (selectedDocId ? documents?.find((d) => d.id === selectedDocId)?.title : undefined),
    [documents, selectedDocId],
  );
  const canSend = value.trim().length > 0 && !busy;

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setMenu("closed");
      }}
    >
      {slashOpen && commands.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label="Assistant commands"
          className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-border bg-surface p-1 shadow-lg animate-scale-in"
        >
          <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-subtle">Quick actions</div>
          <ul className="max-h-[min(14rem,36dvh)] overflow-y-auto">
            {commands.map((cmd, idx) => (
              <li key={cmd.command}>
                <button
                  type="button"
                  id={listId + "-" + idx}
                  role="option"
                  aria-selected={idx === safeIndex}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyCommand(cmd)}
                  className={cn(
                    "flex w-full items-start justify-between gap-3 rounded-lg px-2.5 py-1.5 text-start transition-colors max-md:min-h-11 max-md:items-center",
                    idx === safeIndex ? "bg-accent-soft text-fg" : "text-muted hover:bg-bg-subtle hover:text-fg",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-[12px] font-semibold text-fg">{cmd.label}</span>
                    <span className="block truncate text-[11px] text-muted">{cmd.description}</span>
                  </span>
                  <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-accent ring-1 ring-border">
                    {cmd.command}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-[22px] border border-border-strong bg-surface shadow-[0_4px_18px_rgba(55,36,24,0.06)] transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
        <textarea
          ref={inputRef}
          rows={1}
          dir="auto"
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => {
            setMenu(null);
            setActiveIndex(0);
            onChange(e.target.value);
          }}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          aria-label="Ask the built-in assistant"
          aria-controls={slashOpen && commands.length ? listId : undefined}
          aria-activedescendant={slashOpen && commands.length ? listId + "-" + safeIndex : undefined}
          className="block max-h-[132px] w-full resize-none bg-transparent px-4 pt-4 pb-2.5 text-sm leading-relaxed text-fg placeholder:text-subtle focus:outline-none max-md:text-base"
        />
        <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-0.5">
          <div className="flex min-w-0 items-center gap-1">
            <Tooltip content="Commands (/)" side="top">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Show commands"
                disabled={busy}
                aria-expanded={slashOpen && commands.length > 0}
                onClick={() => {
                  setMenu(slashOpen ? "closed" : "open");
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                className={cn("rounded-lg text-muted", slashOpen && "bg-accent-soft text-accent")}
              >
                <Slash />
              </Button>
            </Tooltip>

            {mode === "global" && onSelectDocId && pickerOptions.length > 0 ? (
              <Picker
                title="Scope"
                value={selectedDocId ?? ""}
                onChange={(id) => onSelectDocId(id || null)}
                options={pickerOptions}
                trigger={
                  <button
                    type="button"
                    aria-label="Book scope"
                    className="inline-flex h-8 min-w-0 max-w-48 items-center gap-1.5 rounded-lg border border-border/80 bg-surface-2 px-2 text-[12px] font-medium text-muted transition-colors hover:border-border-strong hover:text-fg max-md:min-h-9"
                  >
                    {selectedDocId ? (
                      <BookOpen className="size-3.5 shrink-0 text-accent" />
                    ) : (
                      <Library className="size-3.5 shrink-0 text-subtle" />
                    )}
                    <span className="truncate">
                      <bdi dir="auto">{selectedDocId ? (selectedTitle ?? "Book") : "All books"}</bdi>
                    </span>
                  </button>
                }
              />
            ) : scopeLabel ? (
              <span
                className="inline-flex h-7 min-w-0 max-w-44 items-center gap-1 rounded-lg bg-surface-2 px-2 text-[11px] font-medium text-muted"
                title={scopeLabel}
              >
                <BookOpen className="size-3 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">
                  <bdi dir="auto">{scopeLabel}</bdi>
                </span>
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {busy ? (
              <Button variant="primary" size="icon-sm" aria-label="Stop answering" onClick={onStop} className="size-9 rounded-full">
                <Square className="size-3.5 fill-current" />
              </Button>
            ) : (
              <Button
                variant="primary"
                size="icon-sm"
                aria-label="Send question"
                disabled={!canSend}
                onClick={submitNow}
                className="size-9 rounded-full transition-transform active:scale-90"
              >
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
