import { expect, test } from "./component-fixtures.ts";

test("mounted Dockviews retire attachments and tab service scopes independently", async ({ page }) => {
  await page.goto("/tests/empty.html");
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
