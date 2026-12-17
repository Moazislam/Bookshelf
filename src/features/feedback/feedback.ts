import { getBundleType } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentVersion } from "@/services/updates";
import { useLibrary } from "@/stores/library";
import { useSettings } from "@/stores/settings";

export const FEEDBACK_EMAIL = "bookshelf.feedback@gmail.com";

export type FeedbackKind = "problem" | "idea" | "praise" | "other";

export const KIND_LABEL: Record<FeedbackKind, string> = {
  problem: "Problem",
  idea: "Idea",
  praise: "Praise",
  other: "Other",
};

export interface Diagnostics {
  version: string | null;
  platform: "Windows" | "macOS" | "Android" | "Linux" | "iOS" | "Other";
  bundle: string | null;
  language: string;
  textSize: string;
  direction: string;
  documents: number;
}

export function platformFromUserAgent(ua: string): Diagnostics["platform"] {
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "iOS";
  if (/Windows/i.test(ua)) return "Windows";
  if (/\bMac(?:intosh)?\b/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Other";
}

export async function collectDiagnostics(): Promise<Diagnostics> {
  const [version, bundle] = await Promise.all([
    getCurrentVersion().catch(() => null),
    isTauri() ? getBundleType().catch(() => null) : null,
  ]);
  const { values } = useSettings.getState();

  return {
    version,
    platform: platformFromUserAgent(navigator.userAgent),
    bundle,
    language: navigator.language,
    textSize: values["appearance.textSize"],
    direction: values["appearance.direction"],
    documents: useLibrary.getState().documents.length,
  };
}

export function formatDiagnostics(d: Diagnostics): string {
  return [
    `Version: ${d.version ?? "Unknown"}`,
    `Platform: ${d.platform}`,
    `Bundle: ${d.bundle ?? "Unknown"}`,
    `Language: ${d.language}`,
    `Text size: ${d.textSize}`,
    `Direction: ${d.direction}`,
    `Documents: ${d.documents}`,
  ].join("\n");
}

export interface MailtoResult {
  url: string;
  subject: string;
  body: string;
  fullText: string;
  truncated: boolean;
}

const MAILTO_LIMIT = 1900;
const SHORTENING_NOTICE = "… (message shortened – the full text is on your clipboard)";

function encodeMailtoBody(body: string): string {
  // In Unicode mode this range matches only unpaired surrogates.
  return encodeURIComponent(body.replace(/[\uD800-\uDFFF]/gu, "\uFFFD").replace(/\r\n?|\n/g, "\r\n"));
}

export function buildMailto(input: { kind: FeedbackKind; message: string; diagnostics: Diagnostics | null }): MailtoResult {
  const { kind, diagnostics } = input;
  const message = input.message.trim();
  const version = diagnostics?.version?.trim();
  const versionSuffix = version && version.toLowerCase() !== "unknown" ? ` ${version}` : "";
  const subject = `BookShelf${versionSuffix} – ${KIND_LABEL[kind]}`;
  const details = diagnostics ? `\n\n--\n${formatDiagnostics(diagnostics)}` : "";
  const fullBody = message + details;
  const fullText = `${subject}\n\n${fullBody}`;
  const urlPrefix = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=`;
  const toUrl = (body: string) => urlPrefix + encodeMailtoBody(body);
  const fullUrl = toUrl(fullBody);
  if (fullUrl.length <= MAILTO_LIMIT) {
    return { url: fullUrl, subject, body: fullBody, fullText, truncated: false };
  }

  let body = SHORTENING_NOTICE + details;
  let url = toUrl(body);
  if (url.length > MAILTO_LIMIT) throw new RangeError("Feedback details exceed the email link limit");

  // Segment offsets are safe to use with slice and include boundaries in languages without spaces.
  const wordStarts =
    typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "word" }).segment(message), ({ index }) => index)
      : Array.from(message.matchAll(/\S+/gu), ({ index }) => index);
  let low = 1;
  let high = wordStarts.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const prefix = message.slice(0, wordStarts[middle]).trimEnd();
    const candidateBody = `${prefix}\n\n${SHORTENING_NOTICE}${details}`;
    const candidateUrl = toUrl(candidateBody);
    if (candidateUrl.length <= MAILTO_LIMIT) {
      body = candidateBody;
      url = candidateUrl;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return { url, subject, body, fullText, truncated: true };
}
