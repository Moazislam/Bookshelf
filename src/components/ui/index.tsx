/* shadcn/ui-style primitives built on Radix, themed with our design tokens. */
import { useGlide } from "./useGlide";
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as DropdownPrimitive from "@radix-ui/react-dropdown-menu";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import * as ContextPrimitive from "@radix-ui/react-context-menu";
import { cva, type VariantProps } from "class-variance-authority";
import { Check, ChevronDown, ChevronRight, Minus, Plus, X } from "lucide-react";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { useSettings } from "@/stores/settings";
import { cn } from "@/utils";
import { overlayMotion, surfaceMotion } from "./motion";
import { isAndroidApp } from "@/services/androidSystem";
import { Sheet, usePhoneLayout } from "./Sheet";
import { overlayClass } from "./overlay";

export { overlayClass };
import { stepValue } from "./stepValue";
import { useOverlayBounds } from "./useOverlayBounds";
import { cssMs } from "@/utils/motion";

// Button ------------------------------------------------------------------------

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium transition-[background,color,box-shadow,opacity] duration-150 max-md:active:brightness-90 max-md:motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-45 [&_svg]:shrink-0 select-none",
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-fg shadow-sm hover:brightness-[1.06] active:brightness-95",
        secondary: "bg-surface text-fg border border-border shadow-sm hover:bg-surface-2 hover:border-border-strong",
        ghost: "text-muted hover:text-fg hover:bg-bg-subtle",
        subtle: "bg-bg-subtle text-fg hover:bg-border/60",
        danger: "bg-danger text-white shadow-sm hover:brightness-110",
        link: "text-accent underline-offset-4 hover:underline px-0",
      },
      size: {
        sm: "h-7 max-md:min-h-11 px-2.5 text-[13px] [&_svg]:size-3.5",
        md: "h-8.5 max-md:min-h-11 px-3.5 text-[13px] [&_svg]:size-4",
        lg: "h-10 max-md:min-h-12 px-5 text-sm [&_svg]:size-4",
        icon: "size-8 max-md:size-11 [&_svg]:size-4",
        "icon-sm": "size-7 max-md:size-11 [&_svg]:size-3.5",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, type = "button", ...props }, ref) => (
  <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
));
Button.displayName = "Button";

// Inputs ------------------------------------------------------------------------

export const fieldBase =
  "w-full max-md:min-h-11 max-md:text-base rounded-md border border-border bg-surface px-3 text-[13px] text-fg placeholder:text-subtle shadow-sm transition-colors focus:outline-none focus:border-accent focus:ring-3 focus:ring-ring/40 disabled:opacity-50";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...props }, ref) => (
  <input ref={ref} className={cn(fieldBase, "h-8.5", className)} {...props} />
));
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn(fieldBase, "py-2 min-h-20 resize-y leading-relaxed", className)} {...props} />
  ),
);
Textarea.displayName = "Textarea";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-[12px] font-medium text-muted", className)} {...props} />;
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label>{label}</Label>
      {children}
      {hint && <p className="text-[12px] text-subtle">{hint}</p>}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "group/switch relative max-md:after:absolute max-md:after:size-[44px] max-md:after:left-1/2 max-md:after:top-1/2 max-md:after:-translate-1/2 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50",
        checked ? "bg-accent" : "bg-switch-off",
      )}
    >
      <span
        className={cn(
          "absolute start-0.5 size-4 rounded-full bg-white shadow transition-[translate,width] duration-(--motion-fast) ease-(--motion-ease) group-enabled/switch:group-active/switch:w-5",
          checked &&
            "translate-x-4 group-enabled/switch:group-active/switch:translate-x-3 rtl:-translate-x-4 rtl:group-enabled/switch:group-active/switch:-translate-x-3",
        )}
      />
    </button>
  );
}

