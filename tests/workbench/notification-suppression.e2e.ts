import { expect, test, type Page } from "./fixtures.ts";

test.use({ webServerFromWorkspaceRoot: true });

async function mount(page: Page) {
  await page.route("**/notification-suppression", (route) =>
    route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="app"></div>' }),
  );
  await page.goto("/notification-suppression");
  await page.evaluate(() => import("/tests/notification-suppression.fixture.ts"));
}

test("Don't Show Again suppresses notificationId across deduplication and reloads", async ({ page }) => {
  await mount(page);

  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-suppression.fixture.ts");
    void fixture.show({
      message: 'The "harness" repository has 12 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
      durationMs: 0,
    });
    void fixture.show({
      message: 'The "harness" repository has 13 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
      durationMs: 0,
    });
  });

  const toasts = page.locator(".ui-notification-toast");
  await expect(toasts).toHaveCount(1);
  await expect(toasts.first()).toContainText("13 submodules");

  await toasts.first().getByRole("button", { name: "Don't Show Again" }).click();
  await expect(toasts).toHaveCount(0);

  await page.reload();
  await page.evaluate(() => import("/tests/notification-suppression.fixture.ts"));

  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-suppression.fixture.ts");
    await fixture.show({
      message: 'The "harness" repository has 13 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
      durationMs: 0,
    });
  });
  await expect(toasts).toHaveCount(0);

  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-suppression.fixture.ts");
    void fixture.show({
      message: "Another extension warning",
      severity: "warning",
      actions: [],
      notificationId: "other.warning",
      durationMs: 0,
    });
  });
  await expect(toasts).toHaveCount(1);
  await expect(toasts.first()).toContainText("Another extension warning");

  await toasts.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Don't Show Again" }).click();
  await expect(toasts).toHaveCount(0);

  await page.evaluate(async () => {
    const fixture = await import("/tests/notification-suppression.fixture.ts");
    await fixture.show({
      message: "Another extension warning",
      severity: "warning",
      actions: [],
      notificationId: "other.warning",
      durationMs: 0,
    });
  });
  await expect(toasts).toHaveCount(0);
});
