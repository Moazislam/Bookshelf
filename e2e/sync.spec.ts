import { expect, test, type Page } from "@playwright/test";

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
  await expect(page.getByText(/Synced just now/).first()).toBeVisible();
});

test("remote-only book shows device badge and downloads and opens automatically from one tap", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=remote#/library");
  await expect(page.getByText("On Desk PC").first()).toBeVisible();
  await expect(page.getByText("File missing")).toHaveCount(0);

  // Reachable peer: tapping the book downloads and opens it in one step.
  await page.getByRole("button", { name: "Open The Glass Orchard" }).click();
  await expect(page.getByText("At dusk the library grew a second door.")).toBeVisible();
});

test("unreachable remote-only book explains why and shows Download page", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=remote-offline#/library");
  await page.getByRole("button", { name: "Open The Glass Orchard" }).click();
  await expect(page.getByText("Open BookShelf on Desk PC on the same Wi-Fi to get this book.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Download", exact: true })).toBeVisible();
});

test("status shows neutral pending changes, recent activity, and 7-day Undo combine", async ({ page }) => {
  await page.goto("/e2e/fixture.html?sync=status#/settings");
  await page.getByRole("button", { name: /^Devices/ }).click();
  await expect(page.getByText("3 changes will sync when Pixel 9 is open")).toBeVisible();
  await expect(page.getByText("Not connected")).toHaveCount(0);
  await expect(page.getByText("Recent activity")).toBeVisible();
  await expect(page.getByText("2 books added, reading progress updated")).toBeVisible();
  await expect(page.getByText("Undo recent combine")).toBeVisible();

  await page.getByRole("button", { name: "Undo combine" }).click();
  const confirm = page.getByRole("dialog", { name: /Undo combining with Pixel 9/ });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Undo combine" }).click();
  await expect(page.getByText("No paired devices yet.")).toBeVisible();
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
  await expect(page.getByText(/Synced just now/).first()).toBeVisible();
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

test("sidebar starts pairing with a code, unblocks the firewall and turns sync off again when nothing was added", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/e2e/fixture.html?sync=start&blocked#/");
  await page.getByRole("button", { name: "Sync with phone" }).click();

  const dialog = page.getByRole("dialog", { name: "Add a device" });
  await expect(dialog.getByRole("img", { name: /Pairing code/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Fix it" }).click();
  await expect(dialog.getByText("Windows is blocking BookShelf")).toHaveCount(0);

  // A stray click outside must not end pairing.
  await page.mouse.click(5, 790);
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("pc-code.png") });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto("/e2e/fixture.html?sync=start#/settings");
  await page.getByRole("button", { name: "Devices", exact: true }).click();
  await expect(page.getByRole("switch", { name: "Sync with my other devices" })).not.toBeChecked();
  await page.getByRole("button", { name: "Add a device" }).click();
  await expect(dialog.getByRole("img", { name: /Pairing code/ })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  });

  /** Stands in for the camera with a still picture, and for the decoder with a given text. */
  async function fakeCamera(page: Page, text: string | null) {
    await page.addInitScript((code) => {
      const live = { tracks: 0 };
      Object.assign(window, { liveCamera: live });
      const getUserMedia = () => {
        if (code === null) return Promise.reject(new DOMException("", "NotAllowedError"));
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 480;
        const context = canvas.getContext("2d")!;
        window.setInterval(() => context.fillRect(0, 0, 480, 480), 50);
        const stream = canvas.captureStream(20);
        for (const track of stream.getTracks()) {
          live.tracks++;
          const stop = track.stop.bind(track);
          track.stop = () => {
            if (track.readyState === "live") live.tracks--;
            stop();
          };
        }
        return Promise.resolve(stream);
      };
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia } });
      window.Worker = class extends EventTarget {
        onmessage: ((event: { data: string | null }) => void) | null = null;
        postMessage() {
          window.setTimeout(() => this.onmessage?.({ data: code }), 300);
        }
        terminate() {}
      } as unknown as typeof Worker;
    }, text);
  }
  const liveTracks = (page: Page) => page.evaluate(() => (window as unknown as { liveCamera: { tracks: number } }).liveCamera.tracks);

  test("Home card scans the code, shows both libraries, and combines in 4 actions", async ({ page }) => {
    await fakeCamera(page, "bookshelf://pair?v=1");
    await page.goto("/e2e/fixture.html?sync=start#/");
    await page.getByRole("button", { name: "Sync with computer" }).click();
    const mergeDialog = page.getByRole("dialog", { name: /Combine libraries with Desk PC/ });
    await expect(mergeDialog).toBeVisible();
    await expect(mergeDialog.getByText("This phone")).toBeVisible();
    await expect(mergeDialog.getByText("4 books added")).toBeVisible();
    await expect(mergeDialog.getByText("Both devices save a copy first.")).toBeVisible();
    expect(await liveTracks(page)).toBe(0);
    await mergeDialog.getByRole("button", { name: "Combine libraries" }).click();
    await expect(mergeDialog).toHaveCount(0);
  });

  test("More drawer shows sync status on the phone", async ({ page }) => {
    await page.goto("/e2e/fixture.html?sync=status#/");
    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByText("3 changes will sync when Pixel 9 is open")).toBeVisible();
  });

  test("an old code explains itself", async ({ page }) => {
    await fakeCamera(page, "bookshelf://pair?expired");
    await page.goto("/e2e/fixture.html?sync=start#/");
    await page.getByRole("button", { name: "Sync with computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a device" });
    await expect(dialog.getByRole("alert")).toHaveText("That code is no longer active. Scan the one on your computer now.");
    await expect(dialog.getByRole("button", { name: "Scan again" })).toBeVisible();
  });

  test("a foreign code keeps the camera on until the window closes", async ({ page }) => {
    await fakeCamera(page, "https://example.com");
    await page.goto("/e2e/fixture.html?sync=start#/");
    const dialog = page.getByRole("dialog", { name: "Add a device" });
    await page.getByRole("button", { name: "Sync with computer" }).click();
    await expect(dialog.getByText("That isn't a BookShelf code.", { exact: false })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("phone-scan.png") });
    expect(await liveTracks(page)).toBe(1);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => liveTracks(page)).toBe(0);
  });

  test("a refused camera still leaves the list", async ({ page }) => {
    await fakeCamera(page, null);
    await page.goto("/e2e/fixture.html?sync=start#/");
    await page.getByRole("button", { name: "Sync with computer" }).click();
    const dialog = page.getByRole("dialog", { name: "Add a device" });
    await expect(dialog.getByRole("button", { name: "Allow camera" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("phone-refused.png") });
    await dialog.getByRole("button", { name: "Can't scan? Pick from list" }).click();
    await expect(dialog.getByText("No computers found yet. Still looking.")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("phone-list.png") });
  });

  test("the Home card stays hidden once dismissed", async ({ page }) => {
    await page.goto("/e2e/fixture.html?sync=start#/");
    await page.getByRole("button", { name: "Hide sync card" }).click();
    await expect(page.getByRole("button", { name: "Sync with computer" })).toHaveCount(0);
  });
});
