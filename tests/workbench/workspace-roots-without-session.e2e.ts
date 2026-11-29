import { expect, test } from "@playwright/test";

test("adding and removing roots without a conversation updates the current workspace", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/workspace-roots-without-session-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><html><body></body></html>" }),
  );
  await page.goto("/workspace-roots-without-session-fixture");
  const fixture = "/tests/workspace-roots-without-session.fixture.ts";
  const call = (name: "addRoot" | "removeRoot", root: string) =>
    page.evaluate(
      async ({ fixture, name, root }) => (await import(fixture))[name](root),
      { fixture, name, root },
    );
  const state = () => page.evaluate(async (fixture) => (await import(fixture)).readState(), fixture);

  await call("addRoot", "/first");
  expect(await state()).toEqual({ activeRoots: ["/first"], workspaces: [["/first"]], sessions: 0 });
  await call("addRoot", "/second");
  expect(await state()).toEqual({
    activeRoots: ["/first", "/second"],
    workspaces: [["/first", "/second"]],
    sessions: 0,
  });
  await call("removeRoot", "/first");
  expect(await state()).toEqual({
    activeRoots: ["/second"],
    workspaces: [["/second"]],
    sessions: 0,
  });
  expect(errors).toEqual([]);
});
