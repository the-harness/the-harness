import { expect, test } from "./fixtures.ts";

const fixture = "/tests/native-live-picker.fixture.ts";

test.beforeEach(async ({ page }) => {
  await page.route("**/native-live-picker-fixture", route =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/native-live-picker-fixture");
});

for (const action of ["hide", "dispose", "replace"] as const) {
  test(`native picker ${action} preserves the picker opened by its hide callback`, async ({ page }) => {
    const result = await page.evaluate(async ({ fixture, action }) =>
      (await import(fixture)).reenter(action), { fixture, action });
    expect(result).toEqual({ hides: action === "dispose" ? 1 : 2, title: "Nested" });
    await expect(page.getByRole("dialog")).toContainText("Nested");
  });
}

test("retired native picker interactions cannot change or accept the current owner", async ({ page }) => {
  const result = await page.evaluate(async path => (await import(path)).staleInteractions(), fixture);
  expect(result).toEqual({ events: [], value: "retained", oldValue: "" });
  await expect(page.getByRole("combobox")).toHaveValue("retained");
});

test("scope disposal prevents native hide callbacks from reopening inputs", async ({ page }) => {
  const result = await page.evaluate(async path => (await import(path)).retireScope(), fixture);
  expect(result).toEqual({ hides: 1, active: null });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("native picker copies state arrays and retains item identity", async ({ page }) => {
  const result = await page.evaluate(async path => (await import(path)).snapshots(), fixture);
  expect(result).toEqual({ initial: { items: 1, selected: 1, active: 1, buttons: 1 }, originalIdentity: true, labels: ["Alpha", "Beta"] });
  await expect(page.getByRole("option")).toHaveText(["Alpha", "Beta"]);
  await expect(page.getByRole("checkbox", { name: "Alpha", exact: true })).toBeChecked();
});
