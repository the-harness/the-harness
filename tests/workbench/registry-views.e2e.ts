import { expect, test } from "./component-fixtures.ts";

test("the extension registry observes scoped changes and rejects direct deletion", async ({
  page,
}) => {
  await page.goto("/tests/empty.html");
  const result = await page.evaluate(async () =>
    (await import("/tests/workbench-registry-views.fixture.ts")).exerciseExtensionRegistry(),
  );
  expect(result).toEqual({
    bypassed: false,
    retained: true,
    registrations: [false, true, false],
  });
});
