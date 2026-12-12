import { expect, test } from "./fixtures.ts";
import { copy, evidence, mount, transcriptNextOptions } from "./chat-transcript-next.helpers.ts";

test.use(transcriptNextOptions);

test("rich table selections preserve inline cell text when pasted", async ({ page }) => {
  await mount(page, "markdown", "| Description |\n| --- |\n| before $x^2$ and `a  b` after |");
  await expect(page.locator(".katex")).toBeVisible();
  const copied = await copy(page, ".markdown");
  await evidence(page, "table-inline-copy", copied);
  expect(copied).toContain("before $x^2$ and a  b after");
});

test("nested list selections retain their hierarchy in plain text", async ({ page }) => {
  await mount(page, "markdown", "1. Parent\n   1. Nested first\n   2. Nested second\n2. Next parent");
  const copied = await copy(page, ".markdown");
  await evidence(page, "nested-list-copy", copied);
  expect(copied).toContain("  1. Nested first");
  expect(copied).toContain("  2. Nested second");
});

test("copying a word inside a list does not invent a list marker", async ({ page }) => {
  await mount(page, "markdown", "- **First bold** and second\n- Third");
  const copied = await copy(page, ".markdown strong", true);
  await evidence(page, "partial-word-copy", copied);
  expect(copied).toBe("bold");
});

test("native copy across response blocks excludes code header controls", async ({ page }) => {
  await mount(page, "response", "```typescript\nconst ready = true;\n```");
  const copied = await copy(page, ".a-msg");
  await evidence(page, "response-block-copy", copied);
  expect(copied).toContain("First paragraph.");
  expect(copied).toContain("const ready = true;");
  expect(copied).not.toContain("typescript");
});
