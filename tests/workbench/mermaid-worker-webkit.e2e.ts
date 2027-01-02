import { expect, test } from "./component-fixtures.ts";

test.use({ browserName: "webkit" });

test("loads Mermaid parsing worker in the development preview", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const parser = page.waitForEvent("worker", (worker) => worker.url().includes("mermaidParser.worker"));
  await page.goto("/tests/empty.html");
  await page.evaluate(async () =>
    (await import("/tests/markdown-engines.fixture.ts")).mountMarkdownEngines(
      "Plain **text**\n\n$x^2$\n\n```mermaid\ngraph TD\n  A[Request] --> B[Response]\n```",
    ),
  );
  const markdown = page.locator(".markdown");
  await expect(markdown.locator("strong")).toHaveText("text");
  await expect(markdown.locator(".katex")).toBeVisible();
  await expect(markdown.locator('svg[id^="mermaid-"]')).toContainText("Response");
  const result = await page.evaluate(async (url) => {
    const worker = new Worker(url, { type: "module" });
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Mermaid worker did not answer")), 10_000);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data);
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          reject(new Error(event.message || "Mermaid worker failed to load"));
        };
        worker.postMessage({
          id: 1,
          action: "canParse",
          payload: { code: "flowchart TD\n  A --> B", theme: "dark" },
        });
      });
    } finally {
      worker.terminate();
    }
  }, (await parser).url());
  expect(result).toEqual({ id: 1, ok: true, result: true });
  expect(errors).toEqual([]);
});
