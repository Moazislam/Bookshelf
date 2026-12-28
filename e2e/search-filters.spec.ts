import { test, expect } from "@playwright/test";

test("Enter on Clear filters resets search without opening a book", async ({ page }) => {
  await page.goto("/e2e/fixture.html#/library");
  await page.getByText("Search documents, notes, highlights…").click();
  await page.getByPlaceholder("Search books, notes and highlights…").fill("the");
  const shown = page.getByText(/\d+ shown/);
  await expect(shown).toHaveText(/^[2-9] shown$/);
  const count = await shown.innerText();
  const book = page.getByLabel("Book", { exact: true });
  await book.selectOption("0");
  await expect(shown).toHaveText("1 shown");
  await page.getByRole("button", { name: "Clear filters" }).press("Enter");
  await expect(shown).toHaveText(count, { timeout: 2500 });
  await expect(page).toHaveURL(/#\/library$/);
});

for (const [width, height] of [
  [640, 360],
  [390, 420],
  [320, 568],
]) {
  test("search results can be opened at " + width + " by " + height + " with large text", async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/e2e/fixture.html?large#/library");
    await page.getByRole("button", { name: "Search your library" }).click();
    await page.getByPlaceholder("Search books, notes and highlights…").fill("the");
    await expect(page.getByText(/\d+ shown/)).toBeVisible();
    const count = page.getByText(/\d+ shown/);
    await expect(count).toHaveCSS("direction", "ltr");
    await page.screenshot({ path: test.info().outputPath("search.png"), animations: "disabled" });
    const hit = page.locator('[cmdk-item][data-value="doc-0"]');
    await expect(hit).toBeInViewport({ ratio: 0.5, timeout: 2500 });
    const filters = page.getByRole("button", { name: /^Filters/ });
    await filters.click();
    await page.getByLabel("Book", { exact: true }).selectOption("0");
    await expect(count).toHaveText("1 shown");
    await filters.click();
    await expect(filters).toHaveText("Filters (1)");
    await expect(page.getByLabel("Book", { exact: true })).toBeHidden();
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(count).toHaveText("6 shown");
    await hit.click();
    await expect(page).toHaveURL(/#\/read\/0/);
  });
}
