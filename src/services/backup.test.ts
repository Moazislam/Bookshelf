import { afterEach, expect, test, vi } from "vitest";
import { toast } from "sonner";
import { backupDue, checkWeeklyBackup, saveBackup } from "./backup";
import { api } from "./api";

const state = vi.hoisted(() => ({ loaded: true, values: { lastBackupAt: 0 } }));
vi.mock("./api", () => ({
  api: { createBackup: vi.fn(), setSetting: vi.fn() },
  isTauri: () => true,
  isMobile: () => false,
  errorMessage: String,
}));
vi.mock("@/stores/library", () => ({ useLibrary: { getState: () => ({ loaded: true, documents: [{}] }) } }));
vi.mock("@/stores/settings", () => ({
  useSettings: { getState: () => state, setState: (update: (s: typeof state) => typeof state) => Object.assign(state, update(state)) },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  state.values.lastBackupAt = 0;
});
test("failed backup leaves the recorded date unchanged", async () => {
  vi.mocked(api.createBackup).mockRejectedValueOnce(new Error("disk full"));
  await expect(saveBackup("file.zip")).rejects.toThrow("disk full");
  expect(api.setSetting).not.toHaveBeenCalled();
});
test("a delivered ZIP does not repeat hourly if its date cannot be persisted", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "chosen" });
  vi.mocked(api.createBackup).mockResolvedValue(10);
  vi.mocked(api.setSetting).mockRejectedValueOnce(new Error("database busy"));
  await checkWeeklyBackup();
  expect(toast.warning).toHaveBeenCalledOnce();
  await checkWeeklyBackup();
  expect(api.createBackup).toHaveBeenCalledOnce();
});
test("backups require opt in, wait seven days after success and retry after failure", async () => {
  const getItem = vi.fn().mockReturnValueOnce(null).mockReturnValue("chosen");
  vi.stubGlobal("localStorage", { getItem });
  await checkWeeklyBackup();
  expect(api.createBackup).not.toHaveBeenCalled();
  vi.mocked(api.createBackup).mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(10);
  await checkWeeklyBackup();
  expect(state.values.lastBackupAt).toBe(0);
  await checkWeeklyBackup();
  await checkWeeklyBackup();
  expect(api.createBackup).toHaveBeenCalledTimes(2);
  expect(api.createBackup).toHaveBeenCalledWith(expect.stringMatching(/^chosen\/BookShelf-.*zip$/));
  state.values.lastBackupAt -= 7 * 86400000;
  await checkWeeklyBackup();
  expect(api.createBackup).toHaveBeenCalledTimes(3);
});

test("reminder at 20 books or 14 days, suppressed after success", () => {
  const now = Date.now();
  const recent = Array.from({ length: 20 }, () => ({ addedAt: now }));
  expect(backupDue(recent.slice(1), 0, now)).toBe(false);
  expect(backupDue(recent, 0, now)).toBe(true);
  expect(backupDue(recent, now, now)).toBe(false);
  expect(backupDue([{ addedAt: now - 14 * 86400000 }], 0, now)).toBe(true);
});
