import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const artifactsDir = join(import.meta.dirname, "../../temp/artifacts");

test("renders low-key compaction disclosure in UI history, keeps preceding assistant actions visible, and lazily mounts summary", async ({
  page,
}) => {
  await page.goto("/tests/chat-compaction-notice.fixture.html");

  await page.evaluate(async () => {
    const mod = await import("/tests/chat-compaction-notice.fixture.ts");
    await mod.mountCompactionFixture();
  });

  const liveRow = page.locator(".compaction-live-row .tool-line");
  await expect(liveRow).toBeVisible();
  await expect(liveRow.locator(".tl-name")).toHaveText("Compacting context…");
  await expect(liveRow.locator(".tl-dot.running")).toBeVisible();

  await page.evaluate(async () => {
    const mod = await import("/tests/chat-compaction-notice.fixture.ts");
    mod.finishCompaction("manual");
  });

  await expect(page.locator(".compaction-live-row")).toHaveCount(0);
  const committedRow = page.locator("article.chat-row.custom .tool-line");
  await expect(committedRow).toBeVisible();
  await expect(committedRow.locator(".tl-name")).toHaveText("Compacted context");
  await expect(committedRow.locator(".tl-dim").first()).toHaveText("148k → 14.3k tokens in 3s");
  await expect(committedRow.locator(".tl-chip")).toHaveCount(0);

  const assistantFooter = page.locator("article.chat-row.assistant .a-msg-ft");
  await expect(assistantFooter).toBeVisible();
  await expect(
    assistantFooter.getByRole("button", { name: "Copy response", exact: true }),
  ).toBeVisible();

  // Summary Markdown panel is not mounted while collapsed.
  await expect(committedRow.locator(".compaction-summary-panel")).toHaveCount(0);

  mkdirSync(artifactsDir, { recursive: true });
  await page.screenshot({
    path: join(artifactsDir, "chat-compaction-notice-collapsed.png"),
  });

  await committedRow.locator(".tl-head").click();
  await expect(committedRow.locator(".compaction-summary-panel")).toBeVisible();
  await expect(committedRow.locator(".compaction-summary-markdown")).toContainText(
    "Verified low-key disclosure row",
  );
  await expect
    .poll(async () => (await committedRow.locator(".tl-body").boundingBox())?.height ?? 0)
    .toBeGreaterThan(80);

  await page.screenshot({
    path: join(artifactsDir, "chat-compaction-notice-expanded.png"),
  });

  await page.evaluate(async () => {
    const mod = await import("/tests/chat-compaction-notice.fixture.ts");
    mod.failCompaction("Upstream rate limit exceeded");
  });
  const errorRow = page.locator(".compaction-live-row .tool-line.err");
  await expect(errorRow).toBeVisible();
  await expect(errorRow.locator(".tl-name")).toHaveText("Auto-compaction failed");
  await expect(errorRow).toContainText("Upstream rate limit exceeded");
});
