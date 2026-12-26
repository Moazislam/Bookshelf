import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";

const open = (page: Page, route = "") => page.goto("/e2e/fixture.html#/" + route);
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}

test.describe("Android startup", () => {
  test.use({ userAgent: "Mozilla/5.0 (Linux; Android 17) Chrome/145 Mobile", viewport: { width: 390, height: 844 } });

  for (const [route, module] of [
    ["library", "Library"],
    ["read/0", "Reader"],
  ]) {
    test(`cold ${module} route shows loading feedback until the page arrives`, async ({ page }) => {
      const warnings: string[] = [];
      page.on("console", (message) => {
        if (message.text().includes("HydrateFallback")) warnings.push(message.text());
      });
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => (release = resolve));
      let requested = false;
      await page.route(
        (url) => url.pathname === `/src/pages/${module}/index.tsx`,
        async (request) => {
          requested = true;
          await blocked;
          await request.continue();
        },
      );
      const loading = page.getByRole("status", { name: "Loading", exact: true });
      try {
        await page.goto("/e2e/fixture.html#/" + route, { waitUntil: "commit" });
        await expect.poll(() => requested).toBe(true);
        await expect(loading).toBeInViewport();
        if (module === "Library") await expect(page.getByRole("button", { name: "Search your library" })).toBeVisible();
        await capture(page, `cold-${module}`);
      } finally {
        release();
      }
      await expect(loading).toHaveCount(0);
      if (module === "Library") await expect(page.getByRole("button", { name: "Open A Room by the Sea" })).toBeVisible();
      else await expect(page.locator("mark").first()).toContainText("second door");
      expect(warnings).toEqual([]);
    });
  }

  test("fast loads mount the library directly and report its first paint once", async ({ page }) => {
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector('[aria-label="Opening your library"]')) document.body.dataset.sawSkeleton = "yes";
      }).observe(document, { childList: true, subtree: true });
    });
    await open(page);
    const body = page.locator("body");
    await expect(body).toHaveAttribute("data-books-at-paint", /^[1-9]/);
    await expect(body).not.toHaveAttribute("data-saw-skeleton", "yes");
    await expect(body).toHaveAttribute("data-paint-count", "1");
  });

  test("a stalled read shows the shell without signalling ready", async ({ page }) => {
    await page.goto("/e2e/fixture.html?stall#/");
    const body = page.locator("body");
    await expect(page.getByRole("status", { name: "Opening your library" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Search your library" })).toBeVisible();
    await expect(body).not.toHaveAttribute("data-paint-count");
    await capture(page, "startup-pending");
    await page.evaluate(() => window.dispatchEvent(new Event("resume-library")));
    await expect(body).toHaveAttribute("data-books-at-paint", /^[1-9]/);
    await expect(body).toHaveAttribute("data-paint-count", "1");
    await capture(page, "startup-ready");
  });

  test("a failed read reports an error without recording a successful paint", async ({ page }) => {
    await page.goto("/e2e/fixture.html?fail-load#/");
    await expect(page.getByRole("alert")).toHaveText("Could not load your library");
    await expect(page.locator("body")).not.toHaveAttribute("data-paint-count");
  });
});

for (const [width, rtl] of [
  [390, false],
  [390, true],
  [320, true],
  [640, false],
] as const) {
  test("floating Add books clears the weekly figures at " + width + (rtl ? " large RTL" : ""), async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
    await page.goto("/e2e/fixture.html" + (rtl ? "?large" : "") + "#/");
    const main = page.getByRole("main");
    const add = page.getByRole("button", { name: "Add books", exact: true });
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(page.locator("html")).toHaveAttribute("dir", rtl ? "rtl" : "ltr");
    await expect(add).toHaveCount(1);
    const tile = main.getByText("Pages read", { exact: true }).locator("..");
    await expect(tile.locator("bdi").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const tabs = (await nav.boundingBox())!;
    const button = (await add.boundingBox())!;
    expect(button.height).toBe(56);
    expect(tabs.y - button.y - button.height).toBeCloseTo(16);
    expect(rtl ? button.x : tabs.width - button.x - button.width).toBeCloseTo(16);
    const scroll = (await main.boundingBox())!;
    // The page runs behind the floating dock.
    expect(scroll.y + scroll.height).toBeCloseTo(tabs.y + tabs.height);
    // Approach from below to put the expanded pill alongside the statistic.
    const row = (await tile.boundingBox())!;
    const top = row.y + row.height / 2 - button.y - button.height / 2;
    await main.evaluate((el, y) => (el.scrollTop = y + 100), top);
    await expect.poll(async () => (await add.boundingBox())!.width).toBe(56);
    await main.evaluate((el, y) => (el.scrollTop = y), top);
    await expect.poll(async () => (await add.boundingBox())!.width).toBe(button.width);
    for (const label of ["Pages read", "Completed", "Highlights"]) {
      const bounds = await main
        .getByText(label, { exact: true })
        .locator("..")
        .evaluate((el) =>
          [el.firstElementChild!, ...el.querySelectorAll("bdi")].map((field) => {
            const range = document.createRange();
            range.selectNodeContents(field);
            return range.getBoundingClientRect().toJSON();
          }),
        );
      if (label === "Pages read") {
        expect(bounds[1].top).toBeLessThan(button.y + button.height);
        expect(bounds[1].bottom).toBeGreaterThan(button.y);
      }
      for (const field of bounds) {
        const clearance = rtl ? field.left - button.x - button.width : button.x - field.right;
        expect(clearance, label).toBeGreaterThanOrEqual(8);
      }
    }
    await capture(page, "add-stats-" + width + (rtl ? "-rtl" : ""));
  });
}

test("short phone Library leaves books reachable above Add books", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/fixture.html?large#/library");
  const first = page.locator("main [data-book-target]").first();
  await first.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(first).toBeInViewport();
  await capture(page, "add-short");
  await first.click({ trial: true, timeout: 4000 });
});

