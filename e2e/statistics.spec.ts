import { test, expect, type Page } from "@playwright/test";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}
const year = async (page: Page, query = "ltr") => {
  await page.goto(`/e2e/fixture.html?${query}#/stats`);
  await page.getByRole("radio", { name: "Year", exact: true }).click();
  await expect(page.getByText("Last 365 days")).toBeVisible();
};

for (const { width, query } of [
  { width: 1440, query: "ltr" },
  { width: 1440, query: "large" },
  { width: 1100, query: "ltr" },
  { width: 800, query: "ltr" },
]) {
  test(`the year shows one square per day, moved through by arrow keys, at ${width} (${query})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    await year(page, query);
    const grid = page.getByRole("grid", { name: "Reading time by day" });
    const days = grid.getByRole("gridcell");
    await expect(days).toHaveCount(365);
    await expect(grid.locator('[tabindex="0"]')).toHaveCount(1);
    // Today is in view even where the calendar scrolls, and the page itself doesn't scroll sideways.
    await expect(days.and(page.locator('[data-day="364"]'))).toBeInViewport({ ratio: 0.9 });
    expect(await page.locator("#main-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width >= 1100) await expect(page.locator('[data-day="0"]')).toBeInViewport({ ratio: 0.9 });
    const size = await page.locator('[data-day="200"]').evaluate((el) => [el.offsetWidth, el.offsetHeight]);
    expect(Math.min(...size)).toBeGreaterThanOrEqual(10);
    expect(Math.abs(size[0] - size[1])).toBeLessThanOrEqual(1);

    await grid.locator('[tabindex="0"]').focus();
    await page.keyboard.press("End");
    const at = (day: number) => expect(page.locator(`[data-day="${day}"]`)).toBeFocused();
    await at(364);
    await page.keyboard.press("ArrowRight");
    await at(364);
    await page.keyboard.press("ArrowLeft");
    await at(357);
    await page.keyboard.press("ArrowUp");
    await at(356);
    await expect(page.locator('[data-day="356"]')).toHaveAttribute("aria-selected", "true");
    await capture(page, `year-${width}-${query}`);
    await page.keyboard.press("Home");
    await at(0);
    await expect(page.locator('[data-day="0"]')).toBeInViewport();
  });
}

test("phones keep bars for the year", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await year(page);
  await expect(page.getByRole("grid")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Reading time by date" }).getByRole("button")).toHaveCount(6);
  await capture(page, "year-phone");
});

test("the Home activity chart is one tab stop and names the selected day", async ({ page }) => {
  await page.goto("/e2e/fixture.html#/");
  const chart = page.getByRole("group", { name: "Reading time by date" });
  const bars = chart.getByRole("button");
  await expect(bars).toHaveCount(14);
  await chart.scrollIntoViewIfNeeded();
  await chart.locator('[tabindex="0"]').focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(bars.nth(1)).toBeFocused();
  await expect(bars.nth(1)).toHaveAttribute("aria-pressed", "true");
  const label = (await bars.nth(1).getAttribute("aria-label"))!;
  await expect(chart.locator("..").locator("p")).toContainText(label.split(", ")[0]);
  const heights = await bars.locator("span").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThan(3);
  await capture(page, "home-activity");
});
