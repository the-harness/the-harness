import { expect, test } from "./component-fixtures.ts";

const fixture = "/tests/file-editor-reload.fixture.ts";
const baseline = process.env.EDITOR_RELOAD_BASELINE === "1";

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/file-editor-reload.fixture.html");
  await page.evaluate(async fixture => (await import(fixture)).open(), fixture);
  await expect(page.locator(".file-editor-monaco .view-lines")).toContainText("original");
});

test("an automatic reload keeps edits made while reading the file", async ({ page }) => {
  const afterWatch = await page.evaluate(async fixture => (await import(fixture)).editDuringAutomaticReload(), fixture);
  expect(afterWatch).toEqual(baseline ? {
    content: "disk content", savedContent: "disk content", mtimeMs: 2, loading: false, externalChanged: false,
  } : {
    content: "local draft", savedContent: "original", mtimeMs: 1, loading: false, externalChanged: true,
  });
  const afterManual = await page.evaluate(async fixture => (await import(fixture)).manualReload(), fixture);
  expect(afterManual).toEqual({
    content: "disk content", savedContent: "disk content", mtimeMs: 2, loading: false, externalChanged: false,
  });
});

test("an older automatic reload cannot overwrite the latest disk contents", async ({ page }) => {
  const result = await page.evaluate(async fixture => (await import(fixture)).overlapAutomaticReloads(), fixture);
  expect(result).toEqual({
    content: baseline ? "older disk content" : "newer disk content",
    savedContent: baseline ? "older disk content" : "newer disk content",
    mtimeMs: baseline ? 2 : 3, loading: false, externalChanged: false, error: undefined,
  });
});

test("an older failed reload cannot hide the latest successful read", async ({ page }) => {
  const result = await page.evaluate(async fixture => (await import(fixture)).overlapAutomaticReloads(true), fixture);
  expect(result).toEqual({
    content: "newer disk content", savedContent: "newer disk content", mtimeMs: 3,
    loading: false, externalChanged: false, error: baseline ? "Stale read failure" : undefined,
  });
});

test("an atomic replacement refreshes a clean working copy from a watcher add", async ({ page }) => {
  const result = await page.evaluate(async fixture => (await import(fixture)).replaceOpenFile(), fixture);
  expect(result).toEqual({
    content: baseline ? "original" : "replacement",
    savedContent: baseline ? "original" : "replacement",
    mtimeMs: baseline ? 1 : 2,
    loading: false, externalChanged: false, externalDeleted: false,
  });
});

test("recreating a deleted file preserves its dirty draft and previous disk version", async ({ page }) => {
  const result = await page.evaluate(async fixture => (await import(fixture)).recreateDirtyFile(), fixture);
  expect(result).toEqual({
    afterUnchangedAdd: {
      content: "local draft", savedContent: "original", mtimeMs: 1, loading: false, externalChanged: false,
    },
    wasDeleted: true,
    afterRecreate: {
      content: "local draft", savedContent: "original", mtimeMs: 1, loading: false,
      externalChanged: !baseline, externalDeleted: baseline,
    },
  });
});

test("a replacement read cannot revive a file deleted before it returns", async ({ page }) => {
  const result = await page.evaluate(async fixture => (await import(fixture)).deleteWhileReadingReplacement(), fixture);
  expect(result).toEqual({
    content: "original", savedContent: "original", mtimeMs: 1, loading: false,
    externalChanged: false, externalDeleted: true, readStarted: !baseline,
  });
});

test("a replacement cannot swallow an explicit reload of a dirty working copy", async ({ page }) => {
  const result = await page.evaluate(async ({ fixture, baseline }) => (await import(fixture)).reloadDuringReplacement(!baseline), { fixture, baseline });
  expect(result.afterReload).toEqual({
    content: "original", savedContent: "original", mtimeMs: 1, externalChanged: false,
  });
  expect(result.after).toEqual({
    content: baseline ? "original" : "replacement",
    savedContent: baseline ? "original" : "replacement",
    mtimeMs: baseline ? 1 : 2, loading: false, externalChanged: false,
  });
});
