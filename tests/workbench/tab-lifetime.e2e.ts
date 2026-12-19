import { expect, test } from "./fixtures.ts";

test("mounted Dockviews retire attachments and tab service scopes independently", async ({ page }) => {
  await page.route("**/tab-lifetime-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }),
  );
  await page.goto("/tab-lifetime-fixture");
  const result = await page.evaluate(async () =>
    (await import("/tests/tab-lifetime.fixture.ts")).observeTabLifetime(),
  );
  expect(result).toEqual({
    mounted: true,
    survivedUnmount: true,
    restored: true,
    retiredIgnored: true,
    replacementError: true,
    replaced: true,
    retiredScopes: true,
    siblingAlive: true,
  });
});