const ringFocus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Disclosure({
  title,
  defaultOpen = false,
  open,
  onOpenChange,
  className,
  headerClassName,
  children,
}: {
  title: React.ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  headerClassName?: string;
  children: React.ReactNode;
}) {
  const [local, setLocal] = React.useState(defaultOpen);
  const expanded = open ?? local;
  const [mounted, setMounted] = React.useState(expanded);
  const [settled, setSettled] = React.useState(expanded);
  const panel = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (expanded) setMounted(true);
    else setSettled(false);
    const duration = getComputedStyle(panel.current!).transitionDuration;
    const timer = window.setTimeout(() => {
      setMounted(expanded);
      setSettled(expanded);
    }, cssMs(duration));
    return () => window.clearTimeout(timer);
  }, [expanded]);
  const id = React.useId();
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => {
          if (open === undefined) setLocal(!expanded);
          onOpenChange?.(!expanded);
        }}
        className={cn(
          "flex w-full items-center justify-between gap-2 rounded-md text-start text-[13px] font-medium max-md:min-h-11",
          ringFocus,
          headerClassName,
        )}
      >
        <span className="min-w-0">{title}</span>
        <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted motion-safe:transition-transform", expanded && "rotate-180")} />
      </button>
      <div
        ref={panel}
        id={id}
        inert={!expanded}
        aria-hidden={!expanded}
        className={cn(
          "grid grid-cols-1 transition-[grid-template-rows] duration-(--motion-normal) ease-(--motion-ease)",
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className={cn("min-h-0 min-w-0", (!expanded || !settled) && "overflow-hidden")}>{(expanded || mounted) && children}</div>
      </div>
    </div>
  );
}

export const Checkbox = React.forwardRef<
  HTMLInputElement,
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> & { label?: React.ReactNode }
>(({ className, label, disabled, ...props }, ref) => {
  const box = (
    <span className={cn("relative inline-grid size-4 shrink-0 place-items-center", !label && className)}>
      <input
        ref={ref}
        type="checkbox"
        disabled={disabled}
        className="peer absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
        {...props}
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none grid size-4 place-items-center rounded-[4px] border border-border-strong bg-surface text-accent-fg transition-colors peer-checked:border-accent peer-checked:bg-accent peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50 [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100 [&_path]:[stroke-dashoffset:1] peer-checked:[&_path]:[stroke-dashoffset:0] peer-checked:[&_path]:transition-[stroke-dashoffset] peer-checked:[&_path]:duration-(--motion-fast) peer-checked:[&_path]:ease-(--motion-ease)",
        )}
      >
        <svg
          className="size-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path pathLength="1" strokeDasharray="1" d="M4 12 10 18 20 6" />
        </svg>
      </span>
    </span>
  );
  if (!label) return box;
  return (
    <label className={cn("flex items-center gap-2 text-[13px] max-md:min-h-11", disabled && "opacity-60", className)}>
      {box}
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </label>
  );
});
Checkbox.displayName = "Checkbox";

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  className,
  label,
  steps = false,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  className?: string;
  label?: string;
  /** Add buttons that move one step, for precise changes on touch screens. */
  steps?: boolean;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  const track = (
    <input
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cn(
        "h-1.5 w-full cursor-pointer appearance-none rounded-full accent-[var(--accent)] rtl:[--slider-direction:to_left]",
        steps ? "min-w-0 flex-1" : className,
      )}
      style={{ background: `linear-gradient(var(--slider-direction, to right), var(--accent) ${pct}%, var(--border) ${pct}%)` }}
    />
  );
  if (!steps) return track;
  const stepButton = (by: 1 | -1, atEnd: boolean) => (
    <Button
      size="icon-sm"
      className="shrink-0 aria-disabled:opacity-45"
      aria-label={`${by < 0 ? "Decrease" : "Increase"} ${label?.toLowerCase() ?? "value"}`}
      // Not `disabled`: that would drop keyboard focus when the last step is reached.
      aria-disabled={atEnd}
      onClick={() => !atEnd && onChange(stepValue(value, by, { min, max, step }))}
    >
      {by < 0 ? <Minus /> : <Plus />}
    </Button>
  );
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      {stepButton(-1, value <= min)}
      {track}
      {stepButton(1, value >= max)}
    </div>
  );
}

// Display -----------------------------------------------------------------------

