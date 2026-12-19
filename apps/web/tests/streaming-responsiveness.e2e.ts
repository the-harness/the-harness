import { expect, test } from "../../../tests/workbench/fixtures.ts";

test("keeps browser main thread responsive during high-speed 1000+ chunk markdown streaming", async ({ page }) => {
  await page.route("**/streaming-responsiveness-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
    }),
  );
  await page.goto("/streaming-responsiveness-fixture");
  const { chunkCount } = await page.evaluate(async () => {
    const mod = await import("/tests/streaming-responsiveness.fixture.ts");
    return mod.mountStreamingFixture();
  });
  expect(chunkCount).toBeGreaterThan(1000);

  const latencies: number[] = [];
  const deadline = Date.now() + 15_000;
  let done = false;
  while (Date.now() < deadline) {
    const t0 = Date.now();
    done = await page.evaluate(() => {
      const text = document.querySelector("[role='region'][aria-label='Messages']")?.textContent ?? "";
      return text.includes("Section 24: Congestion Control 24") && text.includes("Loss 24.2");
    });
    latencies.push(Date.now() - t0);
    if (done) break;
    await page.waitForTimeout(30);
  }

  expect(done).toBe(true);
  const maxLatency = Math.max(...latencies);
  expect(maxLatency).toBeLessThan(200);
});
