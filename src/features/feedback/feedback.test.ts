import { BundleType, getBundleType } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentVersion } from "@/services/updates";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";
import type { Document } from "@/types";
import { FEEDBACK_EMAIL, buildMailto, collectDiagnostics, formatDiagnostics, platformFromUserAgent, type Diagnostics } from "./feedback";

vi.mock("@/services/updates", () => ({ getCurrentVersion: vi.fn() }));
vi.mock("@tauri-apps/api/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/app")>()),
  getBundleType: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: vi.fn(),
}));

const diagnostics: Diagnostics = {
  version: "0.5.0",
  platform: "Windows",
  bundle: "nsis",
  language: "en-US",
  textSize: "large",
  direction: "rtl",
  documents: 1,
};
const details = "Version: 0.5.0\nPlatform: Windows\nBundle: nsis\nLanguage: en-US\nText size: large\nDirection: rtl\nDocuments: 1";
const shorteningNotice = "\n\n… (message shortened – the full text is on your clipboard)";

function decodeBody(url: string): string {
  return decodeURIComponent(url.split("&body=")[1]);
}

describe("buildMailto", () => {
  it("encodes reserved characters, multilingual text, and both LF and CRLF line breaks", () => {
    const message = "A & B? #1 + bonus\nمرحبا\r\n中文";
    const result = buildMailto({ kind: "idea", message: `  ${message}  `, diagnostics });

    expect(result.subject).toBe("BookShelf 0.5.0 – Idea");
    expect(result.url).toBe(
      `mailto:${FEEDBACK_EMAIL}?subject=BookShelf%200.5.0%20%E2%80%93%20Idea&body=` +
        `A%20%26%20B%3F%20%231%20%2B%20bonus%0D%0A${encodeURIComponent("مرحبا")}%0D%0A${encodeURIComponent("中文")}` +
        `%0D%0A%0D%0A--%0D%0A${encodeURIComponent(details.replaceAll("\n", "\r\n"))}`,
    );
    expect(decodeBody(result.url)).toBe(`A & B? #1 + bonus\r\nمرحبا\r\n中文\r\n\r\n--\r\n${details.replaceAll("\n", "\r\n")}`);
    expect(result.body).toBe(`${message}\n\n--\n${details}`);
    expect(result.truncated).toBe(false);
  });

  it("omits the details and version when diagnostics are off", () => {
    const result = buildMailto({ kind: "praise", message: "   Thank you!  ", diagnostics: null });

    expect(result.subject).toBe("BookShelf – Praise");
    expect(result.body).toBe("Thank you!");
    expect(decodeBody(result.url)).toBe("Thank you!");
    expect(result.fullText).toBe("BookShelf – Praise\n\nThank you!");
  });

  it("omits an unknown version from the subject when other details are available", () => {
    const result = buildMailto({ kind: "other", message: "Hello", diagnostics: { ...diagnostics, version: null } });

    expect(result.subject).toBe("BookShelf – Other");
    expect(result.body).toContain("Version: Unknown\nPlatform: Windows");
  });

  it("shortens a 5,000-character message at a word boundary and keeps all details and clipboard text", () => {
    const message = `${"word ".repeat(999)}words`;
    const result = buildMailto({ kind: "problem", message, diagnostics });

    expect(result.url.length).toBeLessThanOrEqual(1900);
    expect(result.truncated).toBe(true);
    expect(result.body.split(shorteningNotice)[0]).toMatch(/^word(?: word)*$/);
    expect(result.body).toContain(`${shorteningNotice}\n\n--\n${details}`);
    expect(result.fullText).toBe(`BookShelf 0.5.0 – Problem\n\n${message}\n\n--\n${details}`);
  });

  it("enforces the encoded URL limit for multibyte text", () => {
    const message = "中文 مرحبا ".repeat(100).trimEnd();
    const result = buildMailto({ kind: "idea", message, diagnostics: null });

    expect(message.length).toBeLessThan(1900);
    expect(result.url.length).toBeLessThanOrEqual(1900);
    expect(result.truncated).toBe(true);
    expect(result.body).toMatch(/^中文 مرحبا /);
    expect(decodeBody(result.url)).toBe(result.body.replaceAll("\n", "\r\n"));
    expect(result.fullText).toBe(`BookShelf – Idea\n\n${message}`);
  });

  it("keeps the notice and details when the first word cannot fit", () => {
    const message = "a".repeat(5000);
    const result = buildMailto({ kind: "problem", message, diagnostics });

    expect(result.url.length).toBeLessThanOrEqual(1900);
    expect(result.truncated).toBe(true);
    expect(result.body).toBe(`${shorteningNotice.trimStart()}\n\n--\n${details}`);
    expect(result.fullText).toBe(`BookShelf 0.5.0 – Problem\n\n${message}\n\n--\n${details}`);
  });

  it("keeps the shortening boundary clear of a nearby emoji surrogate pair", () => {
    const example = buildMailto({ kind: "idea", message: `a${shorteningNotice}`, diagnostics: null });
    // Leave space for the separator and part of the encoded emoji, but not all of it.
    const prefix = "a".repeat(1900 - example.url.length - 5);
    const message = `${prefix} 😀 ${"next ".repeat(500)}`;
    const result = buildMailto({ kind: "idea", message, diagnostics: null });
    const decoded = decodeBody(result.url);

    expect(result.url.length).toBeLessThanOrEqual(1900);
    expect(result.truncated).toBe(true);
    expect(decoded).toBe(`${prefix}${shorteningNotice.replaceAll("\n", "\r\n")}`);
    expect(decoded).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(result.fullText).toBe(`BookShelf – Idea\n\n${message.trim()}`);
  });
});

