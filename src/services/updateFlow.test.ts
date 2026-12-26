import { BundleType, getBundleType } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check } from "@tauri-apps/plugin-updater";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushReadingPosition, scheduleReadingPosition } from "@/features/reading/position";
import { useReader } from "@/features/reading/store";
import { useUpdates } from "@/stores/updates";
import type { Document } from "@/types";
import { api, isMobile } from "./api";
import { canSelfUpdateOnAndroid, checkForUpdates, installUpdate } from "./updates";

vi.mock("@tauri-apps/api/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/app")>()),
  getBundleType: vi.fn(),
  getVersion: vi.fn(async () => "0.3.1"),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { dismiss: vi.fn(), info: vi.fn(), error: vi.fn(), loading: vi.fn(), success: vi.fn() }),
}));
vi.mock("./api", async (importOriginal) => {
  const original = await importOriginal<typeof import("./api")>();
  return {
    ...original,
    isTauri: () => true,
    isMobile: vi.fn(),
    api: {
      ...original.api,
      saveReadingPosition: vi.fn(),
      androidAppInfo: vi.fn(),
      androidDownloadApk: vi.fn(),
      androidInstallApk: vi.fn(),
      onAndroidUpdateProgress: vi.fn(),
    },
  };
});
vi.mock("./androidSystem", () => ({ isAndroidApp: () => true }));

const release = {
  version: "0.4.0",
  url: "https://github.com/Moazislam/Bookshelf/releases/tag/v0.4.0",
  description: "",
};
const document = { id: "reading-document" } as Document;
const position = (page: number) => ({ locator: `page:${page}`, progress: page / 10, label: `Page ${page}` });

