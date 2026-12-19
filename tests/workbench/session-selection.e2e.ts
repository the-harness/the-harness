import { expect, test } from "./fixtures.ts";

test("the active session follows the synchronized catalog when the preferred session is removed", async ({
  page,
}) => {
  await page.route("**/session-selection-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }),
  );
  await page.goto("/session-selection-fixture");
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
