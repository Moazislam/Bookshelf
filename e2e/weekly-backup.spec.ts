import { expect, test } from "@playwright/test";

test("weekly desktop backup records one dated ZIP and stays off after opting out", async ({ page }) => {
  const saved = new Date("2026-12-01T12:00:00Z");
  await page.clock.setFixedTime(saved);
  await page.goto("/e2e/fixture.html#/settings");
  const openBackup = async () => {
    // The startup check runs before the library paint signal.
    await expect(page.locator("body")).toHaveAttribute("data-paint-count", "1");
    await page.getByText("Data & backup", { exact: true }).first().click();
  };
  const paths = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("backupPaths") ?? "[]"));
  const choose = page.getByRole("button", { name: /Choose backup folder/ });
  const disable = page.getByRole("button", { name: "Turn off weekly backups" });
  const timestamp = await page.evaluate((ms) => new Date(ms).toLocaleString(), saved.getTime());
  const recorded = page.getByText("Last recorded backup — " + timestamp, { exact: true });

  await openBackup();
  await expect(page.getByText(/No backup recorded/)).toBeVisible();
  expect(await paths()).toEqual([]);
  await choose.click();
  await expect(recorded).toBeVisible();
  const first = await paths();
  expect(first).toEqual([expect.stringMatching(/^C:\/Private backups\/BookShelf-2026-12-01-[\da-f-]{36}\.zip$/i)]);

  await page.clock.setFixedTime(new Date("2026-12-07T12:00:00Z"));
  await page.reload();
  await openBackup();
  await expect(recorded).toBeVisible();
  await expect(disable).toBeVisible();
  expect(await paths()).toEqual(first);
  await disable.click();
  await expect(choose).toBeVisible();

  await page.clock.setFixedTime(new Date("2026-12-09T12:00:00Z"));
  await page.reload();
  await openBackup();
  await expect(choose).toBeVisible();
  await expect(recorded).toBeVisible();
  expect(await paths()).toEqual(first);
});
