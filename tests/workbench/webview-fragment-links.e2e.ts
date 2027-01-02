import { expect, test } from "./fixtures.ts";

test("webview fragment links retain their document and scroll past a resource base", async ({ page }) => {
  await page.goto("/");
  await page.exposeFunction("dispatchWebviewMessage", () => {});
  await page.evaluate(async () => {
    const fixture = await import("/tests/vscode-webview.fixture.ts");
    fixture.dispatchWebview("webview.create", ["fragment-links", "test", "Fragments", 1, { enableScripts: true }]);
    fixture.dispatchWebview("webview.setHtml", ["fragment-links", `<!doctype html><html><head><base href="https://resource.invalid/extension/"></head><body>
      <a href="#" onclick="document.querySelector('output').textContent='clicked'">Open source</a>
      <a href="#target%20section">Jump to section</a><output></output>
      <div style="height:1500px"></div><h2 id="target section">Target section</h2>
      <script>acquireVsCodeApi();</script></body></html>`]);
  });
  const frame = page.frameLocator("[data-webview] iframe");
  try {
    await frame.getByRole("link", { name: "Open source" }).click();
    await expect(frame.locator("output")).toHaveText("clicked");
    await frame.getByRole("link", { name: "Jump to section" }).click();
    await expect.poll(() => frame.locator("h2").evaluate(e => e.getBoundingClientRect().top)).toBeLessThan(500);
    await expect(frame.locator("output")).toHaveText("clicked");
  } finally {
    await page.evaluate(async () => (await import("/tests/vscode-webview.fixture.ts")).disposeWebviews());
  }
});
