import { expect, test } from "@playwright/test";

/**
 * Only the page column scrolls. The window itself must never get a second
 * scrollbar: an absolutely positioned element (an sr-only table caption) once
 * escaped the column on the settings page and stretched the whole document.
 */
const SCREENS = ["/", "/datasets", "/pipelines", "/sql", "/charts", "/dashboards", "/settings"];

for (const path of SCREENS) {
  test(`${path} scrolls inside the page column only`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    // Wait for data-driven sections (the settings tables) to finish loading.
    await expect(page.getByRole("status")).toHaveCount(0);
    const sizes = await page.evaluate(() => {
      const root = document.scrollingElement as HTMLElement;
      return { scroll: root.scrollHeight, client: root.clientHeight };
    });
    expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
  });
}
