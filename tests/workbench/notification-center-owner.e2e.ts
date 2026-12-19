import { expect, test } from "./fixtures.ts";

test("the notification center follows its current service and keeps dismissals with the visible toast", async ({
  page,
}) => {
  await page.goto("/tests/notification-center-owner.fixture.html");
  await page.evaluate(async () =>
    (await import("/tests/notification-center-owner.fixture.ts")).showOriginal(),
  );
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Original notification");

  expect(
    await page.evaluate(async () =>
      (await import("/tests/notification-center-owner.fixture.ts")).replaceAndClickPreviousDismissButton(),
    ),
  ).toEqual({ replaced: true, message: "Replacement notification" });
  if (process.env.NOTIFICATION_OWNER_SCREENSHOT) {
    await page.screenshot({ path: process.env.NOTIFICATION_OWNER_SCREENSHOT, animations: "disabled" });
  }
  await expect(toast).toContainText("Replacement notification");

  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(toast).toHaveCount(0);
  expect(
    await page.evaluate(async () =>
      (await import("/tests/notification-center-owner.fixture.ts")).currentMessage(),
    ),
  ).toBe("");
});

test("rich prompts follow the current notification service without retargeting stale modal actions", async ({
  page,
}) => {
  await page.goto("/tests/notification-center-owner.fixture.html");
  await page.evaluate(async () =>
    (await import("/tests/notification-center-owner.fixture.ts")).showOriginalPrompts(),
  );
  const previous = page.getByRole("alertdialog", { name: "Original dialog" });
  await expect(previous).toContainText("Original detail");
  await expect(previous.getByRole("button", { name: "Continue" })).toBeVisible();

  await page.evaluate(async () =>
    (await import("/tests/notification-center-owner.fixture.ts")).replacePromptsAndClickPreviousAction(),
  );
  const current = page.getByRole("alertdialog", { name: "Replacement dialog" });
  await expect(current).toContainText("Replacement detail");
  await expect(previous).toHaveCount(0);
  expect(
    await page.evaluate(async () => {
      const { promptResult } = await import("/tests/notification-center-owner.fixture.ts");
      return Promise.all([promptResult("Original toast"), promptResult("Original dialog")]);
    }),
  ).toEqual([undefined, undefined]);

  await page.keyboard.press("Escape");
  await expect(current).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Replacement toast" })).toBeVisible();
  await page.getByRole("button", { name: "Review" }).click();
  expect(
    await page.evaluate(async () => {
      const { promptResult } = await import("/tests/notification-center-owner.fixture.ts");
      return Promise.all([promptResult("Replacement toast"), promptResult("Replacement dialog")]);
    }),
  ).toEqual([1, 1]);
});


test("replacement notifications start with their own expansion and expiry state", async ({ page }) => {
  await page.clock.install();
  await page.goto("/tests/notification-center-owner.fixture.html");
  await page.evaluate(async () =>
    (await import("/tests/notification-center-owner.fixture.ts")).showExpandable(),
  );
  await page.getByRole("button", { name: "Expand notification", exact: true }).click();
  await expect(page.getByRole("button", { name: "Collapse notification", exact: true })).toBeVisible();

  await page.evaluate(async () =>
    (await import("/tests/notification-center-owner.fixture.ts")).replaceAndClickPreviousDismissButton(100),
  );
  const toast = page.getByRole("status");
  await expect(toast).toHaveText("Replacement notification");
  await expect(page.getByRole("button", { name: "Collapse notification", exact: true })).toHaveCount(0);
  await page.clock.runFor(200);
  await expect(toast).toHaveCount(0);
});
