import { test, expect, type Page } from "@playwright/test";

const rows = (page: Page) => page.getByRole("list", { name: "Reading queue" }).getByRole("listitem");
const saved = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("queue") ?? "[]").join(""));
const centre = async (page: Page, index: number, handle = false) => {
  const target = handle ? rows(page).nth(index).locator("[data-drag-handle]") : rows(page).nth(index);
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function open(page: Page, query = "") {
  await page.goto("/e2e/fixture.html#/");
  await page.evaluate(() => sessionStorage.setItem("queue", JSON.stringify(["0", "1", "2", "3", "4"])));
  await page.goto(`/e2e/fixture.html?queue${query}#/`);
  await expect(rows(page)).toHaveCount(5);
  await rows(page)
    .nth(2)
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
}
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}

test("a mouse drag moves rows out of the way, can be cancelled, and doesn't open the book", async ({ page }) => {
  await open(page);
  const from = await centre(page, 0);
  const third = await centre(page, 2);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, third.y + 4, { steps: 6 });
  await expect(rows(page).first()).toHaveAttribute("data-dragging", "");
  await expect.poll(async () => (await centre(page, 2)).y).toBeLessThan(third.y - 30);
  await capture(page, "queue-drag");
  await page.keyboard.press("Escape");
  await expect(rows(page).first()).not.toHaveAttribute("data-dragging");
  await page.mouse.move(from.x, from.y);
  await page.mouse.up();
  expect(await saved(page)).toBe("01234");
  await expect(page).toHaveURL(/#\/$/);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, third.y + 4, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => saved(page)).toBe("12034");
  await expect(page.getByText("The Night Library moved to position 3 of 5")).toBeAttached();
  await expect(page).toHaveURL(/#\/$/);
  // A plain click still opens the book.
  await rows(page).nth(1).getByRole("link").click();
  await expect(page).toHaveURL(/#\/read\/2/);
  await page.goBack();

  // A list that changes under a drag ends it, and letting go doesn't open a book.
  await expect(rows(page)).toHaveCount(5);
  await rows(page)
    .nth(2)
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  const second = await centre(page, 1);
  await page.mouse.move(second.x, second.y);
  await page.mouse.down();
  await page.mouse.move(second.x, second.y + 12, { steps: 3 });
  await expect(rows(page).nth(1)).toHaveAttribute("data-dragging", "");
  await rows(page)
    .last()
    .getByRole("button", { name: /^Remove/ })
    .evaluate((el: HTMLElement) => el.click());
  await expect(rows(page)).toHaveCount(4);
  await expect(page.locator("[data-dragging]")).toHaveCount(0);
  await page.mouse.up();
  await expect(page).toHaveURL(/#\/$/);
});

test("the move buttons keep the keyboard focus", async ({ page }) => {
  await open(page);
  const down = page.getByRole("button", { name: "Move down A Room by the Sea" });
  await down.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => saved(page)).toBe("02134");
  await expect(down).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect.poll(() => saved(page)).toBe("02341");
  // It is last now, so its Move down button is off.
  await expect(page.getByRole("button", { name: "Move up A Room by the Sea" })).toBeFocused();
  await expect(page.getByText("A Room by the Sea moved to position 5 of 5")).toBeAttached();
});

test("removing a book, or moving it past the fold, keeps the keyboard in the list", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Remove A Room by the Sea from queue" }).focus();
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).filter({ hasText: "A Field Guide to Clouds" }).getByRole("link")).toBeFocused();

  await page.evaluate(() => sessionStorage.setItem("queue", JSON.stringify(["0", "1", "2", "3", "4", "5", "6"])));
  await page.reload();
  await expect(page.getByRole("button", { name: "Show all 7" })).toBeVisible();
  await page.getByRole("button", { name: "Move down Travels in Upper Egypt" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => saved(page)).toBe("0123546");
  await expect(rows(page).nth(4).getByRole("link")).toBeFocused();
});

test("rows slide to their new places", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  const sliding = await page.getByRole("button", { name: "Move up A Room by the Sea" }).evaluate(async (button: HTMLElement) => {
    button.click();
    await Promise.resolve();
    await new Promise(requestAnimationFrame);
    return [...document.querySelectorAll("[data-row]")].map((row) => row.getAnimations().some((a) => a.id === "sortable"));
  });
  expect(sliding).toEqual([true, true, false, false, false]);
});

for (const query of ["", "&large"])
  test.describe(`on a phone${query && ", right-to-left with larger text"}`, () => {
    test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
    test("the handle drags and the rest of the row scrolls", async ({ page }) => {
      await open(page, query);
      const touch = await page.context().newCDPSession(page);
      const swipe = async (from: { x: number; y: number }, toY: number, release = true) => {
        const send = (type: string, y?: number) =>
          touch.send("Input.dispatchTouchEvent", { type: type as "touchMove", touchPoints: y === undefined ? [] : [{ x: from.x, y }] });
        await send("touchStart", from.y);
        for (let i = 1; i <= 8; i++) await send("touchMove", from.y + ((toY - from.y) * i) / 8);
        if (release) await send("touchEnd");
      };
      const top = () => page.locator("#main-scroll").evaluate((el) => el.scrollTop);
      await rows(page)
        .nth(1)
        .evaluate((el) => el.scrollIntoView({ block: "center" }));

      const next = rows(page).first();
      const heading = (await next.getByRole("heading").boundingBox())!;
      const start = (await next.getByRole("button", { name: /^Continue reading/ }).boundingBox())!;
      expect(heading.x + heading.width <= start.x || start.x + start.width <= heading.x).toBe(true);
      const handle = (await rows(page).nth(1).locator("[data-drag-handle]").boundingBox())!;
      expect(handle.width).toBeGreaterThanOrEqual(43.9);
      expect(handle.height).toBeGreaterThanOrEqual(43.9);
      const before = await top();
      await swipe(await centre(page, 1, true), (await centre(page, 0)).y - 4, false);
      await expect(rows(page).nth(1)).toHaveAttribute("data-dragging", "");
      expect(await top()).toBe(before);
      await capture(page, "queue-phone" + (query && "-rtl"));
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect.poll(() => saved(page)).toBe("10234");

      // The same swipe on a title scrolls the page and moves nothing.
      const title = (await rows(page).nth(2).getByRole("heading").boundingBox())!;
      await swipe({ x: title.x + title.width / 2, y: title.y + 5 }, title.y - 150);
      await expect.poll(top).toBeGreaterThan(before + 40);
      expect(await saved(page)).toBe("10234");
      expect(await page.locator("#main-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    });
  });
