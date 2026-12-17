import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { BackPriority, useBackHandler } from "@/hooks/useBackHandler";
import { cn } from "@/utils";
import { overlayMotion } from "./motion";
import { overlayClass } from "./overlay";
import { useOverlayBounds } from "./useOverlayBounds";

let phoneLayout: MediaQueryList | undefined;
const phoneQuery = () => (phoneLayout ??= window.matchMedia("not all and (min-width: 48rem)"));
const subscribe = (onChange: () => void) => {
  const query = phoneQuery();
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

export function usePhoneLayout() {
  return useSyncExternalStore(
    subscribe,
    () => phoneQuery().matches,
    () => false,
  );
}

interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  trigger?: ReactNode;
  description?: string;
  footer?: ReactNode;
  onInteractOutside?: ComponentProps<typeof Dialog.Content>["onInteractOutside"];
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  backPriority?: number;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}

export function Sheet({
  open,
  onOpenChange,
  title,
  trigger,
  description,
  footer,
  onInteractOutside,
  children,
  className,
  bodyClassName,
  backPriority = BackPriority.overlay,
  onCloseAutoFocus,
  onEscapeKeyDown,
}: SheetProps) {
  const bounds = useOverlayBounds("sheet", open);
  const drag = useRef<{ id: number; y: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const exitContent = useRef({ title, children, description, footer, onCloseAutoFocus });
  useLayoutEffect(() => {
    if (open) {
      drag.current = null;
      setOffset(0);
    }
  }, [open]);
  useLayoutEffect(() => {
    // A controlled Sheet can change its contents on the same render that closes it.
    if (open) exitContent.current = { title, children, description, footer, onCloseAutoFocus };
  }, [open, title, children, description, footer, onCloseAutoFocus]);
  const content = open ? { title, children, description, footer, onCloseAutoFocus } : exitContent.current;
  const changeOpen = (next: boolean) => {
    drag.current = null;
    setOffset(0);
    onOpenChange(next);
  };
  useBackHandler(open, () => changeOpen(false), backPriority);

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
    const distance = event.clientY - drag.current.y;
    drag.current = null;
    if (!cancelled && distance > 72) {
      // Continue the exit from the release point, even if the last move was coalesced.
      setOffset(distance);
      onOpenChange(false);
    } else {
      setOffset(0);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <Dialog.Overlay className={cn(overlayClass, overlayMotion)} />
        <Dialog.Content
          data-back-managed=""
          {...(!content.description && { "aria-describedby": undefined })}
          onInteractOutside={onInteractOutside}
          inert={!open}
          onEscapeKeyDown={onEscapeKeyDown}
          onCloseAutoFocus={(event) => {
            // A sheet action can already have moved focus into another dialog.
            if (document.activeElement?.closest('[role="dialog"][data-state="open"]')) event.preventDefault();
            else content.onCloseAutoFocus?.(event);
          }}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 flex max-h-[85vh] flex-col rounded-t-2xl border border-b-0 border-border bg-surface pb-safe-b shadow-lg focus:outline-none supports-[height:100dvh]:max-h-[85dvh]",
            "data-[state=open]:animate-[sheet-in_var(--motion-normal)_var(--motion-ease)] data-[state=closed]:animate-[sheet-out_var(--motion-fast)_var(--motion-ease)_forwards] data-[state=closed]:pointer-events-none",
            !offset && "transition-[translate] duration-(--motion-normal) ease-(--motion-ease)",
            className,
          )}
          style={
            offset
              ? ({ ...bounds, "--sheet-drag-offset": `${offset}px`, translate: open ? `0 ${offset}px` : undefined } as CSSProperties)
              : bounds
          }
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
          <div className="flex shrink-0 items-center justify-between gap-2 ps-[max(1rem,var(--safe-area-inset-start))] pe-[max(.5rem,var(--safe-area-inset-end))]">
            <Dialog.Title className="min-w-0 line-clamp-2 [overflow-wrap:anywhere] font-serif text-[19px] font-medium">
              {content.title}
            </Dialog.Title>
            <Dialog.Close className="grid size-11 shrink-0 place-items-center rounded-md text-muted active:bg-bg-subtle" aria-label="Close">
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <div
            className={cn(
              "min-h-0 overflow-y-auto overscroll-contain pb-4 ps-[max(1rem,var(--safe-area-inset-start))] pe-[max(1rem,var(--safe-area-inset-end))]",
              bodyClassName,
            )}
          >
            {content.description && (
              <Dialog.Description className="mb-4 text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">
                {content.description}
              </Dialog.Description>
            )}
            {content.children}
          </div>
          {content.footer && <div className="shrink-0 border-t border-border px-4 py-3">{content.footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