test("phone Add books stays out of sheets and selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "library");
  const add = page.locator('[data-tour="add"]');
  const main = page.locator("#main-scroll");
  await expect(add).toBeVisible();
  await main.evaluate((el) => (el.scrollTop = 120));
  const height = await main.evaluate((el) => el.clientHeight);
  await page.getByRole("button", { name: "Filters" }).click();
  await expect(add).toBeHidden();
  expect(await main.evaluate((el) => el.clientHeight)).toBe(height);
  await page.keyboard.press("Escape");
  await expect(add).toBeVisible();
  await main.evaluate((el) => (el.scrollTop = 0));
  await page.getByRole("button", { name: "Select", exact: true }).first().click();
  await expect(add).toBeHidden();
  await page.getByRole("button", { name: "Deselect", exact: true }).first().click();
  await expect(add).toBeVisible();
});

test("import shows per-file recovery and keeps phone content visible", async ({ page }) => {
  await open(page);
  await expect(page.getByText("Pages read", { exact: true }).first()).toBeVisible();
  await capture(page, "dashboard");
  await page.getByRole("button", { name: "Add books" }).click();
  await page.getByText("Browse files").click();
  await page.getByText("Browse folders").click();
  const folder = "C:/Documents/Reading group/Shared reference library/December selections/";
  const paths = [folder + "sample.txt", folder + "Books"];
  for (const path of paths) {
    const row = page.getByRole("dialog").getByText(path.slice(folder.length), { exact: true });
    await expect(page.getByRole("button", { name: "Remove " + path, exact: true })).toBeVisible();
    expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  }
  const location = page.getByText(folder.slice(0, -1), { exact: true });
  await expect(location).toHaveCount(2);
  await expect(page.getByText("2 items selected")).toBeVisible();
  await page.getByRole("checkbox", { name: /Copy into/ }).check();
  await capture(page, "mixed-import");
  await page.getByText("Import selection").click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("importRequest") ?? "null")))
    .toMatchObject({ paths, copyOnImport: true });
  await page.getByRole("button", { name: "Background task errors" }).click();
  await expect(page.getByText("broken.pdf", { exact: true })).toBeVisible();
  await expect(page.getByText("Retry", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  // Wait for the phone header to replace the desktop Add books action.
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  const add = page.getByRole("button", { name: "Add books", exact: true });
  await expect(add).toHaveCSS("height", "56px");
  await expect
    .poll(async () => {
      await page.locator("#main-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
      const end = await page.locator("#main-scroll > div").first().boundingBox();
      return (await add.boundingBox())!.y - (end!.y + end!.height);
    })
    .toBeGreaterThanOrEqual(0);
  await capture(page, "phone");
});

test("phone import errors leave Activity reachable and retryable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "library");
  await page.getByRole("button", { name: "Add books" }).click();
  const notice = page.locator('[data-sonner-toast][data-type="error"]');
  const activity = page.getByRole("button", { name: "Background task errors" });
  await expect(notice).toContainText("broken.pdf");
  const button = await activity.boundingBox();
  await expect.poll(async () => (await notice.boundingBox())?.y).toBeGreaterThanOrEqual(button!.y + button!.height);
  await activity.click();
  await expect(notice).toBeHidden();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await activity.click();
  await expect(page.getByText("broken.pdf", { exact: true })).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await retry.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByText("Still invalid", { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(1);
  await expect(page.getByText("Invalid PDF", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("importCount"))).toBe("2");
  await capture(page, "phone-retry");
});

test("read sample and locate its highlight", async ({ page }) => {
  await open(page, "read/0");
  await expect(page.locator("mark").first()).toContainText("second door");
  for (const tab of ["Contents", "Bookmarks", "Search"]) {
    const button = page.getByRole("button", { name: tab, exact: true });
    await expect(button).toBeVisible();
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  }
  await capture(page, "reader");
});

for (const layout of ["grid", "list"]) {
  test(`keyboard return restores the activated ${layout} book without stealing pointer focus`, async ({ page }) => {
    await open(page, "library");
    await expect(page.locator("body")).toHaveAttribute("data-paint-count", "1");
    if (layout === "list") {
      const list = page.getByRole("radio", { name: "List view" });
      await list.click();
      await expect(list).toBeChecked();
      await expect(page.getByText("Author", { exact: true })).toBeVisible();
    }
    const book = page.getByRole("button", { name: "Open A Room by the Sea", exact: true });
    const back = page.getByRole("button", { name: "Back", exact: true });
    await book.press("Enter");
    await expect(back).toBeVisible();
    await back.press("Enter");
    await expect(book).toBeFocused();
    await book.click();
    await back.click();
    await expect(book).toBeVisible();
    await expect(book).not.toBeFocused();
  });
}

test.describe("Android accessibility navigation", () => {
  test.use({ userAgent: "Mozilla/5.0 (Linux; Android 17) Chrome/145 Mobile", viewport: { width: 390, height: 844 }, hasTouch: true });

  test("Back restores a mouse click on the focused book but not a touchscreen tap", async ({ page }) => {
    await open(page, "library");
    const book = page.locator("[data-book-target]").first();
    await expect(book).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(book).toBeFocused();
    // Android WebView delivered TalkBack's double-tap as a mouse click on the focused title.
    await book.click();
    const back = page.getByRole("button", { name: "Back", exact: true });
    await expect(back).toBeVisible();
    await page.goBack();
    await expect(book).toBeFocused();
    await book.tap();
    await expect(back).toBeVisible();
    await page.goBack();
    await expect(book).toBeVisible();
    await expect(book).not.toBeFocused();
  });
});

test("file drops only reach the mounted library shell", async ({ page }) => {
  const path = "C:/Documents/Reading group/notes.txt";
  const drop = () =>
    page.evaluate(async (file) => {
      const { invoke } = (window as Window & { __TAURI_INTERNALS__: { invoke(cmd: string, args: unknown): Promise<void> } })
        .__TAURI_INTERNALS__;
      await invoke("plugin:event|emit", { event: "tauri://drag-drop", payload: { paths: [file], position: { x: 450, y: 300 } } });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, path);
  await open(page, "library");
  await page.locator("[data-book-target]").first().press("Enter");
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Add books", exact: true });
  await drop();
  await expect(dialog).toHaveCount(0);
  await back.click();
  await expect(page.locator("[data-book-target]").first()).toBeVisible();
  const add = page.getByRole("button", { name: "Add books", exact: true });
  await add.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await drop();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("notes.txt", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Remove " + path, exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Import selection" }).press("Enter");
  await expect(add).toBeFocused();
});

test("search and clear a book filter", async ({ page }) => {
  await open(page, "library");
  await expect(page.locator("[data-book-target]").first()).toBeVisible();
  await capture(page, "library");
  await page.keyboard.press("Tab");
  await expect(page.getByText("Skip to books")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-book-target]").first()).toBeFocused();
  await page.getByText("Search documents, notes, highlights…").click();
  await page.getByPlaceholder("Search books, notes and highlights…").fill("the");
  await expect(page.getByText(/\d+ shown/)).toBeVisible();
  const count = await page.getByText(/\d+ shown/).textContent();
  await page.getByLabel("Book", { exact: true }).selectOption("0");
  await expect(page.getByText("1 shown")).toBeVisible();
  await page.getByText("Clear filters").click();
  await expect(page.getByText(count!, { exact: true })).toBeVisible();
});

test("backup and restore compare counts and show partial success", async ({ page }) => {
  await open(page, "settings");
  await page.getByText("Data & backup", { exact: true }).first().click();
  await page.getByRole("button", { name: /Create backup/ }).click();
  await expect(page.getByText(/Last recorded backup/)).toBeVisible();
  await page.getByRole("button", { name: "Restore…" }).click();
  await expect(page.getByText(/12 books.*3 books/)).toBeVisible();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText(/Covers that could not be restored include cover.jpg/)).toBeVisible();
  await expect(page.getByText("Library restored with missing covers")).toBeVisible();
});

test("short desktop restore keeps the safety warning visible before confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 360 });
  await page.goto("/e2e/fixture.html#/settings");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("restore");
  await page.getByRole("button", { name: "Restore…" }).click();
  const warning = page.getByText(/Replace your current library.*library.before-restore.db/);
  await expect(warning).toBeAttached();
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: test.info().outputPath("preview.png"), animations: "disabled" });
  expect((await warning.boundingBox())?.width).toBeGreaterThan(100);
  await expect(warning).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText(/Restored 3 books/)).toHaveCount(0);
});

