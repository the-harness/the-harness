import { expect, test } from "./component-fixtures.ts";

test("the active session follows the synchronized catalog when the preferred session is removed", async ({
  page,
}) => {
  await page.goto("/tests/empty.html");
  const observed = await page.evaluate(async () =>
    (await import("/tests/session-selection.fixture.ts")).observeSessionSelection(),
  );
  expect(observed).toEqual({
    beforeSnapshot: { activeId: "preferred", currentId: null },
    afterSnapshot: { activeId: "preferred", currentId: "preferred" },
    afterRemoteDeletion: { activeId: "fallback", currentId: "fallback" },
    afterEmptySnapshot: { activeId: "", currentId: null },
  });
});
