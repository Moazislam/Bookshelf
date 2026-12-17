import { api, isMobile, isTauri, errorMessage } from "./api";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import { toast } from "sonner";

// The destination belongs to this device and must never come from an imported DB.
export const backupFolderKey = "bookshelf.weeklyBackupFolder";

export function backupDue(books: readonly { addedAt: number }[], lastBackup: number, now = Date.now()) {
  const fortnight = now - 14 * 86400000;
  return lastBackup <= fortnight && (books.length >= 20 || books.some((book) => book.addedAt <= fortnight));
}

export async function saveBackup(path: string) {
  const size = await api.createBackup(path);
  const lastBackupAt = Date.now();
  // Delivery succeeded. Keep the weekly cooldown for this session even if
  // the live settings database cannot record the date.
  useSettings.setState((s) => ({ values: { ...s.values, lastBackupAt } }));
  try {
    await api.setSetting("lastBackupAt", lastBackupAt);
  } catch {
    toast.warning("Backup saved. BookShelf could not keep its date for the next launch.");
  }
  return size;
}

let running = false;
export async function checkWeeklyBackup() {
  if (!isTauri() || isMobile() || running) return;
  const library = useLibrary.getState();
  const { loaded, values } = useSettings.getState();
  if (!loaded || !library.loaded || library.loadFailed || !library.documents.length) return;
  const folder = localStorage.getItem(backupFolderKey);
  if (!folder || Date.now() - values.lastBackupAt < 7 * 86400000) return;
  running = true;
  try {
    const day = new Date().toISOString().slice(0, 10);
    await saveBackup(folder + "/BookShelf-" + day + "-" + crypto.randomUUID() + ".zip");
    toast.success("Weekly library backup saved");
  } catch (error) {
    toast.error("Weekly backup failed", { description: errorMessage(error), duration: Infinity, closeButton: true });
  } finally {
    running = false;
  }
}
