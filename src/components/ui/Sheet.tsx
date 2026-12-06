import { useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { cn } from "@/utils";

let phoneLayout: MediaQueryList | undefined;
const phoneQuery = () => phoneLayout ??= window.matchMedia("not all and (min-width: 48rem)");
const subscribe = (onChange: () => void) => {
  const query = phoneQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

export function usePhoneLayout() {
  return useSyncExternalStore(subscribe, () => phoneQuery().matches, () => false);
}

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  trigger?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function Sheet({ open, onOpenChange, title, trigger, children, className, bodyClassName }: SheetProps) {
  const drag = useRef<{ id: number; y: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const changeOpen = (next: boolean) => {
    drag.current = null;
    setOffset(0);
    onOpenChange(next);
  };
  useBackHandler(open, () => changeOpen(false), BackPriority.overlay);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    drag.current = { id: event.pointerId, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === event.pointerId) setOffset(Math.max(0, event.clientY - drag.current.y));
  };
  const finish = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (drag.current?.id !== event.pointerId) return;
    const close = !cancelled && event.clientY - drag.current.y > 72;
    drag.current = null;
    setOffset(0);
    if (close) onOpenChange(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35 motion-safe:animate-fade-in" />
        <Dialog.Content
          data-back-managed=""
          aria-describedby={undefined}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 flex max-h-[85vh] translate-y-0 flex-col rounded-t-2xl border border-b-0 border-border bg-surface pb-safe-b shadow-lg focus:outline-none supports-[height:100dvh]:max-h-[85dvh]",
            !offset && "motion-safe:transition-[translate] motion-safe:duration-200 motion-safe:ease-out motion-safe:starting:translate-y-full",
            className,
          )}
          style={offset ? { translate: `0 ${offset}px` } : undefined}
        >
          <div
            aria-hidden="true"
            className="flex h-7 shrink-0 touch-none select-none items-center justify-center"
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={(event) => finish(event, true)}
            onLostPointerCapture={(event) => finish(event, true)}
          >
            <span className="h-1 w-9 rounded-full bg-border-strong" />
          </div>
          <div className="flex shrink-0 items-center justify-between gap-2 pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(.5rem,env(safe-area-inset-right,0px))]">
            <Dialog.Title className="min-w-0 truncate font-serif text-lg font-medium">{title}</Dialog.Title>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center rounded-md text-muted active:bg-bg-subtle" aria-label="Close">
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <div className={cn("min-h-0 overflow-y-auto overscroll-contain pb-4 pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))]", bodyClassName)}>
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