describe("platformFromUserAgent", () => {
  it.each([
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8)", "Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)", "iOS"],
    ["Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X)", "iOS"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "macOS"],
    ["Mozilla/5.0 (X11; Linux x86_64)", "Linux"],
    ["Mozilla/5.0 (X11; FreeBSD amd64)", "Other"],
  ])("reduces %s to %s", (ua, platform) => {
    expect(platformFromUserAgent(ua)).toBe(platform);
  });
});

describe("collectDiagnostics", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", language: "en-US" });
    vi.mocked(getCurrentVersion).mockResolvedValue("0.5.0");
  });

  afterEach(() => {
    useSettings.setState({ values: useSettings.getInitialState().values });
    useLibrary.setState({ documents: useLibrary.getInitialState().documents });
    vi.unstubAllGlobals();
  });

  it("formats only the allowed settings and the document count", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(getBundleType).mockResolvedValue(BundleType.Nsis);
    useSettings.setState({
      values: { ...useSettings.getState().values, "appearance.textSize": "large", "appearance.direction": "rtl", "profile.name": "Sam" },
    });
    useLibrary.setState({ documents: [{ id: "one", title: "Private title", path: "C:/private/book.epub" } as Document] });

    const collected = await collectDiagnostics();
    const formatted = formatDiagnostics(collected);

    expect(collected).toEqual(diagnostics);
    expect(formatted).toBe(details);
    expect(formatted).not.toMatch(/Sam|Private title|C:\/private\/book\.epub|Mozilla/);
  });

  it("skips the bundle lookup in a regular browser", async () => {
    vi.mocked(isTauri).mockReturnValue(false);

    await expect(collectDiagnostics()).resolves.toMatchObject({ version: "0.5.0", bundle: null });
    expect(getBundleType).not.toHaveBeenCalled();
  });

  it("keeps diagnostics available when version and bundle lookups fail", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(getCurrentVersion).mockRejectedValue(new Error("Version unavailable"));
    vi.mocked(getBundleType).mockRejectedValue(new Error("Bundle unavailable"));

    await expect(collectDiagnostics()).resolves.toMatchObject({ version: null, bundle: null, platform: "Windows" });
  });
});
