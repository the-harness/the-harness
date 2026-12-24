import { mkdirSync } from "node:fs";
import { expect, test } from "./fixtures.ts";

const artifacts = "temp/artifacts/transcript-embedded";
mkdirSync(artifacts, { recursive: true });

test.beforeEach(async ({ page }) => {
  await page.route("**/embedded-transcript", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
  }));
  await page.goto("/embedded-transcript");
});

for (const key of ["Shift+F10", "ContextMenu"]) {
  test(`a contributed result opens its own ${key} menu after tab navigation`, async ({ page }) => {
    await page.evaluate(async () =>
      (await import("/tests/chat-transcript-embedded.fixture.ts")).mountEmbedded("menu"),
    );
    await page.getByRole("region", { name: "Messages", exact: true }).focus();
    const button = page
      .locator('[data-message-id="review-prompt"]')
      .getByRole("button", { name: "Generated result", exact: true });
    // Tab until the contributed control is reached; the exact index depends on message actions.
    for (let index = 0; index < 12; index++) {
      if (await button.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(button).toBeFocused();
    await button.press(key);
    await expect(page.getByRole("menu")).toHaveCSS("opacity", "1");
    await page.screenshot({ path: `${artifacts}/result-${key === "ContextMenu" ? "key" : "shift"}-${process.env.UX_PHASE ?? "after"}.png` });
    const menu = page.getByRole("menu", { name: "Result actions", exact: true });
    await expect(menu).toBeVisible();
    await menu.getByRole("menuitem", { name: "Inspect generated result", exact: true }).click();
    await expect(
      page
        .locator('[data-message-id="review-prompt"]')
        .getByRole("status")
        .filter({ hasText: "Generated result inspected" }),
    ).toBeVisible();
    await expect(button).toBeFocused();
  });
}

test("history appears when the stream opens during an active loop", async ({ page }) => {
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).mountEmbedded("pending"),
  );
  await expect(page.getByRole("button", { name: "Stop response", exact: true })).toBeVisible();
  await page.screenshot({ path: `${artifacts}/pending-run-${process.env.UX_PHASE ?? "after"}.png` });
  // Nothing is committed yet, so the transcript renders no messages and no run placeholder.
  await expect(page.getByText("Review the generated result.", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Thinking…" })).toHaveCount(0);
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).finishHistory(),
  );
  await expect(page.getByText("Review the generated result.", { exact: true })).toBeVisible();
  await expect(page.getByText("Here is the generated result.", { exact: true })).toBeVisible();
});

test("ordinary message keyboard menus still open and return focus", async ({ page }) => {
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).mountEmbedded("menu"),
  );
  const row = page.locator(".chat-row").first();
  await row.focus();
  await row.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Message actions", exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copy Message", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
});

test("contributed result pointer menus still open", async ({ page }) => {
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).mountEmbedded("menu"),
  );
  await page
    .locator('[data-message-id="review-prompt"]')
    .getByRole("button", { name: "Generated result", exact: true })
    .click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Result actions", exact: true })).toBeVisible();
});

test("End resumes following after Home in a short conversation", async ({ page }) => {
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).mountEmbedded("short"),
  );
  const messages = page.getByRole("region", { name: "Messages", exact: true });
  await messages.focus();
  await messages.press("Home");
  await messages.press("End");
  await page.evaluate(async () =>
    (await import("/tests/chat-transcript-embedded.fixture.ts")).appendPrompts(),
  );
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ));
  await page.screenshot({ path: `${artifacts}/end-follow-${process.env.UX_PHASE ?? "after"}.png` });
  await expect.poll(() => messages.evaluate((element) =>
    element.scrollHeight - element.scrollTop - element.clientHeight,
  )).toBeLessThan(1);
});
