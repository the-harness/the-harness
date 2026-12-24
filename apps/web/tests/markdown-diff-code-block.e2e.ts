import { expect, test } from "../../../tests/workbench/fixtures.ts";

test("renders fenced diff code blocks with diff language and preserves +/- lines", async ({ page }) => {
  const diffMarkdown = [
    "```diff",
    "--- a/config.ts",
    "+++ b/config.ts",
    "@@ -1,2 +1,2 @@",
    "-const timeout = 100;",
    "+const timeout = 500;",
    " const retries = 3;",
    "```",
  ].join("\n");

  await page.route("**/markdown-diff-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
    }),
  );
  await page.goto("/markdown-diff-fixture");
  await page.evaluate(
    async ({ text }) => {
      const mod = await import("/tests/chat-round3.fixture.ts");
      mod.mountChatContent("markdown", text);
    },
    { text: diffMarkdown },
  );

  const codeBlock = page.locator(".md-code-block").first();
  await expect(codeBlock).toBeVisible({ timeout: 10_000 });
  await expect(codeBlock.locator(".md-code-lang")).toHaveText("diff");

  const code = codeBlock.locator("pre code");
  await expect(code).toContainText("--- a/config.ts");
  await expect(code).toContainText("+++ b/config.ts");
  await expect(code).toContainText("@@ -1,2 +1,2 @@");
  await expect(code).toContainText("-const timeout = 100;");
  await expect(code).toContainText("+const timeout = 500;");
  await expect(code).toContainText("const retries = 3;");
});
