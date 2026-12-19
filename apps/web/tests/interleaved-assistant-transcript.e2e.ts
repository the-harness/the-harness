import { expect, test } from "../../../tests/workbench/fixtures.ts";

test("renders interleaved assistant steps as committed messages", async ({ page }) => {
  await page.route("**/interleaved-assistant-transcript-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div>',
    }),
  );
  await page.goto("/interleaved-assistant-transcript-fixture");
  await page.evaluate(async () => {
    const mod = await import("/tests/interleaved-assistant-transcript.fixture.ts");
    await mod.mountInterleavedTranscriptFixture();
  });

  // Stage 1: the committed thinking block renders; there is no run-level placeholder.
  const firstAssistant = page.locator(".chat-row.assistant").first();
  await expect(firstAssistant.locator(".think-title")).toHaveText("Thought");
  await expect(page.getByRole("status").filter({ hasText: "Thinking…" })).toHaveCount(0);

  // Stage 2: STEP_1_TEXT + active tool call auto-opens with Calling 1 tool… and live output
  await page.evaluate(() => window.__interleavedFixture?.advance("step1-tool"));
  await expect(firstAssistant.locator(".a-prose")).toContainText("STEP_1_TEXT inspecting fileA.");
  const runningActivity = firstAssistant.locator(".activity-run.open.running");
  await expect(runningActivity).toBeVisible();
  await expect(runningActivity.locator(".ar-sum")).toHaveText("Calling 1 tool…");
  await expect(runningActivity.locator(".tool-line")).toContainText("LIVE_OUTPUT_A");

  // Stage 3: complete step 1, step 2, and final summary
  await page.evaluate(() => window.__interleavedFixture?.advance("step2-and-final"));
  const assistantRows = page.locator(".chat-row.assistant");
  await expect(assistantRows).toHaveCount(3);
  await expect(assistantRows.nth(0).locator(".a-prose")).toContainText("STEP_1_TEXT inspecting fileA.");
  await expect(assistantRows.nth(1).locator(".a-prose")).toContainText("STEP_2_TEXT found ALPHA_111");
  await expect(assistantRows.nth(2).locator(".a-prose")).toContainText("FINAL_SUMMARY ALPHA_111 and BETA_222.");

  // Every committed assistant row owns a footer; only the last one is exposed.
  await expect(page.locator(".chat-row.assistant .a-msg-ft")).toHaveCount(3);
  await expect(assistantRows.nth(0).locator(".a-msg-ft")).toBeHidden();
  await expect(assistantRows.nth(1).locator(".a-msg-ft")).toBeHidden();
  await expect(assistantRows.nth(2).locator(".a-msg-ft")).toBeVisible();
});
