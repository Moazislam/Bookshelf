import { expect, test } from "@playwright/test";

test("pairing shows the 6-digit code, focuses No first, and opens first sync after confirmation", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=pair#/settings");
  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await expect(page.getByText("Both apps must be open and on the same Wi-Fi.")).toBeVisible();

  await page.getByRole("button", { name: "Add a device" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a device" });
  await expect(dialog).toBeVisible();

  await expect(dialog.getByText("482 917")).toBeVisible();
  await expect(dialog.getByText("Is the same code on My Phone?")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "No", exact: true })).toBeFocused();

  await dialog.getByRole("button", { name: "Yes, it matches" }).click();

  const mergeDialog = page.getByRole("dialog", { name: /Combine libraries with My Phone/ });
  await expect(mergeDialog).toBeVisible();
  await expect(mergeDialog.getByText("17 books will be added")).toBeVisible();
  await expect(mergeDialog.getByText("and 12 more")).toBeVisible();
  await expect(mergeDialog.getByText("BookShelf saves a copy of your library first.")).toBeVisible();
  await expect(mergeDialog.getByText("Each device asks for its own library.")).toBeVisible();
});

test("first sync combines libraries from Settings > Devices", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=first#/settings");
  await page.getByRole("button", { name: /^Devices/ }).click();
  await expect(page.getByText("My Phone", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Review first sync" }).click();
  const mergeDialog = page.getByRole("dialog", { name: /Combine libraries with My Phone/ });
  await expect(mergeDialog.getByText("3 books are on both devices")).toBeVisible();

  await mergeDialog.getByRole("button", { name: "Combine libraries" }).click();
  await expect(mergeDialog).toHaveCount(0);
  await expect(page.getByText(/Synced just now/)).toBeVisible();
});

test("remote-only book shows device badge and opens after downloading from the reader", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=remote#/library");
  await expect(page.getByText("On Desk PC")).toBeVisible();
  await expect(page.getByText("File missing")).toHaveCount(0);

  await page.getByRole("button", { name: "Open The Glass Orchard" }).click();
  await expect(page.getByText("This book's file is on another device. Download a copy to open it here.")).toBeVisible();
  await page.getByRole("button", { name: "Download", exact: true }).click();

  await expect(page.getByText("At dusk the library grew a second door.")).toBeVisible();
});

test("removals focuses Keep books first and removes books when confirmed", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=removals#/settings");
  await page.getByRole("button", { name: /^Devices/ }).click();
  await expect(page.getByText("My Phone removed 14 books.")).toBeVisible();

  await page.getByRole("button", { name: "Review removals" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove books?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("My Phone removed 14 books. Remove them here too?")).toBeVisible();
  await expect(dialog.getByText("The original files stay on this device.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Keep books" })).toBeFocused();

  await dialog.getByRole("button", { name: "Remove books" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Synced just now/)).toBeVisible();
});

test("phone layout reaches Settings > Devices via section picker and opens Add a device", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/e2e/fixture.html?sync=pair#/settings");

  await page.getByRole("button", { name: /^Settings section,/ }).click();
  const picker = page.getByRole("dialog", { name: "Settings section" });
  await expect(picker).toBeVisible();
  await picker.getByRole("button", { name: "Devices" }).click();

  await expect(page.getByText("Both apps must be open and on the same Wi-Fi.")).toBeVisible();
  await page.getByRole("button", { name: "Add a device" }).click();

  const dialog = page.getByRole("dialog", { name: "Add a device" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("482 917")).toBeVisible();
});
