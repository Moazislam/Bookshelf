export const OVERSCAN_PRIORITY = 20;

// A visible page without pixels comes before any sharp or detail pass.
export function bitmapPriority(priority: number, refining: boolean) {
  return refining && priority < OVERSCAN_PRIORITY ? 12 + priority / 4 : priority;
}

export interface PdfRenderTicket {
  cancel: () => void;
  setPriority: (priority: number) => void;
}

interface QueuedRender {
  key: object;
  priority: number;
  controller: AbortController;
  render: (signal: AbortSignal) => Promise<void>;
}

/** A shared queue keeps PDF canvas work bounded and gives the focal page first use of each slot. */
export class PdfRenderQueue {
  private pending = new Set<QueuedRender>();
  private active = new Set<QueuedRender>();
  private scheduled = false;

  enqueue(key: object, priority: number, render: QueuedRender["render"]): PdfRenderTicket {
    const task = { key, priority, controller: new AbortController(), render };
    this.pending.add(task);
    this.schedule();
    return {
      cancel: () => {
        this.pending.delete(task);
        task.controller.abort();
      },
      setPriority: (value) => {
        task.priority = value;
        if (this.pending.has(task)) this.schedule();
      },
    };
  }

  clear() {
    for (const task of this.pending) task.controller.abort();
    this.pending.clear();
    for (const task of this.active) task.controller.abort();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      while (this.active.size < 2) {
        const activeKeys = new Set([...this.active].map((task) => task.key));
        let next: QueuedRender | undefined;
        for (const task of this.pending) {
          if (activeKeys.has(task.key)) continue;
          if (!next || task.priority < next.priority) next = task;
        }
        if (!next) break;
        // Keep one slot available for a newly visible page during fast scrolls.
        if (next.priority >= OVERSCAN_PRIORITY && [...this.active].some((task) => task.priority >= OVERSCAN_PRIORITY)) break;
        this.pending.delete(next);
        this.active.add(next);
        void this.run(next);
      }
    });
  }

  private async run(task: QueuedRender) {
    try {
      await task.render(task.controller.signal);
    } catch (error) {
      if (!task.controller.signal.aborted) console.warn("PDF bitmap render failed", error);
    } finally {
      this.active.delete(task);
      this.schedule();
    }
  }
}
