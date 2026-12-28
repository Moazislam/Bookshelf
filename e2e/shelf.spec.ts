import { test, expect, type Page } from "@playwright/test";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}
/** A plain orange cover, so the spine colour is known. */
async function serveCovers(page: Page) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#e0a040"/></svg>';
  await page.route(/bookfile\.localhost\/cover\//, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: svg, headers: { "access-control-allow-origin": "*" } }),
  );
}
async function shelf(page: Page, query = "many") {
  await serveCovers(page);
  await page.goto(`/e2e/fixture.html?${query}#/library`);
  const choice = page.getByRole("radio", { name: "Bookshelf", exact: true });
  await choice.click();
  await expect(choice).toBeChecked();
  return page.getByRole("group", { name: "Bookshelf" });
}
const spine = (page: Page, index: number) => page.locator(`[data-shelf-index="${index}"]`);
/** On screen from top to bottom, with no toolbar or dock over it. */
const uncovered = (page: Page, index: number) =>
  expect
    .poll(() =>
      spine(page, index).evaluate((el) => {
        const box = el.getBoundingClientRect();
        const x = box.left + box.width / 2;
        return [box.top + 16, box.bottom - 6].every((y) => el.contains(document.elementFromPoint(x, y)));
      }),
    )
    .toBe(true);

