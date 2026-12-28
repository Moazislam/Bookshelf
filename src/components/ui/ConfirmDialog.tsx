import { create } from "zustand";
import { Button, Dialog, DialogContent, DialogFooter } from "./index";

interface Prompt {
  title: string;
  okLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}
type Request = Prompt & { message: string; resolve: (answer: boolean) => void };
const useConfirmation = create<{ pending: Request | null }>(() => ({ pending: null }));

export function ask(message: string, options: Prompt) {
  if (useConfirmation.getState().pending) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    useConfirmation.setState({ pending: { ...options, message, resolve } });
  });
}

export function ConfirmDialog() {
  const pending = useConfirmation((s) => s.pending);
  const answer = (yes: boolean) => {
    if (!pending || pending !== useConfirmation.getState().pending) return;
    useConfirmation.setState({ pending: null });
    pending.resolve(yes);
  };
  return (
    <Dialog
      open={!!pending}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
    >
      <DialogContent title={pending?.title ?? ""} description={pending?.message} scrollDescription>
        <DialogFooter className="mt-1">
          <Button onClick={() => answer(false)}>{pending?.cancelLabel ?? "Cancel"}</Button>
          <Button variant={pending?.danger ? "danger" : "primary"} onClick={() => answer(true)}>
            {pending?.okLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
