// Run only on a disposable Android emulator. Each sample restarts BookShelf.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const serial = process.argv[2];
if (!/^emulator-\d+$/.test(serial ?? "")) throw new Error("Pass an emulator serial from adb devices.");
const mode = process.argv[3] ?? "--cold";
if (!["--cold", "--replace", "--replace-launcher", "--recreate"].includes(mode) || process.argv.length > 4) {
  throw new Error("Expected an emulator serial and optionally --cold, --replace, --replace-launcher or --recreate.");
}
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = sdk ? join(sdk, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb") : "adb";
const pkg = "app.bookshelf.desktop";
const run = (...args) => execFileSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout: 180000 }).trim();
const shell = (cmd) => run("shell", cmd);
if (shell("getprop ro.kernel.qemu") !== "1" && shell("getprop ro.boot.qemu") !== "1") throw new Error("Expected an emulator.");
if (!shell("dumpsys package " + pkg).includes("DEBUGGABLE")) throw new Error("Install a BookShelf debug build first.");

function latestPaint() {
  const line = shell("run-as " + pkg + " grep 'library first paint' bookshelf.log 2>/dev/null | tail -1");
  return /^(\d+) BookShelf (\S+) library first paint (\d+) ms$/.exec(line);
}
const pid = () => shell("pidof -s " + pkg + " || true");
const focused = () => shell("dumpsys window | grep mCurrentFocus").includes(pkg + "/");

async function launch(previous, index) {
  const intent = mode === "--replace-launcher" ? "-a android.intent.action.MAIN -c android.intent.category.LAUNCHER " : "";
  const start = shell("am start -W " + intent + "-n " + pkg + "/.MainActivity");
  if (!start.includes("Status: ok")) throw new Error(start);
  const deadline = Date.now() + 45000;
  let match;
  let processId;
  do {
    await sleep(750);
    const current = pid();
    if (processId && current !== processId) throw new Error("Lost process " + processId + " before paint");
    processId = current;
    match = latestPaint();
  } while ((!match || match[1] === previous?.[1]) && Date.now() < deadline);
  if (!processId || !match || match[1] === previous?.[1]) throw new Error("No fresh first paint event for launch " + index);
  const ms = Number(match[3]);
  console.log("Launch", index, "PID", processId, "version", match[2], "first paint", ms, "ms");
  await sleep(mode === "--cold" ? 1500 : 15000);
  if (pid() !== processId || !focused()) throw new Error("Lost process or foreground window after paint");
  return ms;
}

async function checkLibrary(processId) {
  const { chromium } = await import("@playwright/test");
  const port = run("forward", "tcp:0", "localabstract:webview_devtools_remote_" + processId);
  try {
    const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 15000 });
    try {
      const pages = browser
        .contexts()
        .flatMap((ctx) => ctx.pages())
        .filter((page) => new URL(page.url()).hostname === "tauri.localhost");
      if (pages.length !== 1) throw new Error("Expected one BookShelf WebView, found " + pages.length);
      await pages[0].locator("button:visible").first().waitFor({ timeout: 15000 });
      return await pages[0].evaluate(async () => {
        const docs = await Promise.race([
          window.__TAURI_INTERNALS__.invoke("list_documents"),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Native library request timed out")), 8000)),
        ]);
        return docs
          .map((doc) => doc.id)
          .sort()
          .join(",");
      });
    } finally {
      await browser.close();
    }
  } finally {
    run("forward", "--remove", "tcp:" + port);
  }
}

if (mode === "--recreate") {
  // Repeat the update manager's CLEAR_TASK launch independently of install timing.
  const original = pid();
  if (!original || !focused()) throw new Error("Open the library on a disposable emulator first.");
  const library = await checkLibrary(original);
  const since = shell("date +%s");
  const result = shell("am start -W -f 0x10008000 -n " + pkg + "/.MainActivity");
  if (!result.includes("Status: ok")) throw new Error(result);
  await sleep(15000);
  const events = shell("logcat -b events -t " + since + ".000 -v threadtime | grep -F " + pkg + " || true");
  if (!events.includes("clear-task-all") || !events.includes("wm_on_destroy_called")) throw new Error("Activity replacement not observed");
  if (pid() !== original || !focused()) throw new Error("Lost BookShelf during activity replacement");
  if ((await checkLibrary(original)) !== library) throw new Error("Library changed during activity replacement");
  console.log("Activity replaced, PID", original, "retained one responsive WebView and the same book IDs");
} else if (mode === "--cold") {
  const samples = [];
  for (let i = 1; i <= 5; i++) {
    shell("am force-stop " + pkg);
    samples.push(await launch(latestPaint(), i));
  }
  console.log("Series", samples.join(","), "median", [...samples].sort((a, b) => a - b)[2], "ms");
} else {
  // Reproduce the race with Android restoring an already foreground task.
  if (!focused()) throw new Error("Open the debug app on a disposable emulator before replacing it.");
  const apk = fileURLToPath(
    new URL("../src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk", import.meta.url),
  );
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(apk)) digest.update(chunk);
  console.log(mode, "SHA-256", digest.digest("hex"), "prior PID", pid());
  const previous = latestPaint();
  const since = shell("date +%s");
  try {
    if (!run("install", "-r", apk).includes("Success")) throw new Error("In-place debug install failed");
    await launch(previous, 1);
    console.log("Same process and foreground window 15 seconds after paint");
  } finally {
    // Report lifecycle event names and process IDs only. Intents can include private file paths.
    const events = shell("logcat -b events -t " + since + ".000 -v threadtime | grep -F " + pkg + " || true");
    for (const line of events.split(/\r?\n/)) {
      const event = line.match(
        /^\S+\s+(\S+)\s+(\d+)\s+\d+\s+\w\s+(wm_on_\w+_called|wm_finish_activity|am_kill|am_proc_died|am_crash|am_anr)\s*:/,
      );
      if (event) console.log(event[1], "emitter PID", event[2], event[3], line.includes("clear-task-all") ? "CLEAR_TASK" : "");
    }
    console.log(shell("dumpsys activity exit-info " + pkg + " | grep -F 'process=" + pkg + " ' | head -3"));
  }
}
