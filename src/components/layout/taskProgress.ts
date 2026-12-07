import type { BackgroundTask } from "@/stores/ui";

export function overallTaskProgress(tasks: readonly Pick<BackgroundTask, "progress" | "status">[]): number | null {
  let total = 0;
  let count = 0;
  for (const { progress, status } of tasks) {
    if (status !== "running" || progress === null || !Number.isFinite(progress)) continue;
    total += Math.min(1, Math.max(0, progress));
    count++;
  }
  return count ? total / count : null;
}
