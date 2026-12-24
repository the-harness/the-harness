import { expect, test } from "./fixtures.ts";

test("automatically loads older pages past a folded long turn until one screen is filled", async ({ page }) => {
  await page.route("**/transcript-autoload-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
    }),
  );
  await page.goto("/transcript-autoload-fixture");
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-autoload.fixture.ts")).mountAutoload("folded-turn"),
  );

  const region = page.getByRole("region", { name: "Messages", exact: true });
  await expect(region).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { autoloadStats: () => { loadOlderCalls: number } }).autoloadStats().loadOlderCalls),
    )
    .toBe(2);

  await expect
    .poll(() => region.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
  await expect(region).toHaveClass(/following-latest/);
  await expect
    .poll(() => region.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThan(1);
});

test("automatically reveals at least one screen of in-memory messages on remount", async ({ page }) => {
  await page.route("**/transcript-autoload-remount", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
    }),
  );
  await page.goto("/transcript-autoload-remount");
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-autoload.fixture.ts")).mountAutoload("remount-hmr"),
  );

  const region = page.getByRole("region", { name: "Messages", exact: true });
  await expect(region).toBeVisible();
  await expect(page.getByText("Earlier message 1\nDetails for turn 1.", { exact: true })).toBeVisible();
  await expect
    .poll(() => region.evaluate((el) => el.scrollHeight > el.clientHeight))
    .toBe(true);
  await expect(region).toHaveClass(/following-latest/);
});
