import { expect, test } from "@playwright/test";

const savedPositionKey = "pdf-open-position";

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

test("opening a PDF with a saved position does not rewrite it until the reader scrolls", async ({ page }) => {
  const pdf = pdfWithPages(Array.from({ length: 12 }, (_, i) => `80 150 240 200 re f\nBT /F1 18 Tf 80 400 Td (Page ${i + 1}) Tj ET`));
  await page.route("**/doc/0", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
  );
  await page.addInitScript((key) => {
    if (window.top !== window) return;
    type Invoke = (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
    type SaveCall = { documentId: string; locator: string; progress: number };
    const win = window as Window & { __TAURI_INTERNALS__?: { invoke?: Invoke }; __pdfSaveCalls?: SaveCall[] };
    const calls: SaveCall[] = [];
    win.__pdfSaveCalls = calls;
    const internals = (win.__TAURI_INTERNALS__ ??= {});

    // Extend the shared fixture's IPC mock as soon as it installs its handler.
    Object.defineProperty(internals, "invoke", {
      configurable: true,
      set(invoke: Invoke) {
        Object.defineProperty(internals, "invoke", {
          configurable: true,
          writable: true,
          value: async (cmd: string, args?: Record<string, unknown>, options?: unknown) => {
            if (cmd === "get_reading_position" && args?.documentId === "0") {
              return JSON.parse(sessionStorage.getItem(key) ?? "null");
            }
            if (cmd === "save_reading_position" && args?.documentId === "0") {
              calls.push(args as SaveCall);
              sessionStorage.setItem(key, JSON.stringify(args));
              return false;
            }
            return invoke(cmd, args, options);
          },
        });
      },
    });
  }, savedPositionKey);

  type SaveCall = { documentId: string; locator: string; progress: number };
  const saveCalls = () => page.evaluate(() => (window as Window & { __pdfSaveCalls?: SaveCall[] }).__pdfSaveCalls ?? []);
  const savedLocator = () =>
    page.evaluate((key) => (JSON.parse(sessionStorage.getItem(key) ?? "null") as { locator?: string } | null)?.locator, savedPositionKey);

  await page.goto("/e2e/fixture.html?pdf#/read/0");
  const viewer = page.locator(".pdf-scroll");
  const pageInput = page.getByLabel("Go to page", { exact: true });
  await expect(pageInput).toHaveValue("1");
  await expect(page.locator('[data-pdf-page="1"] .pdf-base-canvas[style*="opacity: 1"]')).toBeVisible();

  // Scroll to a later page and wait until the position is saved.
  const box = (await viewer.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 600);
    expect(Number(await pageInput.inputValue())).toBeGreaterThanOrEqual(4);
  }).toPass({ timeout: 10_000, intervals: [150] });

  const scrolledPage = await pageInput.inputValue();
  await expect.poll(async () => (await saveCalls()).length).toBeGreaterThan(0);
  await expect.poll(savedLocator).toMatch(new RegExp(`^${scrolledPage}@`));

  // Reload and wait 2.5 s: restoring the saved page must not trigger save_reading_position.
  await page.reload();
  const restoredLocator = await savedLocator();
  expect(restoredLocator).toBeTruthy();
  const restoredPage = restoredLocator!.split("@")[0];
  await expect(pageInput).toHaveValue(restoredPage);
  await page.waitForTimeout(2500);
  expect(await saveCalls()).toEqual([]);

  // Scrolling after reopening saves the new position.
  const reloadedBox = (await viewer.boundingBox())!;
  await page.mouse.move(reloadedBox.x + reloadedBox.width / 2, reloadedBox.y + reloadedBox.height / 2);
  const startPage = Number(restoredPage);
  await expect(async () => {
    await page.mouse.wheel(0, 600);
    expect(Number(await pageInput.inputValue())).toBeGreaterThan(startPage);
  }).toPass({ timeout: 10_000, intervals: [150] });

  const nextPage = await pageInput.inputValue();
  await expect.poll(async () => (await saveCalls()).length).toBeGreaterThan(0);
  await expect.poll(savedLocator).toMatch(new RegExp(`^${nextPage}@`));
});
