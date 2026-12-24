import { expect, test } from "./fixtures.ts";

for (const scenario of [
  { name: "plain text", text: "Processed: **plain text**" },
  { name: "math", text: "Inline: $x^2 + y^2 = z^2$\n\n$$\nE = mc^2\n$$" },
  { name: "Mermaid", text: "```mermaid\ngraph TD\n  A[Request] --> B[Response]\n```" },
]) {
  test(`renders ${scenario.name} without missing Markdown engines`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/markdown-engines-fixture", (route) => route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><div id="app"></div>',
    }));
    await page.goto("/markdown-engines-fixture");
    await page.evaluate(async (text) =>
      (await import("/tests/markdown-engines.fixture.ts")).mountMarkdownEngines(text),
    scenario.text);
    const markdown = page.locator(".markdown");
    if (scenario.name === "math") {
      await expect(markdown.locator(".katex")).toHaveCount(2);
      await expect(markdown.locator(".katex-display")).toBeVisible();
      await expect(markdown.locator(".katex").first()).toHaveCSS("font-family", /KaTeX_Main/);
    } else if (scenario.name === "Mermaid") {
      const diagram = markdown.locator('svg[id^="mermaid-"]');
      await expect(diagram).toBeVisible();
      await expect(diagram).toContainText("Request");
      await expect(diagram).toContainText("Response");
    } else {
      await expect(markdown.locator("strong")).toHaveText("plain text");
    }
    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
  });
}

test("copy table as Markdown preserves links, emphasis, inline code and alignment", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/markdown-engines-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/markdown-engines-fixture");
  const text = [
    "| Item | Details |",
    "| :--- | ---: |",
    "| **Ready** | [Documentation](https://example.com/docs) and `value` |",
    String.raw`| Pipe | a\|b |`,
    String.raw`| Path | a\\\|b |`,
  ].join("\n");
  await page.evaluate(async (text) =>
    (await import("/tests/markdown-engines.fixture.ts")).mountMarkdownEngines(text), text,
  );
  await page.getByRole("button", { name: "Copy as Markdown", exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await expect(page.getByRole("button", { name: "Markdown copied", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Copy as CSV", exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Item,Details\nReady,Documentation and value\nPipe,a|b\nPath,a\\|b");
});