test("a spine opens to its cover, and Read and Back return to the same place", async ({ page }) => {
  const books = await shelf(page);
  await capture(page, "shelf");
  // The cover's own colour, with text that stays readable on it.
  await expect(spine(page, 1)).toHaveCSS("--spine", "#e0a040");
  await expect(spine(page, 1)).toHaveCSS("color", "rgb(0, 0, 0)");

  // Latin and Arabic titles both run down the middle of the spine.
  for (const index of [1, 5, 13]) {
    const offset = await spine(page, index).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.querySelector("[data-spine-title]")!);
      const [text, box] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
      return Math.abs(text.left + text.width / 2 - (box.left + box.width / 2));
    });
    expect(offset).toBeLessThanOrEqual(1.5);
  }

  const main = page.locator("#main-scroll");
  await main.evaluate((el) => el.scrollTo(0, 6000));
  await expect.poll(() => books.locator("[data-shelf-index]").first().getAttribute("data-shelf-index")).not.toBe("0");
  const index = await books.locator("[data-shelf-index]").evaluateAll((els) => {
    const found = els.find((el) => {
      const box = el.getBoundingClientRect();
      return box.top > 250 && box.bottom < innerHeight - 100 && !el.getAttribute("aria-label")!.includes("missing");
    });
    return Number((found as HTMLElement).dataset.shelfIndex);
  });
  const book = spine(page, index);
  await book.click();
  await expect(book).toHaveAttribute("aria-expanded", "true");
  await expect(books.locator('[aria-expanded="true"]')).toHaveCount(1);
  await expect.poll(async () => Math.round((await book.boundingBox())!.width)).toBe(152);
  // The shelf makes room inside itself: nothing runs past its end.
  expect(await books.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await capture(page, "shelf-open");
  const top = await main.evaluate((el) => el.scrollTop);
  await books.getByRole("button", { name: "Read", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(book).toHaveAttribute("aria-expanded", "true");
  expect(await main.evaluate((el) => el.scrollTop)).toBe(top);

  await book.click();
  await expect(book).toHaveAttribute("aria-expanded", "false");
});

for (const query of ["many", "many&large"]) {
  test(`keys move between books, across shelves that aren't drawn yet (${query})`, async ({ page }) => {
    const books = await shelf(page, query);
    const [next, previous] = query.includes("large") ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
    await expect(books.locator('[data-shelf-index][tabindex="0"]')).toHaveCount(1);
    await spine(page, 0).focus();
    await page.keyboard.press(next);
    await expect(spine(page, 1)).toBeFocused();
    await page.keyboard.press(previous);
    await page.keyboard.press(previous);
    await expect(spine(page, 0)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const below = page.locator("[data-shelf-index]:focus");
    const boxes = [(await spine(page, 0).boundingBox())!, (await below.boundingBox())!];
    expect(boxes[1].y).toBeGreaterThan(boxes[0].y + 200);
    expect(Math.abs(boxes[1].x + boxes[1].width / 2 - (boxes[0].x + boxes[0].width / 2))).toBeLessThan(40);
    await page.keyboard.press("ArrowUp");
    await expect(spine(page, 0)).toBeFocused();

    await page.keyboard.press("End");
    await expect(spine(page, 999)).toBeFocused();
    await uncovered(page, 999);
    await page.keyboard.press("Enter");
    await expect(spine(page, 999)).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(spine(page, 999)).toHaveAttribute("aria-expanded", "false");
    await expect(spine(page, 999)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(spine(page, 0)).toBeFocused();
    await uncovered(page, 0);
    await capture(page, "shelf-" + (query.includes("large") ? "rtl" : "keys"));
  });
}

test("selecting, missing files and the menu work from the shelf", async ({ page }) => {
  const books = await shelf(page);
  await spine(page, 0).click({ modifiers: ["Control"] });
  await spine(page, 3).click({ modifiers: ["Shift"] });
  await expect(page.getByText("4 selected")).toBeVisible();
  const shadow = (index: number) => spine(page, index).evaluate((el) => getComputedStyle(el).boxShadow);
  expect(await shadow(1)).not.toBe(await shadow(5));
  // Every bulk action stays inside the bar in a narrower window.
  await page.setViewportSize({ width: 1000, height: 960 });
  const remove = page.getByRole("button", { name: "Remove and delete files…" });
  await expect.poll(async () => (await remove.boundingBox())!.x + (await remove.boundingBox())!.width).toBeLessThan(970);
  await page.setViewportSize({ width: 1440, height: 960 });
  await capture(page, "shelf-selected");
  await page.keyboard.press("Escape");
  await expect(page.getByText("4 selected")).toHaveCount(0);

  await spine(page, 6).click();
  await expect(books.getByRole("button", { name: "Locate file" })).toBeVisible();
  await expect(books.getByRole("button", { name: "Read", exact: true })).toHaveCount(0);
  await books.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Locate file…" })).toBeVisible();
  // Escape closes the menu and leaves the book out.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(spine(page, 6)).toHaveAttribute("aria-expanded", "true");
  await spine(page, 2).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Remove from favorites" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  // The menu belongs to the focused book for the keyboard too.
  await spine(page, 5).focus();
  // What the browser sends for the menu key: no pointer event comes first.
  await spine(page, 5).dispatchEvent("contextmenu", { clientX: 500, clientY: 300 });
  await expect(page.getByRole("menuitem", { name: "Add to favorites" })).toBeVisible();
});

test.describe("touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a long press opens that book's actions without pulling it out", async ({ page }) => {
    await shelf(page);
    const box = (await spine(page, 8).boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + 40 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await expect(page.getByRole("dialog", { name: "The Map Room" })).toBeVisible();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByRole("dialog", { name: "The Map Room" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(spine(page, 8)).toHaveAttribute("aria-expanded", "false");
  });
});

test("phones get touch-sized spines and an opened book clear of the dock", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const books = await shelf(page);
  const sizes = await books.locator("[data-shelf-index]").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  // Whole-pixel spines can lose a hair to the shelf's own edge.
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(43);
  await capture(page, "shelf-phone");
  await spine(page, 10).click();
  const read = books.getByRole("button", { name: "Read", exact: true });
  await expect.poll(async () => (await read.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const add = (await page.getByRole("button", { name: "Add books", exact: true }).boundingBox())!;
  await expect.poll(async () => (await read.boundingBox())!.y + 44).toBeLessThan(add.y);
  expect(await page.locator("#main-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, "shelf-phone-open");
});

test("Default restores the last layout on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/e2e/fixture.html?many#/library");
  const radio = (name: string) => page.getByRole("radio", { name, exact: true });
  await radio("List view").click();
  await radio("Bookshelf").click();
  await expect(page.getByRole("radiogroup", { name: "Default layout" })).toHaveCount(0);
  await radio("Default").click();
  await expect(radio("List view")).toBeChecked();
  await expect(radio("Default")).toBeInViewport({ ratio: 1 });
  await expect(radio("Bookshelf")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("a list chosen in an older version survives Bookshelf and a restart", async ({ page }) => {
  await page.goto("/e2e/fixture.html#/library");
  await page.evaluate(() => sessionStorage.setItem("view", JSON.stringify({ "library.view": "list" })));
  await page.reload();
  const radio = (name: string) => page.getByRole("radio", { name, exact: true });
  await expect(radio("List view")).toBeChecked();
  await radio("Bookshelf").click();
  await page.reload();
  await expect(radio("Bookshelf")).toBeChecked();
  await radio("Default").click();
  await expect(radio("List view")).toBeChecked();
});

test("the keyboard finds its way back after scrolling the last book out of view", async ({ page }) => {
  const books = await shelf(page);
  const scroll = (top: number) => page.locator("#main-scroll").evaluate((el, top) => el.scrollTo(0, top), top);
  await spine(page, 3).click();
  await expect(spine(page, 3)).toHaveAttribute("aria-expanded", "true");
  await scroll(6000);
  await expect(spine(page, 3)).toHaveCount(0);

  await page.getByRole("radio", { name: "Bookshelf", exact: true }).focus();
  await page.keyboard.press("Tab");
  const focused = books.locator("[data-shelf-index]:focus");
  await expect(focused).toHaveCount(1);
  await uncovered(page, Number(await focused.getAttribute("data-shelf-index")));
  // Escape goes to the open book now, instead of taking the focus when it next scrolls into view.
  await page.keyboard.press("Escape");
  await expect(spine(page, 3)).toBeFocused();
  await expect(spine(page, 3)).toHaveAttribute("aria-expanded", "false");
});

for (const motion of ["no-preference", "reduce"] as const) {
  test(`books beside an opened one ${motion === "reduce" ? "jump" : "slide"} to their new places (${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await shelf(page);
    const result = await spine(page, 1).evaluate(async (el) => {
      const next = document.querySelector('[data-shelf-index="2"]')!.closest("[data-shelf-book]")!;
      const before = next.getBoundingClientRect().left;
      (el as HTMLElement).click();
      await new Promise((resolve) => setTimeout(resolve));
      const slides = next.getAnimations().filter((a) => a.id === "shelf");
      slides.forEach((a) => {
        a.pause();
        a.currentTime = 0;
      });
      const start = next.getBoundingClientRect().left;
      slides.forEach((a) => a.finish());
      return {
        slides: slides.filter((a) => Number(a.effect!.getTiming().duration) > 100).length,
        jump: Math.abs(start - before),
        moved: next.getBoundingClientRect().left - before,
      };
    });
    expect(result.moved).toBeGreaterThan(50);
    expect(result.slides).toBe(motion === "reduce" ? 0 : 1);
    if (motion !== "reduce") expect(result.jump).toBeLessThan(1.5);
  });
}
