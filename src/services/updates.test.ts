import { describe, expect, it } from "vitest";
import { parseDigest, pickApkAsset, staleApks } from "./updates";

const HEX = "a".repeat(64);
const download = (name: string) => `https://github.com/Moazislam/Bookshelf/releases/download/v0.4.0/${name}`;
const asset = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  digest: `sha256:${HEX}`,
  browser_download_url: download(name),
  ...extra,
});

describe("parseDigest", () => {
  it("returns lowercase hex for a sha256 digest", () => {
    expect(parseDigest(`sha256:${HEX.toUpperCase()}`)).toBe(HEX);
  });

  it.each([undefined, null, "", "sha1:abc", `md5:${HEX}`, "sha256:abc", `sha256:${"g".repeat(64)}`, 5])("rejects %s", (value) => {
    expect(parseDigest(value)).toBeNull();
  });
});

describe("pickApkAsset", () => {
  it("picks the release APK and never the debug one", () => {
    const assets = [
      asset("BookShelf_v0.4.0_android-debug.apk"),
      asset("BookShelf_v0.4.0_android.apk"),
      asset("BookShelf_v0.4.0_x64-setup.exe"),
    ];
    expect(pickApkAsset(assets, "0.4.0")).toEqual({
      url: download("BookShelf_v0.4.0_android.apk"),
      sha256: HEX,
      fileName: "BookShelf_v0.4.0_android.apk",
    });
  });

  it("returns null when only a debug APK exists", () => {
    expect(pickApkAsset([asset("BookShelf_v0.4.0_android-debug.apk")], "0.4.0")).toBeNull();
  });

  it("ignores an APK for another version", () => {
    expect(pickApkAsset([asset("BookShelf_v0.3.1_android.apk")], "0.4.0")).toBeNull();
  });

  it("falls back when the digest is missing or the URL is not a GitHub release download", () => {
    const name = "BookShelf_v0.4.0_android.apk";
    expect(pickApkAsset([asset(name, { digest: null })], "0.4.0")).toBeNull();
    expect(
      pickApkAsset(
        [asset(name, { browser_download_url: `http://github.com/Moazislam/Bookshelf/releases/download/v0.4.0/${name}` })],
        "0.4.0",
      ),
    ).toBeNull();
    expect(pickApkAsset([asset(name, { browser_download_url: `https://example.com/${name}` })], "0.4.0")).toBeNull();
    expect(pickApkAsset(undefined, "0.4.0")).toBeNull();
  });
});

describe("staleApks", () => {
  it("keeps an APK newer than the running version and drops one it already includes", () => {
    const files = ["BookShelf_v0.3.1_android.apk", "BookShelf_v0.4.0_android.apk", "BookShelf_v0.5.0_android.apk"];
    expect(staleApks(files, "0.4.0")).toEqual(["BookShelf_v0.3.1_android.apk", "BookShelf_v0.4.0_android.apk"]);
  });

  it("drops partial downloads and unrecognised files", () => {
    expect(staleApks(["BookShelf_v0.5.0_android.apk.part", "notes.txt", "BookShelf_vbad_android.apk"], "0.4.0")).toEqual([
      "BookShelf_v0.5.0_android.apk.part",
      "notes.txt",
      "BookShelf_vbad_android.apk",
    ]);
  });

  it("treats a prerelease as older than its release", () => {
    expect(staleApks(["BookShelf_v0.4.0-beta.1_android.apk"], "0.4.0")).toHaveLength(1);
    expect(staleApks(["BookShelf_v0.4.0_android.apk"], "0.4.0-beta.1")).toHaveLength(0);
  });
});
