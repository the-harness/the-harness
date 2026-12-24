import { expect, test } from "./fixtures.ts";

const fixture = "/tests/live-picker-bridge.fixture.ts";
test.beforeEach(async ({ page }) => {
  await page.route("**/live-picker-bridge-fixture", route =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/live-picker-bridge-fixture");
});

test("retiring text inputs retains one host router and ignores released IDs", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).retireTextMany(), fixture)).toEqual({commands:["__win.inputBox"], active:null});
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("text input updates and disposal wait for main-thread acknowledgement", async ({ page }) => {
  expect(await page.evaluate(async path => (await import(path)).orderedText(), fixture)).toEqual(["window.showLiveInputBox"]);
  expect(await page.evaluate(async path => (await import(path)).acknowledge(), fixture)).toEqual({
    calls:["window.showLiveInputBox", "window.updateInputBox", "window.hideLiveInputBox", "window.disposeLiveInputBox"], active:null,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("live input releases replaced action objects before it is disposed", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).replaceTextActions(), fixture);
  await expect(page.getByRole("button", {name:"Action 49", exact:true})).toBeVisible();
  await expect.poll(async () => {
    await page.requestGC();
    return page.evaluate(async path => (await import(path)).retainedTextAction(), fixture);
  }).toBe(false);
  await page.evaluate(async path => (await import(path)).closeText(), fixture);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("delayed header and validation replies preserve newer typing and explicit reselection", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).delayedTextStatus(), fixture);
  const field = page.getByRole("textbox");
  await field.pressSequentially("a");
  await expect.poll(() => page.evaluate(async path => (await import(path)).delayedTextState(), fixture)).toMatchObject({held:true, value:"a"});
  await field.pressSequentially("b");
  await expect.poll(() => page.evaluate(async path => (await import(path)).delayedTextState(), fixture)).toMatchObject({held:true, value:"ab"});
  await field.evaluate(element => (element as HTMLInputElement).setSelectionRange(1, 1));
  await page.evaluate(async path => (await import(path)).deliverDelayedTextStatus(), fixture);
  await expect(page.getByRole("dialog")).toContainText("Validation for a");
  await expect(page.getByRole("status")).toHaveText("Checking a");
  await expect(field).toHaveValue("ab");
  const range = () => field.evaluate(element => [(element as HTMLInputElement).selectionStart, (element as HTMLInputElement).selectionEnd]);
  expect(await range()).toEqual([1, 1]);
  await page.evaluate(async path => (await import(path)).reselectText(), fixture);
  await expect.poll(range).toEqual([0, 0]);
});

test("cancelled inputs abandoned without dispose do not retain their API or actions", async ({ page }) => {
  await page.evaluate(async path => (await import(path)).abandonHiddenText(), fixture);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(async () => {
    await page.requestGC();
    return page.evaluate(async path => (await import(path)).retainedAbandonedText(), fixture);
  }).toEqual({input:false, action:false});
});