test("restore explains a reused book path and a missing cover together", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixture.html?relink#/settings");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("restore");
  await page.getByRole("button", { name: "Restore…" }).click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText(/One file path now belongs to a different book.*Reimport.*cover.jpg/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload" })).toBeInViewport();
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: test.info().outputPath("relink.png"), animations: "disabled" });
});

test("settings and statistics", async ({ page }) => {
  await open(page, "settings");
  await page.getByRole("searchbox").fill("text size");
  await expect(page.getByText(/Zoom changes book pages/)).toBeVisible();
  await open(page, "stats");
  await expect(page.getByText("Last 7 days")).toBeVisible();
  await capture(page, "statistics");
  await page.getByRole("radio", { name: "Year", exact: true }).click();
  await expect(page.getByText("Last 365 days")).toBeVisible();
});

test("queue order survives a reload", async ({ page }) => {
  const queue = page.getByRole("list", { name: "Reading queue" }).getByRole("listitem");
  await open(page);
  await expect(page.getByText("Line up what you'll read next")).toBeVisible();
  await page.getByRole("button", { name: "Add to reading queue" }).click();
  for (const title of ["The Night Library", "A Room by the Sea", "A Field Guide to Clouds", "The Glass Orchard", "Travels in Upper Egypt"])
    await page.getByRole("button", { name: `Add ${title} to queue` }).click();
  await page.keyboard.press("Escape");
  await page.getByLabel("Move up A Room by the Sea").click();
  await page.reload();
  await expect(queue).toHaveCount(5);
  await expect(page.getByRole("link", { name: /Next.*A Room by the Sea/ })).toBeVisible();
  await page.goto("/e2e/fixture.html?finished#/");
  await expect(queue).toHaveCount(4);
  await expect(page.getByRole("link", { name: /Next.*The Night Library/ })).toBeVisible();
  await page.getByLabel("Move up A Field Guide to Clouds").click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("queue") ?? "[]"))).toEqual(["1", "2", "0", "3", "4"]);
  await page.getByLabel("Remove The Glass Orchard from queue").click();
  await expect(queue).toHaveCount(3);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(queue).toHaveCount(4);
  await open(page);
  await expect(queue).toHaveCount(5);
  await expect(page.getByRole("link", { name: /Next.*A Room by the Sea/ })).toBeVisible();
  await queue.filter({ hasText: "Travels in Upper Egypt" }).dragTo(queue.first());
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("queue") ?? "[]"))).toEqual(["4", "1", "2", "0", "3"]);
  await expect(page.getByRole("link", { name: /Next.*Travels in Upper Egypt/ })).toBeVisible();
});

