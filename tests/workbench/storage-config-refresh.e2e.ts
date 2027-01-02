import { expect, test } from "./component-fixtures.ts";

test("stored configuration writes and peer updates preserve unknown fields and schema validation", async ({ page, context }) => {
  const errors: string[] = [];
  const peer = await context.newPage();
  for (const browserPage of [page, peer]) browserPage.on("pageerror", error => errors.push(error.message));
  await context.addInitScript(() => {
    const key = "harness:tests:config-refresh:fixture:config";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      values: { "fixture:config-refresh:unknown": { retained: true } },
    }));
  });
  await page.goto("/tests/mount.html?entry=/tests/storage-config-refresh.fixture.ts");
  await peer.goto("/tests/mount.html?entry=/tests/storage-config-refresh.fixture.ts");
  await page.getByRole("button", { name: "Write value" }).click();
  for (const browserPage of [page, peer]) {
    await expect(browserPage.getByLabel("Stored value")).toHaveText("12");
    await expect(browserPage.getByLabel("Unknown field")).toHaveText('{"retained":true}');
  }
  await peer.getByRole("button", { name: "Remove value" }).click();
  for (const browserPage of [page, peer]) await expect(browserPage.getByLabel("Stored value")).toHaveText("Unset");
  await peer.evaluate(() => {
    localStorage.setItem("harness:tests:config-refresh:fixture:config", JSON.stringify({ values: {
      "fixture:config-refresh:number": "invalid",
      "fixture:config-refresh:unknown": { retained: true },
    } }));
  });
  await expect(page.getByLabel("Stored value")).toHaveText("Invalid number");
  await expect(page.getByLabel("Unknown field")).toHaveText('{"retained":true}');
  expect(errors).toEqual([]);
  await peer.close();
});
