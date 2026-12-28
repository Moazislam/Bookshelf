import { expect, test, type Page } from "@playwright/test";

// Page 1 has "zebra" only in its left margin, which a 10% side trim cuts off.
// Page 2 has "zebra" in the main text.
function marginPdf() {
  const streams = [
    "BT /F1 12 Tf 150 300 Td (alpha body text) Tj ET\nBT /F1 9 Tf 6 200 Td (zebra) Tj ET",
    "BT /F1 12 Tf 150 300 Td (zebra in body) Tj ET",
  ];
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

/** Where the current match is drawn, and whether its page is trimmed. */
function currentMatch(page: Page) {
  return page.evaluate(() => {
    const range = [...(CSS.highlights.get("bookshelf-pdf-find-current") ?? [])][0] as Range | undefined;
    if (!range) return null;
    let wrapper = range.startContainer.parentElement;
    while (wrapper && wrapper.style.overflow !== "clip" && wrapper.style.overflow !== "visible") wrapper = wrapper.parentElement;
    if (!wrapper) return null;
    const rect = range.getBoundingClientRect();
    const box = wrapper.getBoundingClientRect();
    const inside = (outer: { left: number; right: number; top: number; bottom: number }) =>
      rect.left >= outer.left - 1 && rect.right <= outer.right + 1 && rect.top >= outer.top - 1 && rect.bottom <= outer.bottom + 1;
    const onScreen = inside({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    const full = (wrapper.firstElementChild as HTMLElement).getBoundingClientRect();
    return {
      text: range.toString(),
      // Where the match starts across the whole, untrimmed page width.
      inMargin: (rect.left - full.left) / full.width < 0.1,
      trimmed: wrapper.style.overflow === "clip",
      visible: onScreen && (wrapper.style.overflow !== "clip" || inside(box)),
    };
  });
}

for (const width of [1440, 390])
  test("PDF search shows trimmed margins for a match hidden there at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(() => sessionStorage.setItem("trim", JSON.stringify({ "0": 10 })));
    await page.route("**/doc/0", (route) =>
      route.fulfill({ body: marginPdf(), contentType: "application/pdf", headers: { "Access-Control-Allow-Origin": "*" } }),
    );
    await page.goto("/e2e/fixture.html?pdf#/read/0");
    await expect(page.locator(".pdf-base-canvas").first()).toBeAttached();

    await page.keyboard.press("ControlOrMeta+f");
    const input = page.getByRole("textbox", { name: "Find in PDF" });
    // Typing selects the first match, the one in page 1's margin: the trim lifts and the match is on screen.
    await input.fill("zebra");
    await expect.poll(() => currentMatch(page)).toMatchObject({ text: "zebra", inMargin: true, trimmed: false, visible: true });

    // The next match is in the main text: the trim comes back.
    await page.getByRole("button", { name: "Next match" }).click();
    await expect.poll(() => currentMatch(page)).toMatchObject({ text: "zebra", inMargin: false, trimmed: true, visible: true });

    // Back to the margin match, then closing search trims again.
    await page.getByRole("button", { name: "Previous match" }).click();
    await expect.poll(() => currentMatch(page)).toMatchObject({ inMargin: true, trimmed: false, visible: true });
    await input.press("Escape");
    await expect
      .poll(() =>
        page.evaluate(() => [...document.querySelectorAll<HTMLElement>("div.absolute")].some((el) => el.style.overflow === "clip")),
      )
      .toBe(true);
  });