test("welcome takes precedence over release notes and opens sample", async ({ page }) => {
  await page.goto("/e2e/fixture.html?fresh#/");
  await expect(page.getByText("Welcome to BookShelf", { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog").filter({ hasText: /What.s new/i })).toHaveCount(0);
  await page.getByText("Open The Night Library").click();
  await expect(page.locator("mark").first()).toContainText("second door");
  const coach = page.getByText("Contents and navigation", { exact: true });
  await expect(coach).toBeVisible();
  await page.getByRole("button", { name: "Skip tour" }).click();
  await expect
    .poll(() => page.evaluate(() => [sessionStorage.getItem("tour"), sessionStorage.getItem("readerTourSeen")]))
    .toEqual(["done", "true"]);
  await page.reload();
  await expect(page.locator("mark").first()).toContainText("second door");
  await expect(coach).toHaveCount(0);
  await page.goto("/e2e/fixture.html?fresh#/");
  await page.reload();
  await expect(page.getByText("Pages read", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Welcome to BookShelf", { exact: true })).toHaveCount(0);
});

test("skipping Welcome leaves the sample unopened and the reader tour off", async ({ page }) => {
  await page.goto("/e2e/fixture.html?fresh#/");
  await page.getByRole("button", { name: "Skip", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => [sessionStorage.getItem("tour"), sessionStorage.getItem("sample")]))
    .toEqual(["skipped", null]);
  await page.reload();
  await expect(page.getByText("Welcome to BookShelf", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Skip tour" })).toHaveCount(0);
});

test.describe("PDF spread swipes", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("changing direction reverses both swipes only for spreads", async ({ page }) => {
    const pdf = pdfWithPages(Array(6).fill("80 150 240 200 re f"));
    await page.route("**/doc/0", (route) =>
      route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
    );
    await page.goto("/e2e/fixture.html?pdf#/read/0");
    const input = page.getByLabel("Go to page", { exact: true });
    await expect(input).toHaveValue("1");
    const settings = async () => {
      await page.locator("#reader-controls").click();
      await page.getByText("Display settings", { exact: true }).filter({ visible: true }).first().click();
    };
    const toggle = async (name: string) => page.getByRole("switch", { name, exact: true }).click();
    const touch = await page.context().newCDPSession(page);
    const swipe = async (right: boolean, expected: string) => {
      const x = right ? 95 : 295;
      // CDP sends input immediately, even while the closing settings sheet still covers the reader.
      await page.waitForFunction((x) => document.elementFromPoint(x, 390)?.closest(".pdf-scroll") != null, x);
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: 390 }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 390 - x, y: 390 }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(input).toHaveValue(expected);
    };
    await settings();
    await page.getByText("Single page", { exact: true }).click();
    await toggle("Two-page spread");
    await toggle("Cover page on its own");
    await page.keyboard.press("Escape");
    await swipe(false, "3");
    await swipe(true, "1");
    await settings();
    await toggle("Right-to-left spreads");
    await page.keyboard.press("Escape");
    await swipe(true, "3");
    await swipe(false, "1");
    await settings();
    await toggle("Two-page spread");
    await page.keyboard.press("Escape");
    await swipe(false, "2");
    await swipe(true, "1");
    const viewport = page.locator(".pdf-scroll");
    for (let i = 0; i < 6 && (await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)) < 150; i++) {
      const width = await viewport.evaluate((el) => el.scrollWidth);
      await page.keyboard.press("Control+=");
      await expect.poll(() => viewport.evaluate((el) => el.scrollWidth)).toBeGreaterThan(width);
    }
    await viewport.evaluate((el) => (el.scrollLeft = 0));
    await swipe(false, "1");
    await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(10);
    await expect(input).toHaveValue("1");
  });
});

function twoColumnPdf(single = false) {
  const ink = Array.from({ length: 32 }, (_, i) =>
    (single ? [80] : [60, 220]).map((x) => x + " " + (60 + i * 12) + (single ? " 240 4 re f" : " 120 4 re f")).join("\n"),
  ).join("\n");
  return pdfWithPages([ink]);
}

function pdfWithPages(streams: string[]) {
  const kids = streams.map((_, i) => 3 + i * 2 + " 0 R").join(" ");
  const font = 3 + streams.length * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + streams.length + " /Kids [" + kids + "] >>",
    ...streams.flatMap((ink, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`,
      "<< /Length " + ink.length + " >>\nstream\n" + ink + "\nendstream",
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  let xref = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });
  return pdf + xref + "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF";
}

function savedPdfTrim(page: Page) {
  return page.evaluate(() => (JSON.parse(sessionStorage.getItem("trim") ?? "{}") as Record<string, number>)["0"]);
}

for (const width of [1440, 1024, 390])
  test("PDF navigation at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route("**/doc/0", (route) =>
      route.fulfill({ body: twoColumnPdf(), contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
    );
    await page.goto("/e2e/fixture.html?pdf#/read/0");
    await expect(page.locator(".pdf-base-canvas").first()).toBeAttached();
    const contents = page.getByRole("button", { name: "Contents", exact: true });
    if (!(await contents.isVisible())) {
      if (width === 390) await page.locator("#reader-controls").click();
      await page
        .getByText("Contents & bookmarks", { exact: true })
        .or(page.getByRole("button", { name: /Contents & bookmarks/ }))
        .first()
        .click();
    }
    for (const name of ["Contents", "Pages", "Bookmarks", "Search"]) {
      const tab = page.getByRole("button", { name, exact: true });
      await expect(tab).toBeInViewport({ ratio: 1 });
      expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
      await tab.focus();
      await page.keyboard.press("Enter");
    }
    await capture(page, "pdf-" + width);
    if (width === 1440) {
      await page.getByRole("button", { name: "Display settings" }).click();
      await page.getByRole("button", { name: "Detect margins", exact: true }).click();
      await expect(page.getByText(/Trim side margins.*1[23]%/)).toBeVisible();
    }
  });

test("RTL large text clears the phone button and opens backup settings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixture.html?large#/");
  const reminder = page.getByText("Back up your library", { exact: true });
  await expect(reminder).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.locator("#main-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
  const end = await page.locator("#main-scroll > div").first().boundingBox();
  const add = await page.getByRole("button", { name: "Add books" }).boundingBox();
  expect(end!.y + end!.height).toBeLessThanOrEqual(add!.y);
  await capture(page, "rtl-large");
  await reminder.click();
  await expect(page.getByText(/Backup recommended/)).toBeVisible();
});

async function serveLargePdf(page: Page, scan = false) {
  const size = 210 * 1024 * 1024;
  const stream = "BT /F1 14 Tf 40 120 Td (Lantern) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] /MediaBox [0 0 400 500] >>",
    "<< /Type /Page /Parent 2 0 R >>",
    "<< /Type /Page /Parent 2 0 R >>",
    "<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  if (scan) {
    // Raster only. The PDF contains no embedded text for the indexer to find.
    const pixels = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 900;
      canvas.height = 180;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 900, 180);
      ctx.font = "bold 80px Arial";
      ctx.fillStyle = "black";
      ctx.fillText("Lantern Library", 100, 120);
      return canvas.toDataURL("image/jpeg", 0.95).split(",")[1];
    });
    const hex = Buffer.from(pixels, "base64").toString("hex") + ">";
    const image = "q 360 0 0 72 20 210 cm /Scan Do Q";
    objs[4] = "<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /XObject << /Scan 7 0 R >> >> >>";
    objs[5] = "<< /Length " + image.length + " >>\nstream\n" + image + "\nendstream";
    objs[6] =
      "<< /Type /XObject /Subtype /Image /Width 900 /Height 180 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter [/ASCIIHexDecode /DCTDecode] /Length " +
      hex.length +
      " >>\nstream\n" +
      hex +
      "\nendstream";
  }
  let head = "%PDF-1.4\n",
    tail = "xref\n0 8\n0000000000 65535 f \n";
  objs.forEach((obj, i) => {
    tail += String(head.length).padStart(10, "0") + " 00000 n \n";
    head += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });
  // An unused binary stream keeps the test sparse without forcing the PDF
  // tokenizer to read hundreds of megabytes of contiguous whitespace.
  const prefix = "8 0 obj\n<< /Length 000000000 >>\nstream\n";
  const suffix = "\nendstream\nendobj\n";
  tail = tail.replace("0 8\n", "0 9\n") + String(head.length).padStart(10, "0") + " 00000 n \n";
  head += prefix.replace("000000000", String(size - 512 - head.length - prefix.length - suffix.length));
  tail = suffix + tail;
  tail += "trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n" + (size - 512 + suffix.length) + "\n%%EOF";
  let fail = !scan;
  await page.route("**/doc/0", (route) => {
    const [, a, b] = route
      .request()
      .headers()
      .range.match(/bytes=(\d+)-(\d+)/)!;
    const start = Number(a),
      end = Number(b);
    const headers = { "Access-Control-Allow-Origin": "*", "Content-Range": "bytes " + a + "-" + b + "/" + size };
    if (fail && start > 0) return route.fulfill({ status: 503, headers });
    const body = Buffer.alloc(end - start + 1, 32);
    if (start === 0) body.write(head);
    if (end === size - 1) body.write(tail, size - 512 - start);
    return route.fulfill({ status: 206, body, headers, contentType: "application/pdf" });
  });
  return () => {
    fail = false;
  };
}

test("a failed range on a sparse 210 MiB PDF can retry and index page three", async ({ page }) => {
  const recover = await serveLargePdf(page);
  await page.goto("/e2e/fixture.html?range#/");
  await page.getByRole("button", { name: "Background task errors" }).click();
  await expect(page.getByText(/Could not process range.pdf/)).toBeVisible();
  recover();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("indexed"))).toContain('"locator":"3"');
  expect(await page.evaluate(() => sessionStorage.getItem("indexed"))).toContain("Lantern");
});

test("native OCR indexes page three of a sparse 210 MiB raster PDF without network access", async ({ page }, info) => {
  test.setTimeout(75000);
  const remote: string[] = [];
  await page.route(
    (url) => url.hostname !== "127.0.0.1" && url.hostname !== "bookfile.localhost",
    (route) => {
      remote.push(route.request().url());
      return route.abort();
    },
  );
  await serveLargePdf(page, true);
  await page.goto("/e2e/fixture.html?range#/");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("ocrBatch")), { timeout: 55000 }).toContain("Lantern");
  const raw = await page.evaluate(() => sessionStorage.getItem("ocrBatch")!);
  const batch = JSON.parse(raw);
  expect(batch.chunks[2]).toMatchObject({ locator: "3", text: expect.stringContaining("Lantern") });
  expect(batch.ocr.pageTotal).toBe(3);
  expect(batch.done).toBe(true);
  expect(remote).toEqual([]);
  await writeFile(info.outputPath("ocr-batch.json"), raw);
});

test("phone PDF highlight stays aligned after trimming and reopening", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const pdf = pdfWithPages(["BT /F1 18 Tf 100 375 Td (Lantern) Tj ET"]);
  await page.route("**/doc/0", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto("/e2e/fixture.html?pdf#/read/0");
  const word = page.locator(".textLayer").getByText("Lantern", { exact: true });
  const mark = page.locator(".pdf-hl-layer [data-hl]");
  const canvas = page.locator(".pdf-base-canvas[style*='opacity: 1']");
  const checkAlignment = async (name: string) => {
    await expect(canvas).toBeInViewport();
    await expect(mark).toBeInViewport({ ratio: 1 });
    const text = await word.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().toJSON();
    });
    const rect = (await mark.boundingBox())!;
    if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: info.outputPath(name + ".png") });
    // Font metrics round to whole pixels at each scale. The highlight retains the original range proportions.
    for (const edge of ["x", "y", "width", "height"] as const) expect(Math.abs(text[edge] - rect[edge]), edge).toBeLessThan(3);
    return rect.width;
  };

  await expect(canvas).toBeInViewport();
  await word.dblclick();
  await page.getByRole("button", { name: "Highlight yellow", exact: true }).click();
  const original = await checkAlignment("before");
  await page.locator("#reader-controls").click();
  await page.getByText("Display settings", { exact: true }).click();
  await page.getByRole("button", { name: "Detect margins", exact: true }).click();
  await expect.poll(() => savedPdfTrim(page)).toBe(20);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Detect margins" })).toBeHidden();
  expect(await checkAlignment("trimmed")).toBeGreaterThan(original * 1.5);
  await page.reload();
  const reopened = await checkAlignment("reopened");
  expect(reopened).toBeGreaterThan(original * 1.5);
  const renderedWidth = () => canvas.evaluate((el: HTMLCanvasElement) => el.width);
  const initialWidth = await renderedWidth();
  await page.keyboard.press("Control+=");
  await expect.poll(renderedWidth).toBeGreaterThan(initialWidth);
  expect(await checkAlignment("zoomed")).toBeGreaterThan(reopened);
  await word.click();
  await expect(page.getByRole("button", { name: "Delete highlight" })).toBeVisible();
});

test("trimmed PDF history restores the horizontal position in both directions", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const pdf = pdfWithPages(Array(4).fill("80 150 240 200 re f"));
  await page.route("**/doc/0", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto("/e2e/fixture.html?pdf#/read/0");
  const viewer = page.locator(".pdf-scroll");
  const input = page.getByLabel("Go to page", { exact: true });
  await expect(input).toHaveValue("1");
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await page.getByRole("slider", { name: /Trim side margins/ }).fill("15");
  await expect.poll(() => savedPdfTrim(page)).toBe(15);
  await page.keyboard.press("Escape");
  const range = () => viewer.evaluate((el) => el.scrollWidth - el.clientWidth);
  for (let step = 0; step < 10 && (await range()) < 300; step++) {
    const width = await page.locator('[data-pdf-page="1"]').evaluate((el) => el.clientWidth);
    await page.keyboard.press("Control+=");
    await expect.poll(() => page.locator('[data-pdf-page="1"]').evaluate((el) => el.clientWidth)).toBeGreaterThan(width);
  }
  expect(await range()).toBeGreaterThanOrEqual(300);
  const pan = (x: number) => viewer.evaluate((el, left) => el.scrollTo({ left, behavior: "instant" }), x);
  const check = async (number: string, x: number) => {
    await expect(input).toHaveValue(number);
    await expect.poll(() => viewer.evaluate((el, left) => Math.abs(el.scrollLeft - left), x)).toBeLessThan(2);
  };
  await pan(80);
  await check("1", 80);
  await input.fill("3");
  await input.press("Enter");
  await expect(input).toHaveValue("3");
  await pan(240);
  await check("3", 240);
  await page.getByRole("button", { name: "Back to previous position" }).click();
  await check("1", 80);
  await page.getByRole("button", { name: "Forward again" }).click();
  await check("3", 240);

  // At fixed zoom a trim change should move the scroll offset, not the content under the viewport center.
  const fullPage = page.locator('[data-pdf-page="3"]');
  const before = (await fullPage.boundingBox())!;
  const previousRange = await range();
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await page.getByRole("slider", { name: /Trim side margins/ }).fill("10");
  await expect.poll(() => savedPdfTrim(page)).toBe(10);
  await page.keyboard.press("Escape");
  await expect.poll(range).toBeGreaterThan(previousRange + 50);
  await expect.poll(async () => Math.abs((await fullPage.boundingBox())!.x - before.x)).toBeLessThan(2);
  expect(Math.abs((await fullPage.boundingBox())!.width - before.width)).toBeLessThan(2);
  await check("3", 240 + before.width * 0.05);
});

test("phone PDF trim protects the narrower margin on the next rendered page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const pdf = pdfWithPages(["80 150 240 200 re f", "24 150 352 200 re f"]);
  await page.route("**/doc/0", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto("/e2e/fixture.html?pdf#/read/0");
  await expect(page.locator(".pdf-base-canvas[style*='opacity: 1']")).toHaveCount(2);
  await page.locator("#reader-controls").click();
  await page.getByText("Display settings", { exact: true }).click();
  await page.getByRole("button", { name: "Detect margins", exact: true }).click();
  await expect(page.getByText(/Trim side margins.*\b[34]%/)).toBeVisible();
  await capture(page, "trim-variable");
});

test("PDF trim scans the unmounted last page and persists without navigating", async ({ page }) => {
  const total = 24;
  const phrase = "Selected passage";
  const wide = "80 150 240 200 re f";
  const pdf = pdfWithPages(
    Array.from({ length: total }, (_, i) => {
      if (!i) return `${wide}\nBT /F1 14 Tf 90 400 Td (${phrase}) Tj ET`;
      return i === total - 1 ? "24 150 352 200 re f" : wide;
    }),
  );
  await page.route("**/doc/0", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.goto("/e2e/fixture.html?pdf#/read/0");

  const first = page.locator('[data-pdf-page="1"]');
  const last = page.locator(`[data-pdf-page="${total}"]`);
  const current = page.locator("[data-page-scrubber]");
  const display = page.getByRole("button", { name: "Display settings", exact: true });
  const detect = page.getByRole("button", { name: "Detect margins", exact: true });
  const trim = page.getByRole("slider", { name: /Trim side margins/ });
  await expect(first.locator(".pdf-base-canvas[style*='opacity: 1']")).toBeInViewport();
  await expect(current).toHaveAttribute("aria-valuetext", `1 of ${total}`);
  await expect(last).toHaveCount(0);
  await display.click();
  await expect(trim).toHaveValue("0");

  // Activate the button with the keyboard so a pointer click does not clear the PDF selection.
  await detect.focus();
  const passage = first.locator(".textLayer").getByText(phrase, { exact: true });
  await passage.evaluate((text) => window.getSelection()!.selectAllChildren(text));
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(phrase);
  await page.keyboard.press("Enter");
  await expect(trim).toHaveValue(/^[34]$/);
  const detected = await trim.inputValue();
  await expect(current).toHaveAttribute("aria-valuetext", `1 of ${total}`);
  await expect(first.locator(".pdf-base-canvas[style*='opacity: 1']")).toBeInViewport();
  await expect(last).toHaveCount(0);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(phrase);
  await expect.poll(() => savedPdfTrim(page)).toBe(Number(detected));

  await open(page, "library");
  await expect(first).toHaveCount(0);
  await page.goto("/e2e/fixture.html?pdf#/read/0");
  await expect(first.locator(".pdf-base-canvas[style*='opacity: 1']")).toBeInViewport();
  await page.locator("html").evaluate((root) => (root.dir = "rtl"));
  await display.click();
  await expect(trim).toHaveValue(detected);
  await expect(page.getByText(/^Detection checks the entire PDF/)).toHaveCSS("direction", "ltr");
});

test("PDF margin scan can be canceled and retried after a failed read", async ({ page }) => {
  let releaseScan!: () => void;
  const stalled = new Promise<void>((resolve) => (releaseScan = resolve));
  const pdf = pdfWithPages(["80 150 240 200 re f"]);
  let scanning = false;
  let requests = 0;
  await page.route("**/doc/0", async (route) => {
    const headers = { "Access-Control-Allow-Origin": "*" };
    const attempt = scanning ? ++requests : 0;
    if (attempt === 1) await stalled;
    if (attempt === 2) return route.fulfill({ status: 503, headers });
    await route.fulfill({ body: pdf, contentType: "application/pdf", headers });
  });
  await page.goto("/e2e/fixture.html?pdf#/read/0");

  const first = page.locator('[data-pdf-page="1"] .pdf-base-canvas[style*="opacity: 1"]');
  const detect = page.getByRole("button", { name: "Detect margins", exact: true });
  const trim = page.getByRole("slider", { name: /Trim side margins/ });
  await expect(first).toBeInViewport();
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await trim.fill("8");
  await expect.poll(() => savedPdfTrim(page)).toBe(8);

  scanning = true;
  try {
    await detect.click();
    await expect.poll(() => requests).toBe(1);
    await expect(page.getByRole("progressbar", { name: "Scanning PDF margins" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText("Margin scan canceled.", { exact: true })).toBeVisible();
  } finally {
    releaseScan();
  }
  await expect(trim).toHaveValue("8");
  expect(await savedPdfTrim(page)).toBe(8);
  await expect(first).toBeInViewport();

  await detect.click();
  await expect(page.getByRole("status").filter({ hasText: "Could not detect margins. Try again or adjust the slider." })).toBeVisible();
  await expect(trim).toHaveValue("8");
  expect(await savedPdfTrim(page)).toBe(8);
  await expect(first).toBeInViewport();

  await detect.click();
  await expect(trim).toHaveValue(/^1[78]$/);
  await expect.poll(() => savedPdfTrim(page)).toBe(Number(await trim.inputValue()));
  await expect(first).toBeInViewport();
  expect(requests).toBe(3);
});

for (const single of [true, false])
  test("phone remembers PDF trim for " + (single ? "single" : "double") + " column", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/doc/0", (route) =>
      route.fulfill({ body: twoColumnPdf(single), contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
    );
    await page.goto("/e2e/fixture.html?pdf#/read/0");
    const display = async () => {
      await expect(page.locator(".pdf-base-canvas[style*='opacity: 1']").first()).toBeVisible();
      await page.locator("#reader-controls").click();
      await page.getByText("Display settings", { exact: true }).click();
    };
    await display();
    await page.getByRole("button", { name: "Detect margins", exact: true }).click();
    const label = page.getByText(single ? /Trim side margins.*1[78]%/ : /Trim side margins.*1[23]%/);
    await expect(label).toBeVisible();
    const detected = await page.getByRole("slider", { name: /Trim side margins/ }).inputValue();
    await expect.poll(() => savedPdfTrim(page)).toBe(Number(detected));
    await page.reload();
    await display();
    await expect(label).toBeVisible();
    await capture(page, single ? "trim-single" : "trim-double");
  });

test("RTL sidebar, large card labels and bilingual highlights", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 844 });
  await page.goto("/e2e/fixture.html?large#/library");
  const unit = page.locator("bdi[dir=ltr] span.whitespace-nowrap").filter({ hasText: /MB/ }).first();
  await expect(unit).toBeVisible();
  expect(await unit.evaluate((el) => el.getClientRects().length)).toBe(1);
  await capture(page, "rtl-sidebar");
  await page.setViewportSize({ width: 390, height: 844 });
  const badge = page
    .locator("span.bg-bg-subtle")
    .filter({ hasText: /^Text$/ })
    .first();
  await badge.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(badge).toBeInViewport({ ratio: 1 });
  expect(await badge.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(15);
  const firstRow = page.locator("#main-scroll [data-index='0']").first();
  const secondRow = page.locator("#main-scroll [data-index='1']").first();
  await expect
    .poll(async () => {
      const bottom = await firstRow
        .locator("span.bg-bg-subtle")
        .evaluateAll((els) => Math.max(...els.map((el) => el.getBoundingClientRect().bottom)));
      return (await secondRow.boundingBox())!.y - bottom;
    })
    .toBeGreaterThanOrEqual(8);
  await capture(page, "rtl-cards");
  await page.goto("/e2e/fixture.html?large#/notes?view=highlights");
  const row = page.getByRole("button", { name: /Library 2026/ });
  await expect(row).toBeVisible();
  await expect(row.locator("bdi[dir=ltr]")).toHaveCount(2);
  await expect(row.locator("bdi[dir=ltr]").first()).toHaveText("Page 123");
  const tabs = page.getByRole("radio", { name: /Notes|Highlights/ });
  await expect(tabs).toHaveCount(2);
  for (const tab of await tabs.all()) expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await capture(page, "rtl-highlight");
});

for (const [locale, direction] of [
  ["en-US", "ltr"],
  ["ar-EG", "rtl"],
] as const) {
  test.describe("RTL notes in " + locale, () => {
    test.use({ locale });
    test("keep the elapsed time in the language of the timestamp", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/e2e/fixture.html?large#/notes");
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      const note = page.getByRole("button", { name: /Bilingual note/ });
      const elapsed = await page.evaluate(() => new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-2, "minute"));
      const age = note.getByText(elapsed, { exact: true });
      await expect(age).toBeVisible();
      expect(await age.evaluate((el) => getComputedStyle(el).direction)).toBe(direction);
      await capture(page, "rtl-note-time-" + locale);
    });
  });
}

test("offline reader translation with the installed German pack", async ({ page }) => {
  const folder = process.env.BOOKSHELF_EN_DE;
  test.skip(!folder, "Set BOOKSHELF_EN_DE to the local en-de model directory");
  test.setTimeout(60000);
  const files = ["model.ende.intgemm.alphas.bin", "lex.50.50.ende.s2t.bin", "vocab.ende.spm"];
  const requested: string[] = [];
  const unexpected: string[] = [];
  await page.route(
    (url) => url.hostname !== "127.0.0.1",
    (route) => {
      const url = new URL(route.request().url());
      const file = files.find((name) => url.pathname === "/model/en-de/" + name);
      if (!file || url.hostname !== "bookfile.localhost") {
        unexpected.push(url.href);
        return route.abort();
      }
      requested.push(file);
      return route.fulfill({ path: join(folder!, file), headers: { "Access-Control-Allow-Origin": "*" } });
    },
  );

  await page.goto("/e2e/fixture.html?translate#/read/0");
  await page.getByRole("button", { name: "Translate & dictionary" }).click();
  await page.getByLabel("Text to look up").fill("The book is on the table.");
  await page.getByRole("button", { name: "Translate", exact: true }).click();
  await expect(page.getByText(/Buch.*Tisch/i).first()).toBeVisible({ timeout: 40000 });
  expect(new Set(requested)).toEqual(new Set(files));
  expect(unexpected).toEqual([]);
  await capture(page, "translation");
});
