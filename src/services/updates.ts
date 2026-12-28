import { BundleType, getBundleType, getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Lexer, Parser } from "marked";
import { createElement } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { flushReadingPosition } from "@/features/reading/position";
import { useReader } from "@/features/reading/store";
import { api, errorMessage, isMobile, isTauri } from "@/services/api";
import { isAndroidApp } from "@/services/androidSystem";
import { useSettings } from "@/stores/settings";
import { useUpdates, type BookShelfRelease } from "@/stores/updates";
import { version as browserVersion } from "../../package.json";

const RELEASE_ENDPOINT = "https://api.github.com/repos/Moazislam/Bookshelf/releases/latest";
const RELEASE_PATH = "/Moazislam/Bookshelf/releases/tag/";
const LAST_ATTEMPT_KEY = "bookshelf.update.lastCheck";
const LAST_SUCCESS_KEY = "bookshelf.update.lastSuccess";
const LATEST_KEY = "bookshelf.update.latest";
const DISMISSED_KEY = "bookshelf.update.dismissed";
const STARTUP_DELAY = 5_000;
const THROTTLE = 6 * 60 * 60 * 1_000;
const CHECK_INTERVAL = 24 * 60 * 60 * 1_000;
const RELEASE_TOAST = "bookshelf-update";
const PROGRESS_TOAST = "bookshelf-update-progress";
const RESTART_TOAST = "bookshelf-update-restart";
const PERMISSION_TOAST = "bookshelf-update-permission";
const APK_PATH = "/Moazislam/Bookshelf/releases/download/";
// Build-time opt-in for emulator testing: a JSON release payload used instead of the GitHub API.
// Unset in normal builds, so the production bundle never reads it.
const TEST_RELEASE = import.meta.env.VITE_BOOKSHELF_TEST_RELEASE as string | undefined;
const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function usesMobileUpdates() {
  return isTauri() && isMobile();
}

function parseVersion(version: string) {
  const match = SEMVER.exec(version);
  if (!match || match[4]?.split(".").some((part) => /^0\d+$/.test(part))) {
    throw new Error(`Invalid semantic version: ${version}`);
  }
  return match;
}

export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 1; i <= 3; i++) {
    if (left[i] !== right[i]) return BigInt(left[i]) > BigInt(right[i]) ? 1 : -1;
  }
  if (left[4] === right[4]) return 0;
  if (!left[4]) return 1;
  if (!right[4]) return -1;

  const leftParts = left[4].split(".");
  const rightParts = right[4].split(".");
  for (let i = 0; i < Math.min(leftParts.length, rightParts.length); i++) {
    const [x, y] = [leftParts[i], rightParts[i]];
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return BigInt(x) > BigInt(y) ? 1 : -1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return Math.sign(leftParts.length - rightParts.length);
}

export interface ApkAsset {
  url: string;
  sha256: string;
  fileName: string;
}

/** `"sha256:<hex>"` from a GitHub asset's `digest` field, as lowercase hex. */
export function parseDigest(digest: unknown): string | null {
  if (typeof digest !== "string") return null;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(digest.trim());
  return match ? match[1].toLowerCase() : null;
}

function isApkUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    return TEST_RELEASE !== undefined || (url.origin === "https://github.com" && url.pathname.startsWith(APK_PATH));
  } catch {
    return false;
  }
}

/**
 * The signed release APK for `version`. Matches the exact name, so `*-debug.apk` and any other
 * asset can never be chosen; without a digest there is nothing to verify, so it is skipped too.
 */
export function pickApkAsset(assets: unknown, version: string): ApkAsset | null {
  if (!Array.isArray(assets)) return null;
  const fileName = `BookShelf_v${version}_android.apk`;
  for (const asset of assets) {
    if (asset?.name !== fileName) continue;
    const sha256 = parseDigest(asset.digest);
    if (sha256 && isApkUrl(asset.browser_download_url)) return { url: asset.browser_download_url, sha256, fileName };
  }
  return null;
}

/** Cached APKs the running version already includes (or that are not release APKs at all). */
export function staleApks(files: string[], currentVersion: string): string[] {
  return files.filter((file) => {
    const version = /^BookShelf_v(.+)_android\.apk$/.exec(file)?.[1];
    if (!version) return true;
    try {
      return compareVersions(currentVersion, version) >= 0;
    } catch {
      return true;
    }
  });
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // The in-memory state still works when storage is unavailable.
  }
}

