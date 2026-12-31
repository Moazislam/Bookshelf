import { test, expect, type Page } from "@playwright/test";

const card = (page: Page) => page.getByRole("region", { name: "Finished" });
const start = (page: Page) => page.getByRole("button", { name: "Start next" });

/** Scrolls the open text to `part` of its length. */
const readTo = (page: Page, part: number) =>
  page.locator("[data-reader-surface]").evaluate((surface, part) => {
    const scroller = [...surface.querySelectorAll("*")].find(
      (el) => el.scrollHeight > el.clientHeight + 50 && getComputedStyle(el).overflowY === "auto",
    )!;
    // A reader always scrolls with some input. Without it, the move counts as the book still opening.
    scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * part;
  }, part);

async function open(page: Page, query = "", queue = ["0", "3", "4"], from = "read/0") {
  await page.goto("/e2e/fixture.html#/");
  await page.evaluate((queue) => sessionStorage.setItem("queue", JSON.stringify(queue)), queue);
  await page.goto(`/e2e/fixture.html?long${query}#/${from}`);
  if (!from)
    await page
      .getByRole("link", { name: /The Night Library/ })
      .first()
      .click();
  await expect(page.getByText("Mira was shelving").first()).toBeVisible();
}
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}

test("finishing a book offers the next one in the queue, once", async ({ page }) => {
  await open(page);
  await readTo(page, 0.5);
  await page.waitForTimeout(1200);
  await expect(card(page)).toHaveCount(0);

  await readTo(page, 1);
  await expect(card(page)).toContainText("The Night Library");
  await expect(card(page)).toContainText("3h 24m of reading · 1 highlight");
  await expect(card(page)).toContainText("The Glass Orchard");
  await expect(page.getByRole("status").filter({ hasText: "Finished The Night Library" })).toBeAttached();
  // It takes neither the focus nor the page.
  await expect(card(page).locator(":focus")).toHaveCount(0);
  await capture(page, "finished-desktop");

  await card(page).getByRole("button", { name: "Close" }).click();
  await expect(card(page)).toHaveCount(0);
  await readTo(page, 0.5);
  await page.waitForTimeout(1200);
  await readTo(page, 1);
  await page.waitForTimeout(1200);
  await expect(card(page)).toHaveCount(0);
});

test("Start next opens the next book, and Back returns to where the first was opened", async ({ page }) => {
  await open(page, "", ["0", "3", "4"], "");
  await readTo(page, 0.5);
  await readTo(page, 1);
  await start(page).click();
  await expect(page).toHaveURL(/#\/read\/3$/);
  await expect(page.getByRole("banner").getByText("The Glass Orchard")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/#\/$/);
  // The finished book has left the visible queue.
  await expect(page.getByRole("list", { name: "Reading queue" }).getByRole("listitem")).toHaveCount(2);
});

test("a book that fits on the screen is not announced as finished", async ({ page }) => {
  await page.goto("/e2e/fixture.html#/read/0");
  await expect(page.getByText("Mira was shelving")).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(card(page)).toHaveCount(0);
});

for (const rtl of [false, true])
  test(`the card fits a phone${rtl ? ", right to left with larger text" : " with nothing queued"}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await open(page, rtl ? "&large" : "", rtl ? ["3"] : []);
    await readTo(page, 0.5);
    await readTo(page, 1);
    await expect(card(page)).toBeVisible();
    await expect(start(page)).toHaveCount(rtl ? 1 : 0);
    const bounds = (await card(page).boundingBox())!;
    expect(await card(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const button of await card(page).getByRole("button").all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
    // The page ends above the card, and its last line can still be read.
    await readTo(page, 1);
    const last = (await page.getByText("Until the end of this chapter").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(bounds.y);
    await capture(page, "finished-phone" + (rtl ? "-rtl" : ""));
    // Escape closes it from inside, and the reader stays open.
    await card(page).getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("Escape");
    await expect(card(page)).toHaveCount(0);
    await expect(page).toHaveURL(/#\/read\/0/);
  });
