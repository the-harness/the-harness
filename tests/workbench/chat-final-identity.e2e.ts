import { expect, test } from "./fixtures.ts";

for (const grouped of [false, true]) {
  test(`streamed ${grouped ? "grouped activities" : "single thought"} keep DOM identity and expansion after the final message`, async ({ page }, testInfo) => {
    await page.route("**/chat-final-identity", (route) => route.fulfill({
      contentType: "text/html", body: '<!doctype html><div id="app"></div>',
    }));
    await page.goto("/chat-final-identity");
    await page.evaluate(async () =>
      (await import("/tests/chat-detail-polish.fixture.ts")).mountChat(),
    );
    await expect(page.getByRole("textbox", { name: "Message Harness" })).toBeVisible();
    await page.evaluate(async () =>
      (await import("/tests/chat-detail-polish.fixture.ts")).populateChat(true),
    );
    const thought = page.locator(".think-head").first();
    await thought.click();
    if (grouped) {
      await page.evaluate(async () =>
        (await import("/tests/chat-detail-polish.fixture.ts")).appendToolAndThought(),
      );
      // Expansion is reader-driven now; the group has no run to auto-open it.
      await page.locator(".ar-head").click();
    }
    await expect(thought).toHaveAttribute("aria-expanded", "true");
    const heading = await thought.elementHandle();
    await page.evaluate(async () =>
      (await import("/tests/chat-detail-polish.fixture.ts")).finishChatActivity(),
    );
    if (grouped) await expect(page.locator(".ar-sum")).toContainText("in 3s");
    else await expect(page.locator(".think-title")).toHaveText("Thought for 3s");
    await page.screenshot({ path: testInfo.outputPath("final-message.png"), animations: "disabled" });
    await expect.poll(() => heading!.evaluate((el) => el.isConnected)).toBe(true);
    await expect(thought).toHaveAttribute("aria-expanded", "true");
    if (grouped) {
      await expect(page.locator(".ar-head")).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator(".think-head").last()).toHaveAttribute("aria-expanded", "false");
    }
    await page.evaluate(async () =>
      (await import("/tests/chat-detail-polish.fixture.ts")).startNextChatTurn(),
    );
    await expect(page.locator(".think-head")).toHaveCount(grouped ? 3 : 2);
    await expect(thought).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".think-head").last()).toHaveAttribute("aria-expanded", "false");
  });
}