export function Badge({
  className,
  tone = "neutral",
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: "neutral" | "accent" | "success" | "warning" | "danger" }) {
  const tones = {
    neutral: "bg-bg-subtle text-muted border-border",
    accent: "bg-accent-soft text-accent border-accent/20",
    success: "bg-success/10 text-success border-success/20",
    warning: "bg-warning/10 text-warning border-warning/25",
    danger: "bg-danger/10 text-danger border-danger/20",
  };
  return (
    <span
      className={cn("inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-px text-[11px] font-medium", tones[tone], className)}
      {...props}
    />
  );
}

export function Progress({ value, className, tone = "accent" }: { value: number; className?: string; tone?: "accent" | "success" }) {
  return (
    <div
      className={cn("h-1 w-full overflow-hidden rounded-full bg-border/70", className)}
      role="progressbar"
      aria-valuenow={Math.round(value * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          "h-full w-full origin-left transition-transform duration-(--motion-normal) rtl:origin-right",
          tone === "success" ? "bg-success" : "bg-accent",
        )}
        style={{ transform: `scaleX(${Math.max(0, Math.min(1, value))})` }}
      />
    </div>
  );
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      dir="ltr"
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-surface-2 px-1 font-sans text-[11px] font-medium text-muted shadow-sm",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-md bg-border/60", className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn("inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70", className)}
      aria-label="Loading"
    />
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-16 text-center animate-fade-in", className)}>
      <div className="mb-4 grid size-12 place-items-center rounded-xl border border-border bg-surface shadow-sm">
        <Icon className="size-5 text-muted" />
      </div>
      <h3 className="font-serif text-[19px] font-medium">{title}</h3>
      {description && <p className="mt-1.5 max-w-sm text-[13px] text-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Separator({ className, vertical }: { className?: string; vertical?: boolean }) {
  return <div className={cn(vertical ? "w-px self-stretch bg-border" : "h-px w-full bg-border", className)} />;
}