function storedCheckTime(key: string) {
  const timestamp = Number(readStorage(key));
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

function isReleaseUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.origin === "https://github.com" &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith(RELEASE_PATH) &&
      url.pathname.length > RELEASE_PATH.length
    );
  } catch {
    return false;
  }
}

function describeRelease(body: string) {
  const parser = new Parser();
  const renderer = parser.textRenderer;
  renderer.html = () => "";
  renderer.image = () => "";
  const description = body
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(0, 2)
    .map((line) => {
      const text = line.trim().replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "");
      return parser.parseInline(Lexer.lexInline(text), renderer).trim();
    })
    .filter(Boolean)
    .join("\n");
  const characters = Array.from(description);
  return characters.length > 180 ? `${characters.slice(0, 179).join("").trimEnd()}…` : description;
}

let versionRequest: Promise<string> | undefined;

export function getCurrentVersion() {
  versionRequest ??= (isTauri() ? getVersion() : Promise.resolve(browserVersion))
    .then((version) => {
      useUpdates.setState({ currentVersion: version });
      return version;
    })
    .catch((error) => {
      versionRequest = undefined;
      throw error;
    });
  return versionRequest;
}

async function restoreUpdateState() {
  useUpdates.setState({ checkedAt: storedCheckTime(LAST_SUCCESS_KEY) });
  try {
    const currentVersion = await getCurrentVersion();
    const cached = readStorage(LATEST_KEY);
    if (!cached) return;
    const latest: Partial<BookShelfRelease> | null = JSON.parse(cached);
    if (
      typeof latest?.version === "string" &&
      typeof latest.description === "string" &&
      isReleaseUrl(latest.url) &&
      compareVersions(latest.version, currentVersion) > 0
    ) {
      useUpdates.setState({ latest: { version: latest.version, url: latest.url, description: latest.description }, available: true });
    } else {
      writeStorage(LATEST_KEY, null);
    }
  } catch (error) {
    console.warn("Could not restore BookShelf update status", error);
  }
}

export async function openReleasePage(url: string) {
  if (!isReleaseUrl(url)) return;
  try {
    if (isTauri()) await openUrl(url);
    else window.open(url, "_blank", "noopener,noreferrer");
  } catch (error) {
    console.warn("Could not open the BookShelf release page", error);
  }
}

function openManualUpdate(release: BookShelfRelease) {
  toast.info("This install can't update itself. Opening the download page.");
  void openReleasePage(release.url);
}

function reportUpdateFailure(error: unknown, release: BookShelfRelease) {
  console.warn("Could not install the BookShelf update", error);
  toast.error(`Update failed: ${errorMessage(error)}`, {
    action: { label: "Download manually", onClick: () => void openReleasePage(release.url) },
  });
}

async function checkInstaller() {
  if (usesMobileUpdates()) return null;
  try {
    // .deb/.rpm installs get the download page instead of replacing system packages in place.
    const bundle = await getBundleType();
    const windows = bundle === BundleType.Nsis || bundle === BundleType.Msi;
    if (!windows && bundle !== BundleType.App && bundle !== BundleType.AppImage) return null;

    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    return update && { update, windows };
  } catch (error) {
    console.warn("Could not check for a BookShelf installer", error);
    return null;
  }
}

let androidSelfUpdate = false;
let androidReady: Promise<boolean> | undefined;

/** True for a release-signed Android build; a debug build can't be replaced by the release APK. */
export function canSelfUpdateOnAndroid() {
  androidReady ??= (isAndroidApp() ? api.androidAppInfo() : Promise.reject(new Error("Not Android")))
    .then((info) => (androidSelfUpdate = !info.debuggable))
    .catch((error) => {
      if (isAndroidApp()) console.warn("Could not read the Android build type", error);
      return false;
    });
  return androidReady;
}

async function cleanupAndroidUpdates() {
  try {
    const [files, current] = await Promise.all([api.androidListUpdates(), getCurrentVersion()]);
    const stale = staleApks(files, current);
    if (stale.length) await api.androidDeleteUpdates(stale);
  } catch (error) {
    console.warn("Could not clean up downloaded BookShelf updates", error);
  }
}

