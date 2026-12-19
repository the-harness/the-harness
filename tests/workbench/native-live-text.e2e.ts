import { expect, test } from "./fixtures.ts";

const fixture = "/tests/native-live-text.fixture.ts";
test.beforeEach(async ({ page }) => {
  await page.route("**/native-live-text-fixture", route => route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }));
  await page.goto("/native-live-text-fixture");
});

test("native live text retains value and user caret across asynchronous status updates", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).open({ selection: [1, 3] }), fixture);
  const field = page.getByRole("textbox");
  await expect(field).toHaveValue("prefilled");
  await field.fill("typed value");
  await field.evaluate((element: HTMLInputElement) => element.setSelectionRange(3, 5));
  await page.evaluate(async path => (await import(path)).asyncStatus(), fixture);
  await expect(page.getByRole("dialog")).toContainText("Updated title");
  await expect(page.getByRole("progressbar")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Checking");
  await expect(field).toHaveValue("typed value");
  expect(await field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([3, 5]);
  expect(await page.evaluate(async path => (await import(path)).result(), fixture)).toMatchObject({ sameRequest: true, value: "typed value", events: ["value:typed value"] });
});

test("native live text applies explicit selections and programmatic value changes", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).open(), fixture);
  const field = page.getByRole("textbox");
  await expect(field).toHaveValue("prefilled");
  await expect.poll(() => field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 9]);
  await page.evaluate(async path => (await import(path)).update({ selection: [2, 2] }), fixture);
  await expect.poll(() => field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([2, 2]);
  await field.evaluate((element: HTMLInputElement) => element.setSelectionRange(4, 4));
  await page.evaluate(async path => (await import(path)).update({ selection: [2, 2] }), fixture);
  await expect.poll(() => field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([2, 2]);
  await page.evaluate(async path => (await import(path)).update({ value: "replacement" }), fixture);
  await expect(field).toHaveValue("replacement");
  await expect.poll(() => field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([2, 2]);
  await page.evaluate(async path => (await import(path)).update({ selection: [1, 5] }), fixture);
  await expect.poll(() => field.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([1, 5]);
});

test("native live text only blocks error validation and leaves acceptance visible", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).open({ value: "accepted", validation: { message: "Error", severity: "error" } }), fixture);
  const field = page.getByRole("textbox");
  await field.press("Enter");
  expect(await page.evaluate(async path => (await import(path)).result(), fixture)).toMatchObject({ events: [], visible: true });
  for (const severity of ["warning", "info"] as const) {
    await page.evaluate(async ({ fixture, severity }) => (await import(fixture)).update({ validation: { message: severity, severity } }), { fixture, severity });
    await field.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
  }
  expect(await page.evaluate(async path => (await import(path)).result(), fixture)).toMatchObject({ events: ["accept:accepted", "accept:accepted"], visible: true });
});

test("native live text places actions around the field and reports original action identities without accepting", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).open(), fixture);
  const field = page.getByRole("textbox");
  const header = page.getByRole("button", { name: "Header action" });
  const after = page.getByRole("button", { name: "After field action" });
  const inside = page.getByRole("button", { name: "In field action" });
  const boxes = await Promise.all([field.boundingBox(), header.boundingBox(), after.boundingBox(), inside.boundingBox()]);
  const [f, h, a, i] = boxes;
  expect(f && h && a && i).toBeTruthy();
  expect(h!.y + h!.height).toBeLessThanOrEqual(f!.y);
  expect(a!.x).toBeGreaterThanOrEqual(f!.x + f!.width);
  expect(i!.x).toBeGreaterThan(f!.x);
  expect(i!.x + i!.width).toBeLessThanOrEqual(f!.x + f!.width);
  expect(i!.y).toBeGreaterThanOrEqual(f!.y);
  expect(i!.y + i!.height).toBeLessThanOrEqual(f!.y + f!.height);
  for (const button of [header, after, inside]) await button.click();
  expect(await page.evaluate(async path => (await import(path)).result(), fixture)).toMatchObject({ events: ["action:Header action", "action:After field action", "action:In field action"], identities: [true, true, true], visible: true });
});

for (const action of ["hide", "dispose", "replace"] as const) {
  test(`native text ${action} retains the input opened by its hide callback`, async ({ page }) => {
    expect(await page.evaluate(async ({ fixture, action }) => (await import(fixture)).reenter(action), { fixture, action })).toEqual({ hides: action === "dispose" ? 1 : 2, title: "Nested" });
    await expect(page.getByRole("dialog")).toContainText("Nested");
  });
}

test("retired native text DOM and direct interactions cannot affect the current owner", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).staleDom(), fixture)).toEqual({ events: [], value: "retained", oldValue: "prefilled" });
  await expect(page.getByRole("textbox")).toHaveValue("retained");
});

test("native text scope disposal prevents reentrant reopening", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).retireScope(), fixture)).toEqual({ hides: 1, active: null });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("native text snapshots actions and selection arrays on creation and update", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).snapshots(), fixture)).toEqual({ initial: { count: 1, identity: true, selection: [1, 3] }, updated: { count: 1, identity: true, selection: [2, 2] } });
});
