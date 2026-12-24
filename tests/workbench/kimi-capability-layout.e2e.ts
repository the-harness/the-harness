import { expect, test, open, capture } from "./integrations-next.fixture.ts";

test("Kimi plugin MCP controls stay within a narrow capability panel", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "capabilities");
  await capture(page, "kimi-mcp-long-name");
  await expect.poll(() => page.locator(".kimi-plugin-details").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Disable", exact: true })).toBeInViewport();
});
