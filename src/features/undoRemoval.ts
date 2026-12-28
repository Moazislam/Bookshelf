import { toast } from "sonner";
import { errorMessage } from "@/services/api";

interface Removal {
  message: string;
  failureMessage: string;
  keys?: string[];
  commit: () => Promise<void>;
  restore: () => void;
}

const pending = new Map<() => void, string[] | undefined>();
const committing = new Set<Promise<void>>();

export function queueUndoRemoval({ message, failureMessage, keys, commit, restore }: Removal) {
  const finish = () => {
    if (!pending.delete(flush)) return;
    // Start the write immediately so a pagehide handler can hand it to Rust before teardown.
    const write = (async () => {
      try {
        await commit();
      } catch (e) {
        restore();
        console.warn(failureMessage, e);
        toast.error(failureMessage, { description: errorMessage(e) });
      }
    })();
    committing.add(write);
    void write.finally(() => committing.delete(write));
  };
  const flush = () => {
    finish();
    toast.dismiss(id);
  };
  const id = toast(message, {
    duration: 5000,
    classNames: { actionButton: "max-md:min-h-11 max-md:min-w-11" },
    action: {
      label: "Undo",
      onClick: () => {
        if (pending.delete(flush)) restore();
      },
    },
    onDismiss: finish,
    onAutoClose: finish,
  });
  pending.set(flush, keys);
}

export const hasUndoRemovals = () => pending.size > 0 || committing.size > 0;

export async function waitForUndoRemovals() {
  await Promise.all(committing);
}

export async function flushUndoRemovals(keys?: string[]) {
  for (const [flush, removalKeys] of pending) {
    if (!keys || removalKeys?.some((key) => keys.includes(key))) flush();
  }
  await waitForUndoRemovals();
}
