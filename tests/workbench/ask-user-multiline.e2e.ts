import { expect, test } from "./fixtures.ts";
import { capture, mount } from "./notification-next.fixture.ts";

test.use({ webServerFromWorkspaceRoot: true });

test("Ask User preserves pasted multiline answers", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 430 });
  await mount(page);
  await page.evaluate(async () => (await import("/tests/notification-next.fixture.ts")).ask([
    { id: "notes", question: "Paste the two-line deployment notes" },
  ]));
  const text = "Download complete\nVerification failed";
  await page.getByRole("textbox").fill(text);
  await capture(page, "answer-lines");
  await page.getByRole("button", { name: "Submit answer", exact: true }).click();
  await expect.poll(() => page.evaluate(async () => (await import("/tests/notification-next.fixture.ts")).answer())).toEqual({
    status: "resolved", data: { answers: [{ id: "notes", selected: [], custom: text }] },
  });
});
