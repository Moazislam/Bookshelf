/**
 * Lightweight registry so sync can flush any open note editor before pausing
 * when the app hides, without pulling TipTap into the main bundle.
 */
type NoteFlusher = () => Promise<void>;

const flushers = new Set<NoteFlusher>();

export function registerNoteFlusher(flusher: NoteFlusher) {
  flushers.add(flusher);
  return () => {
    flushers.delete(flusher);
  };
}

export async function flushOpenNotes() {
  if (!flushers.size) return;
  await Promise.all([...flushers].map((flush) => flush().catch(() => {})));
}
