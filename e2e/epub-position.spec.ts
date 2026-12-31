import { createRequire } from "node:module";
import { expect, test, type Locator, type Page } from "@playwright/test";

const require = createRequire(import.meta.url);
// Use the ZIP library already installed for epub.js to build the book in memory.
const Zip = createRequire(require.resolve("epubjs"))("jszip");
const readerUrl = "/e2e/fixture.html#/read/0";
const savedPositionKey = "epub-reading-position";

async function makeEpub(): Promise<Buffer> {
  const zip = new Zip();
  const add = (name: string, content: string) => zip.file(name, content, { date: new Date("2000-01-01T00:00:00Z") });
  const chapters = ["The Glass Tide", "The Returning Boats"];
  const xhtml = (title: string, body: string) =>
    `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" dir="ltr"><head><title>${title}</title></head><body>${body}</body></html>`;

  add("mimetype", "application/epub+zip");
  add(
    "META-INF/container.xml",
    `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>
      <rootfile full-path="book.opf" media-type="application/oebps-package+xml" />
    </rootfiles></container>`,
  );
  add(
    "book.opf",
    `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="id" version="3.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:identifier id="id">urn:bookshelf:epub-position-test</dc:identifier>
        <dc:title>Harbor Log</dc:title><dc:language>en</dc:language>
        <meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>
      </metadata>
      <manifest>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />
        ${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml" />`).join("")}
      </manifest>
      <spine page-progression-direction="ltr">${chapters.map((_, i) => `<itemref idref="c${i}" />`).join("")}</spine>
    </package>`,
  );
  add(
    "nav.xhtml",
    xhtml(
      "Contents",
      `<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>
        ${chapters.map((title, i) => `<li><a href="c${i}.xhtml">${title}</a></li>`).join("")}
      </ol></nav>`,
    ),
  );
  chapters.forEach((title, chapter) => {
    const paragraphs = Array.from(
      { length: 32 },
      (_, i) =>
        `<p><span id="entry-${chapter}-${i}">Entry ${i + 1}.</span> At low tide, I walked past the still boats and down the stone steps to the water. A small light moved near the breakwater. The wind carried the sound of a bell from somewhere on the other side of the harbor. I waited until the light stopped, then marked its position on the chart.</p>`,
    );
    add(`c${chapter}.xhtml`, xhtml(title, `<h1>${title}</h1>${paragraphs.join("")}`));
  });
  return zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
}

async function openEpub(page: Page) {
  await page.route("**/doc/0", async (route) => {
    await route.fulfill({
      body: await makeEpub(),
      contentType: "application/epub+zip",
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.addInitScript((key) => {
    if (window.top !== window) return;
    type FixtureBook = { id: string; format: string; fileName: string; path: string; progress: number };
    type Invoke = (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
    const internals = ((window as Window & { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__ ??= {});
    const asEpub = (book: FixtureBook) =>
      book.id === "0" ? { ...book, format: "epub", fileName: "harbor-log.epub", path: "harbor-log.epub", progress: 0 } : book;

    // Extend the shared fixture's IPC mock as soon as it installs its handler.
    Object.defineProperty(internals, "invoke", {
      configurable: true,
      set(invoke: Invoke) {
        Object.defineProperty(internals, "invoke", {
          configurable: true,
          writable: true,
          value: async (cmd: string, args?: Record<string, unknown>, options?: unknown) => {
            if (cmd === "get_reading_position" && args?.documentId === "0") return JSON.parse(sessionStorage.getItem(key) ?? "null");
            if (cmd === "save_reading_position" && args?.documentId === "0") {
              sessionStorage.setItem(key, JSON.stringify(args));
              const finished = Number(args.progress) >= 0.995 && !sessionStorage.getItem("epub-finished");
              if (finished) sessionStorage.setItem("epub-finished", "yes");
              return finished;
            }
            if (cmd === "list_highlights" && args?.documentId === "0") return [];
            const result = await invoke(cmd, args, options);
            if (cmd === "load_library") {
              const library = result as { documents: FixtureBook[] };
              return { ...library, documents: library.documents.map(asEpub) };
            }
            if (cmd === "list_documents") return (result as FixtureBook[]).map(asEpub);
            if (cmd === "get_document" && result) return asEpub(result as FixtureBook);
            return result;
          },
        });
      },
    });
  }, savedPositionKey);
  await page.goto(readerUrl);
  await expect(page.frameLocator(".epub-view iframe").getByRole("heading").first()).toHaveText("The Glass Tide");
  await expect(page.getByText("Opening document…")).toBeHidden();
}

const column = (container: Locator) => container.evaluate((el) => Math.round(el.scrollLeft / el.clientWidth));

test.describe("paginated LTR EPUB", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("closing an open chapter leaves no undelivered resize notifications", async ({ page, context }) => {
    await openEpub(page);
    // Page errors can arrive after Playwright detaches. Record the browser event at its source.
    await page.evaluate(() => {
      window.addEventListener("pagehide", (event) => {
        if (!event.persisted) localStorage.setItem("epub-page-hidden", "yes");
      });
      window.addEventListener("error", (event) => {
        if (event.message.includes("ResizeObserver")) localStorage.setItem("epub-resize-error", event.message);
      });
    });
    await page.close();
    const check = await context.newPage();
    await check.route("**/e2e/close-check", (route) => route.fulfill({ contentType: "text/html", body: "<title>Close check</title>" }));
    await check.goto("/e2e/close-check");
    expect(await check.evaluate(() => localStorage.getItem("epub-page-hidden"))).toBe("yes");
    expect(await check.evaluate(() => localStorage.getItem("epub-resize-error"))).toBeNull();
  });

  test("the Finished card leaves the last page readable", async ({ page }) => {
    await openEpub(page);
    const card = page.getByRole("region", { name: "Finished" });
    const last = page.frameLocator(".epub-view iframe").last().locator("#entry-1-31");
    const container = page.locator(".epub-container");
    const onPage = async () => {
      const [text, view] = [await last.boundingBox({ timeout: 500 }).catch(() => null), (await container.boundingBox())!];
      return !!text && text.x >= view.x && text.x < view.x + view.width && text.y + text.height <= view.y + view.height;
    };
    // The position is saved once the pages stop turning.
    await expect(async () => {
      const atEnd = await page.locator("[data-reader-footer]").getByText("100%").isVisible();
      if (!atEnd) await page.keyboard.press("ArrowRight");
      expect(atEnd).toBe(true);
    }).toPass({ timeout: 20_000, intervals: [150] });
    await expect.poll(onPage).toBe(true);
    await expect(card).toBeVisible();
    // The page is shorter now, so its text may have split in two: the rest is a turn away.
    await expect(async () => {
      if (await onPage()) return;
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(400);
      expect(await onPage()).toBe(true);
    }).toPass({ timeout: 5000 });
    const view = (await container.boundingBox())!;
    expect(view.y + view.height).toBeLessThanOrEqual((await card.boundingBox())!.y);
    if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/finished-epub.png" });
  });

  test("returning to a saved position opens the same page", async ({ page }) => {
    await openEpub(page);
    const container = page.locator(".epub-container");
    const locator = () => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? "null")?.locator, savedPositionKey);
    await expect.poll(() => column(container)).toBe(0);
    await page.waitForTimeout(1100);
    expect(await locator()).toBeUndefined();
    const positions: (string | undefined)[] = [undefined];
    for (const next of [1, 2, 3]) {
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => column(container)).toBe(next);
      if (next === 1) await expect.poll(locator).toMatch(/^epubcfi\(/);
      else await expect.poll(locator).not.toBe(positions[next - 1]);
      positions.push(await locator());
    }

    await page.reload();
    await expect(page.frameLocator(".epub-view iframe").getByRole("heading").first()).toHaveText("The Glass Tide");
    await expect(page.getByText("Opening document…")).toBeHidden();
    // Once the book is visible, the very first turn must start on the restored page.
    expect(await column(container)).toBe(3);

    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => column(container)).toBe(2);
    await expect.poll(locator).toBe(positions[2]);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => column(container)).toBe(3);
    await expect.poll(locator).toBe(positions[3]);

    // A wider page starts earlier. Its first line must not replace the saved passage.
    const width = () => container.evaluate((el) => el.clientWidth);
    const original = await width();
    await page.setViewportSize({ width: 460, height: 844 });
    await expect.poll(width).toBeGreaterThan(original);
    await expect.poll(() => column(container)).toBe(2);
    await page.waitForTimeout(1050); // Allow the 800 ms position write to reach the fixture.
    expect(await locator()).toBe(positions[3]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(width).toBe(original);
    await expect.poll(() => column(container)).toBe(3);
    await page.reload();
    await expect(page.frameLocator(".epub-view iframe").getByRole("heading").first()).toHaveText("The Glass Tide");
    await expect(page.getByText("Opening document…")).toBeHidden();
    expect(await column(container)).toBe(3);
    await page.waitForTimeout(1050);
    expect(await locator()).toBe(positions[3]);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => column(container)).toBe(2);
    await expect.poll(locator).toBe(positions[2]);
  });

  test.describe("touch paging with motion enabled", () => {
    test.use({ reducedMotion: "no-preference" });

    test("a turn during Slide lands two pages ahead, including across a chapter boundary", async ({ page }) => {
      await openEpub(page);
      const container = page.locator(".epub-container");
      const heading = page.frameLocator(".epub-view iframe").getByRole("heading").first();
      const shadow = page.locator("[data-page-shadow]");
      const touch = await page.context().newCDPSession(page);
      const drag = async (forward: boolean) => {
        const x = forward ? 275 : 115;
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: 400 }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 390 - x, y: 400 }] });
        await expect(shadow).toHaveCount(1);
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const pair = async () => {
        await drag(true);
        // Catch the outbound animation before it commits its own scroll position.
        await container.evaluate(async (el) => {
          const view = el.querySelector(".epub-view")!;
          for (let i = 0; i < 30; i++) {
            const animation = view.getAnimations().find((a) => a.playState === "running");
            if (animation) {
              window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
              return;
            }
            await new Promise(requestAnimationFrame);
          }
          throw new Error("No running page slide");
        });
        await expect(shadow).toHaveCount(0);
      };
      await pair();
      await expect.poll(() => column(container)).toBe(2);
      const last = await container.evaluate((el) => Math.round(el.scrollWidth / el.clientWidth) - 1);
      for (let i = 3; i <= last; i++) {
        await page.keyboard.press("ArrowRight");
        await expect.poll(() => column(container)).toBe(i);
      }
      await pair();
      await expect(heading).toHaveText("The Returning Boats");
      await expect.poll(() => column(container)).toBe(1);
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => column(container)).toBe(0);
      await drag(false);
      await expect(heading).toHaveText("The Glass Tide");
      await expect(shadow).toHaveCount(0);
      await expect.poll(() => column(container)).toBe(last);
    });

    test("the page follows a touch drag and advances one page on release", async ({ page }) => {
      await openEpub(page);
      const container = page.locator(".epub-container");
      const view = container.locator(".epub-view");
      const shadow = page.locator("[data-page-shadow] > div");
      const box = await container.boundingBox();
      if (!box) throw new Error("The EPUB page has no bounds");
      const x = Math.round(box.x + box.width * 0.75);
      const y = Math.round(box.y + box.height / 2);
      const distance = Math.round(box.width * 0.35);
      const touch = await page.context().newCDPSession(page);

      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - distance, y }] });
      await expect.poll(() => view.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41)).toBe(-distance);
      await expect(shadow).toBeVisible();
      await expect(shadow).toHaveCSS("opacity", "1");
      expect(await column(container)).toBe(0);
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

      await expect.poll(() => column(container)).toBe(1);
      await expect.poll(() => view.evaluate((el) => getComputedStyle(el).transform)).toBe("none");
      await expect(shadow).toHaveCount(0);
      await expect(page).toHaveURL(/#\/read\/0$/);
    });
  });
});

test("a wide two-page spread reaches 100% at the end of the book", async ({ page }) => {
  // The last spread at this size starts more than one saved location before the end.
  await page.setViewportSize({ width: 1600, height: 1100 });
  await openEpub(page);
  await expect(async () => {
    const atEnd = await page.locator("[data-reader-footer]").getByText("100%").isVisible();
    if (!atEnd) await page.keyboard.press("ArrowRight");
    expect(atEnd).toBe(true);
  }).toPass({ timeout: 20_000, intervals: [150] });
  await expect(page.frameLocator(".epub-view iframe").last().locator("#entry-1-31")).toBeInViewport();
  await expect(page.getByRole("region", { name: "Finished" })).toBeVisible();
});

test("a scrolling EPUB is finished at the bottom of its last chapter, not a screen before", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => sessionStorage.setItem("view", JSON.stringify({ "reading.epubFlow": "scrolled" })));
  await openEpub(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.frameLocator(".epub-view iframe").getByRole("heading").first()).toHaveText("The Returning Boats");
  const percent = page.locator("[data-reader-footer]").getByText(/^\d+%$/);
  const scrollTo = (fromBottom: number) =>
    page.locator(".epub-container").evaluate((el, below) => (el.scrollTop = el.scrollHeight - el.clientHeight - below), fromBottom);
  // epub.js skips the first scroll event after it opens a chapter, so arrive in two steps.
  await scrollTo(2000);
  await page.waitForTimeout(300);
  await scrollTo(400);
  await expect(percent).toHaveText("99%");
  await page.waitForTimeout(1200);
  await expect(page.getByRole("region", { name: "Finished" })).toHaveCount(0);
  await scrollTo(0);
  await expect(percent).toHaveText("100%");
  await expect(page.getByRole("region", { name: "Finished" })).toBeVisible();
});
