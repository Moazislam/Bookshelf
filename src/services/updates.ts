import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Lexer, Parser } from "marked";
import { toast } from "sonner";
import { isTauri } from "@/services/api";
import { useSettings } from "@/stores/settings";
import { useUpdates, type BookShelfRelease } from "@/stores/updates";

const RELEASE_ENDPOINT = "https://api.github.com/repos/Moazislam/Bookshelf/releases/latest";
const RELEASE_PATH = "/Moazislam/Bookshelf/releases/tag/";
const LAST_CHECK_KEY = "bookshelf.update.lastCheck";
const LATEST_KEY = "bookshelf.update.latest";
const DISMISSED_KEY = "bookshelf.update.dismissed";
const STARTUP_DELAY = 5_000;
const THROTTLE = 6 * 60 * 60 * 1_000;
const CHECK_INTERVAL = 24 * 60 * 60 * 1_000;
const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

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

function storedCheckTime() {
  const timestamp = Number(readStorage(LAST_CHECK_KEY));
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

function isReleaseUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && !url.username && !url.password
      && url.pathname.startsWith(RELEASE_PATH) && url.pathname.length > RELEASE_PATH.length;
  } catch {
    return false;
  }
}

function describeRelease(body: string) {
  const parser = new Parser();
  const renderer = parser.textRenderer;
  renderer.html = () => "";
  renderer.image = () => "";
  const description = body.split(/\r?\n/).filter((line) => line.trim()).slice(0, 2).map((line) => {
    const text = line.trim().replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "");
    return parser.parseInline(Lexer.lexInline(text), renderer).trim();
  }).filter(Boolean).join("\n");
  const characters = Array.from(description);
  return characters.length > 180 ? `${characters.slice(0, 179).join("").trimEnd()}…` : description;
}

let versionRequest: Promise<string> | undefined;

function getCurrentVersion() {
  versionRequest ??= getVersion().then((version) => {
    useUpdates.setState({ currentVersion: version });
    return version;
  }).catch((error) => {
    versionRequest = undefined;
    throw error;
  });
  return versionRequest;
}

async function restoreUpdateState() {
  useUpdates.setState({ checkedAt: storedCheckTime() });
  try {
    const currentVersion = await getCurrentVersion();
    const cached = readStorage(LATEST_KEY);
    if (!cached) return;
    const latest: Partial<BookShelfRelease> | null = JSON.parse(cached);
    if (typeof latest?.version === "string" && typeof latest.description === "string" && isReleaseUrl(latest.url)
      && compareVersions(latest.version, currentVersion) > 0) {
      useUpdates.setState({ latest: { version: latest.version, url: latest.url, description: latest.description }, available: true });
    } else {
      writeStorage(LATEST_KEY, null);
    }
  } catch (error) {
    console.warn("Could not restore BookShelf update status", error);
  }
}

export async function openReleasePage(url: string) {
  if (!isTauri() || !isReleaseUrl(url)) return;
  try {
    await openUrl(url);
  } catch (error) {
    console.warn("Could not open the BookShelf release page", error);
  }
}

let dismissedVersion: string | null = null;

function notifyRelease(release: BookShelfRelease, manual: boolean) {
  if (!manual && release.version === (dismissedVersion ?? readStorage(DISMISSED_KEY))) return;
  const dismiss = () => {
    dismissedVersion = release.version;
    writeStorage(DISMISSED_KEY, release.version);
  };
  toast(`BookShelf ${release.version} is available`, {
    id: "bookshelf-update",
    description: release.description || undefined,
    duration: 15_000,
    action: {
      label: "What's new",
      onClick: () => {
        dismiss();
        void openReleasePage(release.url);
      },
    },
    cancel: { label: "Later", onClick: dismiss },
    onDismiss: dismiss,
  });
}

let activeCheck: Promise<void> | undefined;
let manualRequested = false;

async function requestLatestRelease() {
  useUpdates.setState({ checking: true });
  try {
    const installed = await getCurrentVersion();
    const checkedAt = Date.now();
    // Count requests that fail, too, so restarting cannot exhaust the API limit.
    writeStorage(LAST_CHECK_KEY, String(checkedAt));
    useUpdates.setState({ checkedAt });
    const response = await fetch(RELEASE_ENDPOINT, {
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
    const { tag_name, html_url, body, draft, prerelease } = await response.json();
    if (draft === true || prerelease === true) return;
    if (typeof tag_name !== "string" || !isReleaseUrl(html_url)) throw new Error("Invalid GitHub release response");

    const version = tag_name.replace(/^v/, "");
    const latest = compareVersions(tag_name, installed) > 0
      ? { version, url: html_url, description: typeof body === "string" ? describeRelease(body) : "" }
      : null;
    useUpdates.setState({ latest, available: latest !== null });
    // Keep the indicator visible when a restart falls inside the throttle window.
    writeStorage(LATEST_KEY, latest ? JSON.stringify(latest) : null);
    if (latest) {
      if (manualRequested || useSettings.getState().values["app.checkUpdates"]) notifyRelease(latest, manualRequested);
    } else if (manualRequested) {
      toast("You're up to date");
    }
  } catch (error) {
    console.warn("Could not check for BookShelf updates", error);
  } finally {
    useUpdates.setState({ checking: false });
  }
}

export async function checkForUpdates({ manual = false } = {}): Promise<void> {
  if (!isTauri() || navigator.onLine === false || (!manual && !useSettings.getState().values["app.checkUpdates"])) return;
  if (activeCheck) {
    manualRequested ||= manual;
    return activeCheck;
  }
  const { checkedAt, latest } = useUpdates.getState();
  if (!manual && checkedAt !== null && Date.now() - checkedAt < THROTTLE) {
    if (latest) notifyRelease(latest, false);
    return;
  }
  manualRequested = manual;
  activeCheck = requestLatestRelease().finally(() => { activeCheck = undefined; });
  return activeCheck;
}

let started = false;

export function startUpdateChecker() {
  if (started || !isTauri()) return;
  started = true;
  void restoreUpdateState();
  window.setTimeout(() => {
    void checkForUpdates();
    window.setInterval(() => void checkForUpdates(), CHECK_INTERVAL);
  }, STARTUP_DELAY);
}