function confirmInstallPermission() {
  return new Promise<boolean>((resolve) => {
    toast("Allow BookShelf to install updates?", {
      id: PERMISSION_TOAST,
      duration: Infinity,
      description: "Android will ask you to allow BookShelf to install updates. You only need to do this once.",
      action: { label: "Continue", onClick: () => resolve(true) },
      cancel: { label: "Cancel", onClick: () => resolve(false) },
      onDismiss: () => resolve(false),
    });
  });
}

async function runAndroidInstall(release: BookShelfRelease) {
  if (useUpdates.getState().installation) return;
  useUpdates.setState({ installation: { phase: "preparing" } });
  toast.loading("Preparing update…", { id: PROGRESS_TOAST, dismissible: false });
  let stopProgress: (() => void) | undefined;
  let refreshed: BookShelfRelease | undefined;

  try {
    // Read the asset from a fresh release rather than the cached notification, which has no digest.
    const { latest, assets } = await fetchRelease();
    recordSuccessfulCheck(latest);
    if (!latest) {
      toast("You're up to date");
      return;
    }
    if (latest.version !== release.version) {
      refreshed = latest;
      return;
    }
    const asset = pickApkAsset(assets, release.version);
    const info = await api.androidAppInfo();
    if (!asset || info.debuggable) {
      openManualUpdate(latest);
      return;
    }

    const progressToast = { id: PROGRESS_TOAST, dismissible: false };
    let lastPercentage: number | null | undefined;
    const showDownload = (percentage: number | null) => {
      if (lastPercentage === percentage) return;
      lastPercentage = percentage;
      useUpdates.setState({ installation: { phase: "downloading", percentage } });
      const progress = percentage === null ? "" : ` ${percentage}%`;
      toast.loading(`Downloading BookShelf ${release.version}…${progress}`, progressToast);
    };

    showDownload(null);
    let accepting = true;
    const unlisten = await api.onAndroidUpdateProgress(({ downloaded, total }) => {
      if (accepting && total) showDownload(Math.min(100, Math.floor((downloaded / total) * 100)));
    });
    stopProgress = () => {
      accepting = false;
      unlisten();
    };
    const { path } = await api.androidDownloadApk(asset);
    stopProgress();
    stopProgress = undefined;

    if (!info.canInstall) {
      toast.dismiss(PROGRESS_TOAST);
      if (!(await confirmInstallPermission())) return;
    }
    useUpdates.setState({ installation: { phase: "installing" } });
    toast.loading(`Installing BookShelf ${release.version}…`, {
      ...progressToast,
      description: "Android will now install the update. Your library and reading positions are kept.",
    });
    await flushReadingPosition();
    await api.androidInstallApk(path);
  } catch (error) {
    reportUpdateFailure(error, release);
  } finally {
    stopProgress?.();
    toast.dismiss(PROGRESS_TOAST);
    toast.dismiss(PERMISSION_TOAST);
    useUpdates.setState({ installation: null });
    if (refreshed) notifyRelease(refreshed, true);
  }
}

export async function restartToFinishUpdate() {
  if (usesMobileUpdates()) return;
  const { installation } = useUpdates.getState();
  if (installation?.phase !== "restart") return;
  const { release } = installation;
  useUpdates.setState({ installation: { phase: "restarting", release } });
  toast.dismiss(RESTART_TOAST);
  try {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await flushReadingPosition();
    await relaunch();
  } catch (error) {
    useUpdates.setState({ installation: { phase: "restart", release } });
    reportUpdateFailure(error, release);
  }
}

