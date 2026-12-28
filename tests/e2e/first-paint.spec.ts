import { expect, test } from "@playwright/test";

test.describe("first paint", () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });

  test("chat arrives styled without a blocking stylesheet or hydration", async ({ page }) => {
    const stylesheets: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "stylesheet") stylesheets.push(request.url());
    });

    await page.goto("/");
    await expect(page.locator("main")).toHaveCSS("display", "flex");
    await expect(page.locator("body")).toHaveCSS("font-family", /Geist Variable/);
    await expect(page.locator('textarea[name="message"]')).toBeVisible();
    expect(stylesheets).toEqual([]);

    const summary = page.locator("summary", { hasText: "Short version" });
    await summary.click();
    await expect(page.getByRole("heading", { name: "About Lucien", exact: true })).toBeVisible();
    await expect(page.locator('details a[href="/work"]')).toBeVisible();
  });

  test("content pages keep their cacheable stylesheet", async ({ page }) => {
    await page.goto("/about");
    await expect(page.locator('link[rel="stylesheet"][href]').first()).toBeAttached();
    await expect(page.locator("body")).toHaveCSS("font-family", /Geist Variable/);
  });
});
