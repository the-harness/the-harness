import { expect, test } from "./fixtures.ts";

test("the extension registry observes scoped changes and rejects direct deletion", async ({
  page,
}) => {
  await page.goto("/tests/workbench-registry-views.fixture.html");
  const result = await page.evaluate(async () =>
    (await import("/tests/workbench-registry-views.fixture.ts")).exerciseExtensionRegistry(),
  );
  expect(result).toEqual({
    bypassed: false,
    retained: true,
    registrations: [false, true, false],
  });
});