export function SegmentedControl<T extends string>({
  groupLabel,
  value,
  onChange,
  options,
  className,
  size = "md",
}: {
  groupLabel?: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode; title?: string }[];
  className?: string;
  size?: "sm" | "md";
}) {
  const container = React.useRef<HTMLDivElement>(null);
  const indicator = React.useRef<HTMLSpanElement>(null);
  useGlide(container, indicator, value, 'button[aria-checked="true"]');
  const changeWithKey = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const group = event.currentTarget.parentElement;
    if (!group || event.altKey || event.metaKey || event.ctrlKey) return;
    const forward = getComputedStyle(group).direction === "rtl" ? -1 : 1;
    const steps: Record<string, number> = {
      ArrowLeft: -forward,
      ArrowRight: forward,
      ArrowUp: -1,
      ArrowDown: 1,
      Home: -index,
      End: options.length - 1 - index,
    };
    if (!Object.hasOwn(steps, event.key)) return;
    event.preventDefault();
    const next = (index + steps[event.key] + options.length) % options.length;
    onChange(options[next].value);
    group.querySelectorAll<HTMLButtonElement>(":scope > button")[next]?.focus();
  };
  return (
    <div
      ref={container}
      className={cn("relative inline-flex rounded-md border border-border bg-bg-subtle p-0.5", className)}
      role="radiogroup"
      aria-label={groupLabel}
    >
      <span
        ref={indicator}
        aria-hidden
        className="pointer-events-none absolute left-0 top-0 rounded-[5px] bg-surface shadow-sm duration-(--motion-normal) ease-(--motion-ease)"
      />
      {options.map((o, index) => (
        <button
          key={o.value}
          type="button"
          tabIndex={o.value === value ? 0 : -1}
          onKeyDown={(event) => changeWithKey(event, index)}
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "relative inline-flex items-center justify-center gap-1.5 rounded-[5px] font-medium transition-[color,background-color,border-color,transform] active:scale-[0.98] [&_svg]:size-3.5",
            size === "sm" ? "h-6 px-2 text-[12px]" : "h-7 px-2.5 text-[13px]",
            "max-md:min-h-11 max-md:min-w-11 max-md:motion-reduce:transition-none",
            value === o.value ? "text-fg" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// Dialog ------------------------------------------------------------------------

type DialogState = { open: boolean; onOpenChange: (next: boolean) => void };
const MobileDialog = React.createContext<DialogState | null>(null);

export function Dialog({ children, ...state }: DialogState & { children: React.ReactNode }) {
  const phone = usePhoneLayout();
  if (phone || isAndroidApp()) return <MobileDialog.Provider value={state}>{children}</MobileDialog.Provider>;
  return <DialogPrimitive.Root {...state}>{children}</DialogPrimitive.Root>;
}
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  className,
  bodyClassName,
  children,
  title,
  description,
  scrollDescription,
  wide,
  footer,
  style,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
  title: string;
  description?: string;
  scrollDescription?: boolean;
  bodyClassName?: string;
  wide?: boolean;
  footer?: React.ReactNode;
}) {
  const mobile = React.useContext(MobileDialog);
  const bounds = useOverlayBounds("dialog", !mobile);
  if (mobile)
    return (
      <Sheet
        {...mobile}
        title={title}
        description={description}
        footer={footer}
        className={cn("mx-auto", wide ? "max-w-2xl" : "max-w-xl", className)}
        bodyClassName={cn("pt-2", bodyClassName)}
        onInteractOutside={props.onInteractOutside}
        onEscapeKeyDown={props.onEscapeKeyDown}
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        {children}
      </Sheet>
    );
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={cn(overlayClass, overlayMotion)} />
      <DialogPrimitive.Content
        style={{ ...style, ...bounds }}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 flex max-h-[85dvh] max-md:max-h-[calc(100dvh-2rem)] max-md:w-[calc(100vw-24px)] w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-border bg-surface shadow-lg focus:outline-none",
          surfaceMotion,
          wide ? "max-w-2xl" : "max-w-md",
          className,
        )}
        {...props}
      >
        <div className="flex items-start justify-between gap-4 px-5 pt-5 max-md:pt-3 [@media(max-height:420px)]:pt-1">
          <div>
            <DialogPrimitive.Title className="font-serif text-[19px] font-medium">{title}</DialogPrimitive.Title>
            {description && scrollDescription ? null : description ? (
              <DialogPrimitive.Description className="mt-1 text-[13px] text-muted [@media(max-height:420px)]:sr-only">
                {description}
              </DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close" className="-me-1.5 -mt-1">
              <X />
            </Button>
          </DialogPrimitive.Close>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-4", bodyClassName)}>
          {description && scrollDescription && (
            <DialogPrimitive.Description className="mb-4 text-[13px] text-muted [overflow-wrap:anywhere]">
              {description}
            </DialogPrimitive.Description>
          )}
          {children}
        </div>
        {footer && <div className="shrink-0 border-t border-border px-4 py-3">{footer}</div>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogFooter({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn("mt-5 flex flex-wrap justify-end gap-2", className)}>{children}</div>;
}

// Menus -------------------------------------------------------------------------

export const sheetChoiceRow =
  "flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 py-3 text-start text-base [overflow-wrap:anywhere] focus-visible:outline-offset-[-2px] active:bg-bg-subtle aria-pressed:bg-accent-soft aria-pressed:font-semibold";

export function ChoiceMark() {
  return (
    <span aria-hidden className="ms-auto grid size-5 shrink-0 place-items-center rounded-full bg-accent text-accent-fg">
      <Check className="size-3.5! text-accent-fg!" strokeWidth={3} />
    </span>
  );
}

const menuContent = cn(
  "z-50 min-w-[180px] overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-1.5 text-[13px] shadow-lg",
  // Short windows (landscape phones, split screen, open keyboard): never taller than the room Radix found.
  "max-h-[min(var(--radix-dropdown-menu-content-available-height,100dvh),var(--radix-context-menu-content-available-height,100dvh))]",
  "origin-[var(--radix-dropdown-menu-content-transform-origin,var(--radix-context-menu-content-transform-origin,center))]",
  surfaceMotion,
);
const menuItem =
  "relative flex min-h-9 cursor-default select-none items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-fg [overflow-wrap:anywhere] outline-none data-[highlighted]:bg-bg-subtle data-[state=checked]:bg-accent-soft data-[state=checked]:font-semibold data-[state=checked]:data-[highlighted]:ring-1 data-[state=checked]:data-[highlighted]:ring-inset data-[state=checked]:data-[highlighted]:ring-accent/60 data-[disabled]:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted max-md:min-h-12 max-md:active:bg-bg-subtle";

export function DropdownMenu(props: React.ComponentProps<typeof DropdownPrimitive.Root>) {
  const direction = useSettings((s) => s.direction);
  return <DropdownPrimitive.Root dir={direction} {...props} />;
}
export const DropdownMenuTrigger = DropdownPrimitive.Trigger;
export const DropdownMenuSub = DropdownPrimitive.Sub;

export function DropdownMenuContent({
  className,
  align = "end",
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.Content>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.Content align={align} sideOffset={6} className={cn(menuContent, className)} {...props} />
    </DropdownPrimitive.Portal>
  );
}
export function DropdownMenuItem({
  className,
  danger,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.Item> & { danger?: boolean }) {
  return <DropdownPrimitive.Item className={cn(menuItem, danger && "text-danger [&_svg]:text-danger", className)} {...props} />;
}
export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.CheckboxItem>) {
  return (
    <DropdownPrimitive.CheckboxItem className={cn(menuItem, "pe-9", className)} {...props}>
      {children}
      <DropdownPrimitive.ItemIndicator className="absolute end-2">
        <ChoiceMark />
      </DropdownPrimitive.ItemIndicator>
    </DropdownPrimitive.CheckboxItem>
  );
}
export function DropdownMenuLabel({ className, ...props }: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.Label>) {
  return <DropdownPrimitive.Label className={cn("px-2 pb-1 pt-2 text-[12px] font-medium text-subtle", className)} {...props} />;
}
export function DropdownMenuSeparator() {
  return <DropdownPrimitive.Separator className="my-1 h-px bg-border" />;
}
export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.SubTrigger>) {
  return (
    <DropdownPrimitive.SubTrigger className={cn(menuItem, "data-[state=open]:bg-bg-subtle", className)} {...props}>
      {children}
      <ChevronRight className="ms-auto size-3.5! rtl:-scale-x-100" />
    </DropdownPrimitive.SubTrigger>
  );
}
export function DropdownMenuSubContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof DropdownPrimitive.SubContent>) {
  return (
    <DropdownPrimitive.Portal>
      <DropdownPrimitive.SubContent sideOffset={4} className={cn(menuContent, "max-h-80 overflow-y-auto", className)} {...props} />
    </DropdownPrimitive.Portal>
  );
}

export function ContextMenu(props: React.ComponentProps<typeof ContextPrimitive.Root>) {
  const direction = useSettings((s) => s.direction);
  return <ContextPrimitive.Root dir={direction} {...props} />;
}
export const ContextMenuTrigger = ContextPrimitive.Trigger;
export const ContextMenuSub = ContextPrimitive.Sub;
export function ContextMenuContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof ContextPrimitive.Content>) {
  const rtl = useSettings((s) => s.direction === "rtl");
  return (
    <ContextPrimitive.Portal>
      <ContextPrimitive.Content side={rtl ? "left" : "right"} className={cn(menuContent, className)} {...props} />
    </ContextPrimitive.Portal>
  );
}
export function ContextMenuItem({
  className,
  danger,
  ...props
}: React.ComponentPropsWithoutRef<typeof ContextPrimitive.Item> & { danger?: boolean }) {
  return <ContextPrimitive.Item className={cn(menuItem, danger && "text-danger [&_svg]:text-danger", className)} {...props} />;
}
export function ContextMenuSeparator() {
  return <ContextPrimitive.Separator className="my-1 h-px bg-border" />;
}
export function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof ContextPrimitive.SubTrigger>) {
  return (
    <ContextPrimitive.SubTrigger className={cn(menuItem, "data-[state=open]:bg-bg-subtle", className)} {...props}>
      {children}
      <ChevronRight className="ms-auto size-3.5! rtl:-scale-x-100" />
    </ContextPrimitive.SubTrigger>
  );
}
export function ContextMenuSubContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof ContextPrimitive.SubContent>) {
  return (
    <ContextPrimitive.Portal>
      <ContextPrimitive.SubContent className={cn(menuContent, "max-h-80 overflow-y-auto", className)} {...props} />
    </ContextPrimitive.Portal>
  );
}
export function ContextMenuCheckboxItem({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof ContextPrimitive.CheckboxItem>) {
  return (
    <ContextPrimitive.CheckboxItem className={cn(menuItem, "pe-9", className)} {...props}>
      {children}
      <ContextPrimitive.ItemIndicator className="absolute end-2">
        <ChoiceMark />
      </ContextPrimitive.ItemIndicator>
    </ContextPrimitive.CheckboxItem>
  );
}

// Popover & tooltip ---------------------------------------------------------------

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;

function mirrorSide(side: React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>["side"], rtl: boolean) {
  if (rtl && side === "left") return "right";
  if (rtl && side === "right") return "left";
  return side;
}

/** `container` portals into an open dialog, which a modal dialog needs so its scroll lock doesn't swallow wheel/touch scrolling in the popover. */
export function PopoverContent({
  className,
  align = "center",
  side,
  sideOffset = 6,
  container,
  ...props
}: React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & { container?: HTMLElement | null }) {
  const direction = useSettings((s) => s.direction);
  return (
    <PopoverPrimitive.Portal container={container ?? undefined}>
      <PopoverPrimitive.Content
        dir={direction}
        align={align}
        side={mirrorSide(side, direction === "rtl")}
        sideOffset={sideOffset}
        className={cn(
          "z-50 max-h-(--radix-popover-content-available-height) origin-(--radix-popover-content-transform-origin) overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-3 shadow-lg focus:outline-none",
          surfaceMotion,
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

interface ResponsivePopoverProps extends Pick<
  React.ComponentPropsWithoutRef<typeof PopoverContent>,
  "align" | "side" | "sideOffset" | "className"
> {
  title: string;
  trigger: React.ReactElement;
  children: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  desktop?: React.ReactNode;
  sheetClassName?: string;
  sheetBodyClassName?: string;
}

export function ResponsivePopover({
  title,
  trigger,
  children,
  open,
  onOpenChange,
  desktop,
  sheetClassName,
  sheetBodyClassName,
  ...contentProps
}: ResponsivePopoverProps) {
  const phone = usePhoneLayout();
  const [localOpen, setLocalOpen] = React.useState(false);
  const expanded = open ?? localOpen;
  const changeOpen = (next: boolean) => {
    if (open === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  };
  useBackHandler(!phone && desktop === undefined && expanded, () => changeOpen(false), BackPriority.overlay);
  if (phone) {
    return (
      <Sheet
        open={expanded}
        onOpenChange={changeOpen}
        title={title}
        trigger={trigger}
        className={sheetClassName}
        bodyClassName={sheetBodyClassName}
      >
        {children}
      </Sheet>
    );
  }
  if (desktop !== undefined) return desktop;
  return (
    <Popover open={expanded} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent data-back-managed="" {...contentProps}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

export const TooltipProvider = TooltipPrimitive.Provider;
export function Tooltip({
  content,
  children,
  side = "bottom",
  shortcut,
}: {
  content: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  shortcut?: string;
}) {
  const direction = useSettings((s) => s.direction);
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          dir={direction}
          side={mirrorSide(side, direction === "rtl")}
          sideOffset={6}
          className="z-[60] flex items-center gap-2 rounded-md bg-fg px-2 py-1 text-[12px] font-medium text-bg shadow-md data-[state=delayed-open]:animate-fade-in"
        >
          {content}
          {shortcut && (
            <span dir="ltr" className="opacity-60">
              {shortcut}
            </span>
          )}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function IconButton({
  label,
  shortcut,
  side,
  children,
  className,
  active,
  ref,
  ...props
}: ButtonProps & {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  active?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <Tooltip content={label} shortcut={shortcut} side={side}>
      <Button
        ref={ref}
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-pressed={active}
        className={cn(active && "bg-bg-subtle text-fg", className)}
        {...props}
      >
        {children}
      </Button>
    </Tooltip>
  );
}
