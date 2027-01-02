import { expect, test } from "./component-fixtures.ts";

test("tab renderers follow their own scope during replacement and publication", async ({
  page,
}) => {
  await page.goto("/tests/empty.html");
  const ownership = await page.evaluate(async () =>
    (await import("/tests/tab-renderer-ownership.fixture.ts")).observeRendererOwnership(),
  );
  expect(ownership).toEqual({
    replacementRetained: true,
    replacementReleased: true,
    published: true,
    disposedDuringPublication: true,
    releasedDuringPublication: true,
  });
});