async function runInstall(release: BookShelfRelease) {
  if (useUpdates.getState().installation) return;
  useUpdates.setState({ installation: { phase: "preparing" } });
  toast.loading("Preparing update…", { id: PROGRESS_TOAST, dismissible: false });

  try {
    const installer = await checkInstaller();
    if (!installer) {
      openManualUpdate(release);
      return;
    }

    const { update, windows } = installer;
    const progressToast = {
      id: PROGRESS_TOAST,
      dismissible: false,
      description: windows ? "BookShelf will close to finish updating" : undefined,
    };
    let total: number | undefined;
    let downloaded = 0;
    let lastPercentage: number | null | undefined;
    let acceptingEvents = true;
    const showDownload = (percentage: number | null) => {
      if (lastPercentage === percentage) return;
      lastPercentage = percentage;
      useUpdates.setState({ installation: { phase: "downloading", percentage } });
      const progress = percentage === null ? "" : ` ${percentage}%`;
      toast.loading(`Downloading BookShelf ${update.version}…${progress}`, progressToast);
    };

    try {
      showDownload(null);
      await update.download((event) => {
        if (!acceptingEvents) return;
        switch (event.event) {
          case "Started":
            total = event.data.contentLength;
            if (total) showDownload(0);
            break;
          case "Progress":
            downloaded += event.data.chunkLength;
            if (total) showDownload(Math.min(100, Math.floor((downloaded / total) * 100)));
            break;
        }
      });
      acceptingEvents = false;
      useUpdates.setState({ installation: { phase: "installing" } });
      toast.loading(`Installing BookShelf ${update.version}…`, progressToast);
      // The Windows installer can exit before the reader's debounced save or unload handler runs.
      await flushReadingPosition();
      await update.install();
    } finally {
      acceptingEvents = false;
      void update.close().catch((error) => console.warn("Could not release the BookShelf updater", error));
    }

    if (!windows) {
      useUpdates.setState({ installation: { phase: "restart", release } });
      toast.success(`BookShelf ${update.version} is installed`, {
        id: RESTART_TOAST,
        duration: Infinity,
        action: { label: "Restart to finish", onClick: () => void restartToFinishUpdate() },
      });
    }
  } catch (error) {
    reportUpdateFailure(error, release);
  } finally {
    toast.dismiss(PROGRESS_TOAST);
    if (useUpdates.getState().installation?.phase !== "restart") useUpdates.setState({ installation: null });
  }
}

function confirmInstall(release: BookShelfRelease, run: (release: BookShelfRelease) => Promise<void>) {
  toast(`Install BookShelf ${release.version}?`, {
    id: "bookshelf-update-confirm",
    description: "Your place in each book is saved.",
    action: { label: "Install", onClick: () => void run(release) },
    cancel: { label: "Keep reading", onClick: () => {} },
  });
}

export function installUpdate(release: BookShelfRelease) {
  if (useUpdates.getState().installation) return;
  dismissRelease(release);
  toast.dismiss(RELEASE_TOAST);
  if (usesMobileUpdates()) {
    if (!androidSelfUpdate) void openReleasePage(release.url);
    else if (useReader.getState().doc) confirmInstall(release, runAndroidInstall);
    else void runAndroidInstall(release);
  } else if (!isTauri() || import.meta.env.DEV) {
    openManualUpdate(release);
  } else if (useReader.getState().doc) {
    confirmInstall(release, runInstall);
  } else {
    void runInstall(release);
  }
}

let dismissedVersion: string | null = null;

function dismissRelease(release: BookShelfRelease) {
  dismissedVersion = release.version;
  writeStorage(DISMISSED_KEY, release.version);
}

function notifyRelease(release: BookShelfRelease, manual: boolean) {
  if (useUpdates.getState().installation) return;
  if (!manual && release.version === (dismissedVersion ?? readStorage(DISMISSED_KEY))) return;
  const dismiss = () => dismissRelease(release);
  const showRelease = () => {
    dismiss();
    void openReleasePage(release.url);
  };
  const title = `BookShelf ${release.version} is available`;
  const options = { id: RELEASE_TOAST, duration: 15_000, onDismiss: dismiss };
  if (usesMobileUpdates() && !androidSelfUpdate) {
    toast(title, {
      ...options,
      description: release.description || undefined,
      action: { label: "What's new", onClick: showRelease },
      cancel: { label: "Later", onClick: dismiss },
    });
    return;
  }

  toast(title, {
    ...options,
    description: createElement(
      "div",
      null,
      release.description || null,
      createElement(
        "div",
        { className: "mt-2 flex flex-wrap gap-2" },
        createElement(Button, { size: "sm", variant: "primary", onClick: () => installUpdate(release) }, "Install"),
        createElement(
          Button,
          {
            size: "sm",
            onClick: () => {
              toast.dismiss(RELEASE_TOAST);
              showRelease();
            },
          },
          "What's new",
        ),
        createElement(
          Button,
          {
            size: "sm",
            variant: "ghost",
            onClick: () => {
              dismiss();
              toast.dismiss(RELEASE_TOAST);
            },
          },
          "Later",
        ),
      ),
    ),
  });
}

