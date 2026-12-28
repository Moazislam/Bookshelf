import { test, expect, type Page } from "@playwright/test";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  if (process.env.CAPTURE_BOOKSHELF) await page.screenshot({ path: "test-results/" + name + ".png", animations: "disabled" });
}

for (const query of ["collections", "collections-large"]) {
  test(`sidebar collections expand by keyboard and stay open after a reload (${query})`, async ({ page }) => {
    await page.goto(`/e2e/fixture.html?${query}#/`);
    const sidebar = page.getByRole("navigation", { name: "Main" });
    const expand = sidebar.getByRole("button", { name: "Expand Science" });
    await expand.focus();
    await page.keyboard.press("Enter");
    await expect(sidebar.getByRole("button", { name: "Collapse Science" })).toBeFocused();
    expect(new URL(page.url()).hash).toBe("#/");
    await page.reload();
    await sidebar.getByRole("button", { name: /^Expand Space/ }).click();
    const mars = sidebar.getByRole("link", { name: /كتب المريخ/ });
    await mars.click();
    await expect(page).toHaveURL(/collections\/mars$/);
    expect(await sidebar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, `tree-${query}`);
  });
}

test("text size changes one step at a time on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixture.html#/settings");
  await page.getByRole("button", { name: "Settings section, Appearance", exact: true }).click();
  await page.getByRole("dialog").getByText("Reading", { exact: true }).click();
  const more = page.getByRole("button", { name: "Increase font size" });
  await more.scrollIntoViewIfNeeded();
  const box = (await more.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await more.click();
  await expect(page.getByRole("slider", { name: "Font size" })).toHaveValue("105");
  await page.getByRole("button", { name: "Decrease line spacing" }).click();
  await expect(page.getByRole("slider", { name: "Line spacing" })).toHaveValue("1.6");
  await capture(page, "steps-phone");
});

for (const query of ["ltr", "large"]) {
  test(`the selected background sits behind its option and tab on a phone (${query})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/e2e/fixture.html?${query}#/settings`);
    const gap = (box: string, indicator: string, target: string) =>
      page
        .locator(box)
        .first()
        .evaluate(
          (el, [a, b]) => {
            const from = el.querySelector(a)!.getBoundingClientRect();
            const to = el.querySelector(b)!.getBoundingClientRect();
            return Math.max(...(["left", "top", "width", "height"] as const).map((k) => Math.abs(from[k] - to[k])));
          },
          [indicator, target],
        );
    const theme = () => gap('[role="radiogroup"]', ":scope > span", '[aria-checked="true"]');
    const tab = () => gap('nav[aria-label="Main"] > div > div', ":scope > span", '[aria-current="page"]');
    await expect.poll(theme).toBeLessThan(1);
    await page.getByRole("radio", { name: "Dark", exact: true }).click();
    await expect.poll(theme).toBeLessThan(1);
    await capture(page, `glide-${query}`);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Notes" }).click();
    await expect(page.locator('nav[aria-label="Main"] [aria-current="page"]')).toHaveText("Notes");
    await expect.poll(tab).toBeLessThan(1);
  });
}

test("the selected background slides when motion is allowed", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/e2e/fixture.html#/settings");
  const group = page.getByRole("radiogroup").first();
  await expect(group).toBeVisible();
  const properties = await group.evaluate(async (el) => {
    el.querySelectorAll<HTMLElement>('[role="radio"]')[2].click();
    await new Promise(requestAnimationFrame);
    // Only the transform moves, so the page isn't laid out again on every frame.
    return el
      .querySelector(":scope > span")!
      .getAnimations()
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame)));
  });
  expect(properties).toContain("transform");
  expect(properties).not.toContain("width");
});

test("switches have a 44px touch area on phones that their row does not clip", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/e2e/fixture.html#/settings");
  await page.getByRole("button", { name: "Settings section, Appearance", exact: true }).click();
  await page.getByRole("dialog").getByText("Library", { exact: true }).click();
  const toggle = page.getByRole("switch").first();
  await toggle.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const result = await toggle.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    let scroller = el.parentElement!;
    while (getComputedStyle(scroller).overflowX !== "auto") scroller = scroller.parentElement!;
    return {
      hits: [-21, 21].flatMap((d) => [document.elementFromPoint(x + d, y) === el, document.elementFromPoint(x, y + d) === el]),
      scrolls: scroller.scrollHeight > scroller.clientHeight || scroller.scrollWidth > scroller.clientWidth,
    };
  });
  expect(result).toEqual({ hits: [true, true, true, true], scrolls: false });
  await capture(page, "switch-phone");
});

for (const { width, height, query } of [
  { width: 390, height: 844, query: "ltr" },
  { width: 320, height: 568, query: "large" },
  { width: 640, height: 360, query: "ltr" },
]) {
  test(`the dock floats as two islands without hiding the page at ${width} (${query})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/e2e/fixture.html?${query}#/library`);
    const nav = page.getByRole("navigation", { name: "Main" });
    const more = nav.getByRole("button", { name: "More" });
    await expect(more).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const dock = await nav.evaluate((el) => {
      const [tabs, extra] = [...el.firstElementChild!.children].map((island) => island.getBoundingClientRect());
      return {
        gap: Math.max(extra.left - tabs.right, tabs.left - extra.right),
        below: innerHeight - tabs.bottom,
        side: Math.min(tabs.left, extra.left, innerWidth - tabs.right, innerWidth - extra.right),
        controls: [...el.querySelectorAll<HTMLElement>("a, button")].map((item) => {
          const range = document.createRange();
          range.selectNodeContents(item);
          const text = range.getBoundingClientRect();
          const box = item.getBoundingClientRect();
          return {
            size: Math.min(box.width, box.height),
            fits: text.left >= box.left && text.right <= box.right && text.bottom <= box.bottom,
          };
        }),
      };
    });
    expect(dock.gap).toBeCloseTo(8, 0);
    expect(dock.below).toBeCloseTo(12, 0);
    expect(dock.side).toBeGreaterThanOrEqual(12);
    for (const control of dock.controls) {
      expect(control.size).toBeGreaterThanOrEqual(44);
      expect(control.fits).toBe(true);
    }
    await capture(page, `dock-${width}`);
    await page.goto(`/e2e/fixture.html?${query}#/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true }).first()).toBeVisible();
    const main = page.locator("#main-scroll");
    await expect
      .poll(async () => {
        await main.evaluate((el) => (el.scrollTop = el.scrollHeight));
        const end = (await main.locator("> div").first().boundingBox())!;
        return (await nav.boundingBox())!.y - end.y - end.height;
      })
      .toBeGreaterThanOrEqual(-1);
    await more.click();
    await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  });
}

test("Add books leaves the view buttons uncovered on the narrowest phones", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/e2e/fixture.html?large#/library");
  const add = page.getByRole("button", { name: "Add books", exact: true });
  for (const name of ["Library view", "Default layout"]) {
    await expect(page.getByRole("radiogroup", { name, exact: true }).getByRole("radio")).toHaveCount(2);
  }
  const box = (await add.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(64);
  for (const view of await page.getByRole("radio").all()) {
    const other = (await view.boundingBox())!;
    const apart =
      other.x >= box.x + box.width || other.x + other.width <= box.x || other.y >= box.y + box.height || other.y + other.height <= box.y;
    expect(apart).toBe(true);
  }
  await capture(page, "add-320");
});
