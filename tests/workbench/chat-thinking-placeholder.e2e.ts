import { expect, test } from "./fixtures.ts";

test.beforeEach(async ({ page }) => {
  await page.route("**/chat-thinking-fixture", (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><div id="app"></div>',
  }));
  await page.goto("/chat-thinking-fixture");
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).mountChat(),
  );
  await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).waitForAssistant(),
  );
});

test("shows Thinking before the first chunk without an empty disclosure", async ({ page }) => {
  const status = page.getByRole("status").filter({ hasText: "Thinking…" });
  await expect(status).toBeVisible();
  await expect(page.getByRole("button", { name: /Thinking/ })).toHaveCount(0);
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).setThoughtText(""),
  );
  await expect(status).toBeVisible();
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).growActivity(),
  );
  await expect(status).toHaveCount(0);
  await expect(page.locator(".think-title")).toHaveText("Thinking…");
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).appendToolAndThought(),
  );
  await expect(page.locator(".ar-head")).toContainText("Calling 1 tool…");
  await expect(status).toHaveCount(0);
});

test("removes the thinking placeholder as soon as answer text arrives", async ({ page }) => {
  const status = page.getByRole("status").filter({ hasText: "Thinking…" });
  await expect(status).toBeVisible();
  await page.evaluate(async () =>
    (await import("/tests/chat-detail-polish.fixture.ts")).appendAssistantText(),
  );
  await expect(page.locator(".a-prose")).toContainText("More response text.");
  await expect(status).toHaveCount(0);
  await expect(page.locator(".activity-run")).toHaveCount(0);
});

for (const ending of ["complete", "stop", "error"] as const) {
  test(`clears empty thinking when the run ends with ${ending}`, async ({ page }) => {
    const status = page.getByRole("status").filter({ hasText: "Thinking…" });
    await expect(status).toBeVisible();
    if (ending === "stop") {
      await page.getByRole("button", { name: "Stop response", exact: true }).click();
    } else {
      await page.evaluate(async (ending) => {
        const fixture = await import("/tests/chat-detail-polish.fixture.ts");
        if (ending === "complete") fixture.finishChatActivity();
        else fixture.stopChatRun("Request failed: fixture failure");
      }, ending);
    }
    await expect(status).toHaveCount(0);
    await expect(page.locator(".activity-run")).toHaveCount(0);
    if (ending === "error") {
      const transcript = page.getByRole("region", { name: "Messages", exact: true });
      const error = transcript.getByRole("alert");
      await expect(error).toHaveText("Request failed: fixture failure");
      await expect(error).toBeVisible();
      await expect(page.locator(".composer-area").getByRole("alert")).toHaveCount(0);
      await expect(error.getByRole("button")).toHaveCount(0);
      await page.evaluate(async () =>
        (await import("/tests/chat-detail-polish.fixture.ts")).waitForAssistant(),
      );
      await expect(error).toHaveCount(0);
      await expect(status).toBeVisible();
    }
  });
}