function releaseResponse(version: string, assets?: unknown) {
  return Response.json({ tag_name: `v${version}`, html_url: `https://github.com/Moazislam/Bookshelf/releases/tag/v${version}`, assets });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("Update flow", () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.clearAllMocks();
    fetch.mockReset();
    storage.clear();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    vi.stubEnv("DEV", false);
    vi.mocked(isMobile).mockReturnValue(false);
    vi.mocked(api.saveReadingPosition).mockResolvedValue(false);
    useUpdates.setState(useUpdates.getInitialState());
    useReader.getState().reset(null);
  });

  afterEach(() => {
    scheduleReadingPosition.cancel();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits for the latest page to be saved before starting the Windows installer", async () => {
    const download = deferred<void>();
    const olderWrite = deferred<boolean>();
    const downloadEndWrite = deferred<boolean>();
    const newestWrite = deferred<boolean>();
    const installer = {
      version: release.version,
      download: vi.fn(() => download.promise),
      install: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    vi.mocked(getBundleType).mockResolvedValue(BundleType.Nsis);
    vi.mocked(check).mockResolvedValue(installer as unknown as NonNullable<Awaited<ReturnType<typeof check>>>);
    vi.mocked(api.saveReadingPosition)
      .mockReturnValueOnce(olderWrite.promise)
      .mockReturnValueOnce(downloadEndWrite.promise)
      .mockReturnValueOnce(newestWrite.promise);

    installUpdate(release);
    await vi.waitFor(() => expect(installer.download).toHaveBeenCalled());
    useReader.setState({ doc: document, location: position(1) });
    const earlierSave = flushReadingPosition(document.id);
    useReader.setState({ location: position(2) });
    scheduleReadingPosition(document.id, "page:2", 0.2);
    download.resolve();
    await vi.waitFor(() => expect(useUpdates.getState().installation?.phase).toBe("installing"));
    expect(api.saveReadingPosition).toHaveBeenCalledTimes(1);
    expect(installer.install).not.toHaveBeenCalled();

    olderWrite.resolve(false);
    await earlierSave;
    await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenLastCalledWith(document.id, "page:2", 0.2));
    expect(installer.install).not.toHaveBeenCalled();

    useReader.setState({ location: position(3) });
    downloadEndWrite.resolve(false);
    await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenLastCalledWith(document.id, "page:3", 0.3));
    expect(installer.install).not.toHaveBeenCalled();

    newestWrite.resolve(false);
    await vi.waitFor(() => expect(installer.install).toHaveBeenCalledOnce());
  });

  it("refreshes a stale Android offer without opening its release page", async () => {
    vi.mocked(isMobile).mockReturnValue(true);
    vi.mocked(api.androidAppInfo).mockResolvedValue({ debuggable: false, canInstall: true });
    await canSelfUpdateOnAndroid();
    useUpdates.setState({ latest: release, available: true });
    fetch.mockResolvedValueOnce(releaseResponse("0.5.0"));

    installUpdate(release);

    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("BookShelf 0.5.0 is available", expect.anything()));
    expect(useUpdates.getState()).toMatchObject({ latest: { version: "0.5.0" }, installation: null });
    expect(openUrl).not.toHaveBeenCalled();
    expect(api.androidDownloadApk).not.toHaveBeenCalled();
  });

  it("lets a manual Android check replace or withdraw an existing offer", async () => {
    vi.mocked(isMobile).mockReturnValue(true);
    useUpdates.setState({ latest: release, available: true });
    fetch.mockResolvedValueOnce(releaseResponse("0.5.0"));

    await checkForUpdates({ manual: true });

    expect(useUpdates.getState()).toMatchObject({ latest: { version: "0.5.0" }, available: true });
    expect(toast).toHaveBeenCalledWith("BookShelf 0.5.0 is available", expect.objectContaining({ id: "bookshelf-update" }));

    fetch.mockResolvedValueOnce(releaseResponse("0.3.1"));
    await checkForUpdates({ manual: true });

    expect(useUpdates.getState()).toMatchObject({ latest: null, available: false, upToDate: true });
    expect(toast.dismiss).toHaveBeenCalledWith("bookshelf-update");
  });

  it("saves a page turned during the APK download before opening the Android installer", async () => {
    vi.mocked(isMobile).mockReturnValue(true);
    vi.mocked(api.androidAppInfo).mockResolvedValue({ debuggable: false, canInstall: true });
    await canSelfUpdateOnAndroid();
    const fileName = "BookShelf_v0.4.0_android.apk";
    fetch.mockResolvedValueOnce(
      releaseResponse(release.version, [
        {
          name: fileName,
          browser_download_url: `https://github.com/Moazislam/Bookshelf/releases/download/v0.4.0/${fileName}`,
          digest: `sha256:${"a".repeat(64)}`,
        },
      ]),
    );
    const download = deferred<{ path: string }>();
    const saved = deferred<boolean>();
    vi.mocked(api.androidDownloadApk).mockReturnValueOnce(download.promise);
    vi.mocked(api.onAndroidUpdateProgress).mockResolvedValueOnce(vi.fn());
    vi.mocked(api.saveReadingPosition).mockReturnValueOnce(saved.promise);

    installUpdate(release);
    await vi.waitFor(() => expect(api.androidDownloadApk).toHaveBeenCalled());
    useReader.setState({ doc: document, location: position(2) });
    download.resolve({ path: fileName });
    await vi.waitFor(() => expect(api.saveReadingPosition).toHaveBeenLastCalledWith(document.id, "page:2", 0.2));
    expect(api.androidInstallApk).not.toHaveBeenCalled();

    saved.resolve(false);
    await vi.waitFor(() => expect(api.androidInstallApk).toHaveBeenCalledWith(fileName));
  });

  it("reports offline and HTTP failures while keeping the date of the last successful check", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const successfulAt = Date.UTC(2026, 11, 6);
    vi.setSystemTime(successfulAt);
    fetch.mockResolvedValueOnce(releaseResponse("0.3.1"));
    await checkForUpdates({ manual: true });
    expect(useUpdates.getState()).toMatchObject({ checkedAt: successfulAt, upToDate: true });
    expect(storage.get("bookshelf.update.lastSuccess")).toBe(String(successfulAt));

    const failedAt = successfulAt + 7 * 60 * 60_000;
    vi.setSystemTime(failedAt);
    vi.stubGlobal("navigator", { onLine: false });
    await checkForUpdates({ manual: true });
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("offline"));
    expect(useUpdates.getState()).toMatchObject({ checkedAt: successfulAt, upToDate: false, checking: false });
    expect(storage.get("bookshelf.update.lastCheck")).toBe(String(successfulAt));
    expect(fetch).toHaveBeenCalledTimes(1);

    vi.stubGlobal("navigator", { onLine: true });
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await checkForUpdates({ manual: true });
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("503"));
    expect(useUpdates.getState()).toMatchObject({ checkedAt: successfulAt, upToDate: false, checking: false });
    expect(storage.get("bookshelf.update.lastCheck")).toBe(String(failedAt));
    expect(storage.get("bookshelf.update.lastSuccess")).toBe(String(successfulAt));

    await checkForUpdates();
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockResolvedValueOnce(releaseResponse("0.5.0"));
    await checkForUpdates({ manual: true });
    expect(useUpdates.getState()).toMatchObject({ latest: { version: "0.5.0" }, checkError: null });
  });
});
