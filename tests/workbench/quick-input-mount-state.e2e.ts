import { expect, test, type Page } from "./fixtures.ts";

function showInput(page: Page, title: string, value: string, holdValidation = false) {
  return page.evaluate(
    async ({ title, value, holdValidation }) =>
      (await import("/tests/quick-input-mount-state.fixture.ts")).showInput(title, value, holdValidation),
    { title, value, holdValidation },
  );
}

function inputResult(page: Page, title: string) {
  return page.evaluate(
    async (title) => (await import("/tests/quick-input-mount-state.fixture.ts")).inputResult(title),
    title,
  );
}

test.beforeEach(async ({ page }) => {
  await page.route("**/quick-input-mount-state-fixture", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/quick-input-mount-state-fixture");
});

function mount(page: Page) {
  return page.evaluate(async () =>
    (await import("/tests/quick-input-mount-state.fixture.ts")).mountModal(),
  );
}

function unmount(page: Page) {
  return page.evaluate(async () =>
    (await import("/tests/quick-input-mount-state.fixture.ts")).unmountModal(),
  );
}

test("QuickInput reflects requests already active when its host mounts", async ({ page }) => {
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");

  await showInput(page, "Queued input", "existing value");
  await mount(page);
  await expect(input).toHaveValue("existing value");
  await unmount(page);
  await expect(dialog).toHaveCount(0);
  await mount(page);
  await expect(input).toHaveValue("existing value");
  await input.press("Enter");
  expect(await inputResult(page, "Queued input")).toBe("existing value");

  await showInput(page, "First live input", "first value");
  await expect(input).toHaveValue("first value");
  await showInput(page, "Replacement input", "replacement value");
  await expect(input).toHaveValue("replacement value");
  expect(await inputResult(page, "First live input")).toBeUndefined();
  await input.press("Enter");
  expect(await inputResult(page, "Replacement input")).toBe("replacement value");
  await expect(dialog).toHaveCount(0);
});

test("an unmounted QuickInput host cannot submit its draft after validation", async ({ page }) => {
  const title = "Validated input";
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");

  await showInput(page, title, "previous draft", true);
  await mount(page);
  await input.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await import("/tests/quick-input-mount-state.fixture.ts")).validationPending(),
      ),
    )
    .toBe(true);

  await unmount(page);
  await expect(dialog).toHaveCount(0);
  await mount(page);
  await input.fill("current draft");
  expect(
    await page.evaluate(async () =>
      (await import("/tests/quick-input-mount-state.fixture.ts")).releaseValidation(),
    ),
  ).toBe(true);
  await expect(input).toHaveValue("current draft");

  await input.press("Enter");
  expect(await inputResult(page, title)).toBe("current draft");
  await expect(dialog).toHaveCount(0);
});
