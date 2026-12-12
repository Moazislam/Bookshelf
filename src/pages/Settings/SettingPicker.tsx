import { useState } from "react";
import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { ResponsivePopover, Select } from "@/components/ui";
import { cn } from "@/utils";

interface PickerProps<T extends string | number> {
  title: string;
  options: readonly { id: T; label: string; icon?: LucideIcon }[];
  value: T;
  onChange: (value: T) => void;
  sectionNav?: boolean;
  className?: string;
}

export function SettingPicker<const T extends string | number>({ title, options, value, onChange, sectionNav, className }: PickerProps<T>) {
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.id === value);
  const Icon = selected?.icon;
  const label = selected?.label ?? String(value);

  return (
    <ResponsivePopover
      title={title}
      open={open}
      onOpenChange={setOpen}
      sheetBodyClassName="pt-2"
      desktop={sectionNav ? null : (
        <Select aria-label={title} value={value} className={className} onChange={(event) => {
          const option = options[event.currentTarget.selectedIndex];
          if (option) onChange(option.id);
        }}>
          {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </Select>
      )}
      trigger={
        <button type="button" aria-label={`${title}, ${label}`} className={cn(
          "flex min-h-12 max-w-full items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2 text-start text-base font-medium shadow-sm active:bg-bg-subtle",
          sectionNav ? "w-full" : className,
        )}>
          {Icon && <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><Icon aria-hidden className="size-[18px]" /></span>}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 text-muted" />
        </button>
      }
    >
      <div className="space-y-1">
        {options.map(({ id, label, icon: ItemIcon }) => {
          const active = value === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setOpen(false);
                if (!active) onChange(id);
              }}
              className={cn(
                "flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 py-3 text-start text-base focus-visible:outline-offset-[-2px] active:bg-bg-subtle",
                active && "bg-accent-soft font-semibold",
              )}
            >
              {ItemIcon && <ItemIcon aria-hidden className={cn("size-5 shrink-0", active ? "text-accent" : "text-muted")} />}
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
              {active && <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-accent-fg"><Check aria-hidden className="size-3.5" strokeWidth={3} /></span>}
            </button>
          );
        })}
      </div>
    </ResponsivePopover>
  );
}