async function fetchReleasePayload() {
  if (TEST_RELEASE) return JSON.parse(TEST_RELEASE);
  const response = await fetch(RELEASE_ENDPOINT, {
    headers: { Accept: "application/vnd.github+json" },
    credentials: "omit",
    cache: "no-cache",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return response.json();
}

let lastAttemptAt: number | undefined;

async function fetchRelease() {
  const installed = await getCurrentVersion();
  lastAttemptAt = Date.now();
  // A failed HTTP request still counts for the automatic-check throttle.
  writeStorage(LAST_ATTEMPT_KEY, String(lastAttemptAt));
  const { tag_name, html_url, body, draft, prerelease, assets } = await fetchReleasePayload();
  if (draft === true || prerelease === true) throw new Error("GitHub did not return a stable release");
  if (typeof tag_name !== "string" || !isReleaseUrl(html_url)) throw new Error("Invalid GitHub release response");

  const latest =
    compareVersions(tag_name, installed) > 0
      ? { version: tag_name.replace(/^v/, ""), url: html_url, description: typeof body === "string" ? describeRelease(body) : "" }
      : null;
  return { latest, assets };
}

function recordSuccessfulCheck(latest: BookShelfRelease | null) {
  const checkedAt = Date.now();
  if (!latest && useUpdates.getState().latest) toast.dismiss(RELEASE_TOAST);
  useUpdates.setState({ latest, checkedAt, available: latest !== null, upToDate: latest === null, checkError: null });
  writeStorage(LAST_SUCCESS_KEY, String(checkedAt));
  // Keep the indicator visible when a restart falls inside the throttle window.
  writeStorage(LATEST_KEY, latest ? JSON.stringify(latest) : null);
}

function reportCheckFailure(reason: string, manual: boolean) {
  useUpdates.setState({ upToDate: false, checkError: manual ? reason : null });
  if (manual) toast.error(`Could not check for updates. ${reason}`);
}

let activeCheck: Promise<void> | undefined;
let manualRequested = false;

async function requestLatestRelease() {
  useUpdates.setState({ checking: true, checkError: null });
  try {
    const { latest } = await fetchRelease();
    recordSuccessfulCheck(latest);
    if (latest) {
      if (manualRequested || useSettings.getState().values["app.checkUpdates"]) notifyRelease(latest, manualRequested);
    } else if (manualRequested) {
      toast("You're up to date");
    }
  } catch (error) {
    console.warn("Could not check for BookShelf updates", error);
    reportCheckFailure(errorMessage(error), manualRequested);
  } finally {
    useUpdates.setState({ checking: false });
  }
}

export async function checkForUpdates({ manual = false } = {}): Promise<void> {
  if (!manual && (!isTauri() || !useSettings.getState().values["app.checkUpdates"])) return;
  if (activeCheck) {
    manualRequested ||= manual;
    return activeCheck;
  }
  if (navigator.onLine === false) {
    if (manual) reportCheckFailure("Your device is offline.", true);
    return;
  }
  const lastAttempt = lastAttemptAt ?? storedCheckTime(LAST_ATTEMPT_KEY);
  if (!manual && lastAttempt !== null && Date.now() - lastAttempt < THROTTLE) {
    const { latest } = useUpdates.getState();
    if (latest) notifyRelease(latest, false);
    return;
  }
  manualRequested = manual;
  activeCheck = requestLatestRelease().finally(() => {
    activeCheck = undefined;
  });
  return activeCheck;
}

let started = false;

export function startUpdateChecker() {
  if (started || !isTauri()) return;
  started = true;
  void restoreUpdateState();
  if (usesMobileUpdates()) {
    void canSelfUpdateOnAndroid();
    void cleanupAndroidUpdates();
  }
  window.setTimeout(() => {
    void checkForUpdates();
    window.setInterval(() => void checkForUpdates(), CHECK_INTERVAL);
  }, STARTUP_DELAY);
}
