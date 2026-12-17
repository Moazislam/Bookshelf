import { useState, type ReactElement } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { BackPriority } from "@/hooks/useBackHandler";
import { isAndroidApp } from "@/services/androidSystem";
import { cn } from "@/utils";
import {
  ChoiceMark,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Input,
  sheetChoiceRow,
} from "./index";
import { Sheet, usePhoneLayout } from "./Sheet";

interface Option<T> {
  id: T;
  label: string;
  icon?: LucideIcon;
  depth?: number;
  checked?: boolean;
  danger?: boolean;
}

interface PickerProps<T extends string | number> {
  title: string;
  options: readonly Option<T>[];
  value?: T;
  onChange: (value: T) => void;
  trigger?: ReactElement;
  sectionNav?: boolean;
  disabled?: boolean;
  emptyLabel?: string;
  className?: string;
}

/** One selected value, independently checked options, or one-shot actions with a custom trigger. */
export function Picker<const T extends string | number>({
  title,
  options,
  value,
  onChange,
  trigger,
  sectionNav,
  disabled,
  emptyLabel = "No options",
  className,
}: PickerProps<T>) {
  const phone = usePhoneLayout();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  if (sectionNav && !phone) return null;
  const sheet = phone || isAndroidApp();
  const selected = options.find((option) => option.id === value);
  const Icon = selected?.icon;
  const label = selected?.label ?? title;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const choose = (option: Option<T>) => {
    if (option.checked === undefined) changeOpen(false);
    if (option.id !== value) onChange(option.id);
  };
  const control = trigger ?? (
    <button
      type="button"
      disabled={disabled || !options.length}
      aria-label={`${title}, ${label}`}
      className={cn(
        "flex min-w-0 max-w-full items-center border border-border bg-surface text-start font-medium shadow-sm active:bg-bg-subtle disabled:opacity-50",
        sheet ? "min-h-12 gap-3 rounded-xl px-3 py-2 text-base" : "h-8.5 gap-2 rounded-lg px-2.5 text-[13px] hover:border-border-strong",
        sectionNav ? "w-full" : className,
      )}
    >
      {Icon && (
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
          <Icon aria-hidden className="size-[18px]" />
        </span>
      )}
      <span className={cn("min-w-0 flex-1", sectionNav ? "[overflow-wrap:anywhere]" : "truncate")}>
        <bdi>{label}</bdi>
      </span>
      <ChevronDown aria-hidden className="size-4 shrink-0 text-muted" />
    </button>
  );
  const checked = (option: Option<T>) => option.checked ?? (value === undefined ? undefined : option.id === value);
  const content = (option: Option<T>) => {
    const ItemIcon = option.icon;
    return (
      <>
        {ItemIcon && (
          <ItemIcon
            aria-hidden
            className={cn("size-5 shrink-0", option.danger ? "text-danger" : checked(option) ? "text-accent" : "text-muted")}
          />
        )}
        <span
          className="min-w-0 flex-1 [overflow-wrap:anywhere]"
          style={option.depth ? { paddingInlineStart: Math.min(6, option.depth) * 12 } : undefined}
        >
          <bdi>{option.label}</bdi>
        </span>
      </>
    );
  };

  if (!sheet)
    return (
      <DropdownMenu open={open} onOpenChange={changeOpen}>
        <DropdownMenuTrigger asChild>{control}</DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label={title}
          className="min-w-[min(18rem,max(12rem,var(--radix-dropdown-menu-trigger-width)))] max-w-[min(24rem,90vw)]"
        >
          <DropdownMenuLabel>{title}</DropdownMenuLabel>
          {open &&
            options.map((option) =>
              checked(option) === undefined ? (
                <DropdownMenuItem key={option.id} textValue={option.label} danger={option.danger} onSelect={() => choose(option)}>
                  {content(option)}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuCheckboxItem
                  key={option.id}
                  textValue={option.label}
                  checked={checked(option)}
                  onSelect={(event) => {
                    if (option.checked !== undefined) event.preventDefault();
                    choose(option);
                  }}
                >
                  {content(option)}
                </DropdownMenuCheckboxItem>
              ),
            )}
          {!options.length && <DropdownMenuItem disabled>{emptyLabel}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  const searchable = options.length > 12;
  const needle = searchable && query.trim().toLocaleLowerCase();
  const visible = needle ? options.filter((o) => o.label.toLocaleLowerCase().includes(needle)) : options;
  return (
    <Sheet
      title={title}
      trigger={control}
      open={open}
      onOpenChange={changeOpen}
      backPriority={BackPriority.selection + 1}
      bodyClassName="pt-2"
      className={cn("mx-auto max-w-xl", searchable && "h-[85dvh]")}
    >
      {open && (
        <div className="space-y-1">
          {searchable && (
            <div className="sticky top-0 z-10 bg-surface px-1 pb-2 pt-1">
              <Input
                type="search"
                aria-label={`Search ${title}`}
                placeholder="Search options…"
                dir="auto"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault();
                }}
              />
            </div>
          )}
          {visible.map((option) => (
            <button
              type="button"
              key={option.id}
              aria-pressed={checked(option)}
              onClick={() => choose(option)}
              className={cn(sheetChoiceRow, option.danger && "text-danger")}
            >
              {content(option)}
              {checked(option) && <ChoiceMark />}
            </button>
          ))}
          {!visible.length && (
            <p role="status" className="px-3 py-4 text-sm text-muted">
              {needle ? "No matches" : emptyLabel}
            </p>
          )}
        </div>
      )}
    </Sheet>
  );
}
