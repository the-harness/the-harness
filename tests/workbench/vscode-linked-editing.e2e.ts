import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.ts";

for (const extension of ["html", "hbs"]) {
  test(`linked editing follows editor configuration for official ${extension} tags`, async ({ page }) => {
    test.setTimeout(90_000);
    const builtins = process.env.HARNESS_VSCODE_BUILTINS_DIR ??
      process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
      "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
    test.skip(!existsSync(join(builtins, "html-language-features/package.json")), "Requires official HTML builtin");
    const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
    mkdirSync(artifacts, { recursive: true });
    const root = mkdtempSync(join(artifacts, `linked-editing-${extension}-`));
    const path = join(root, `tags.${extension}`);
    writeFileSync(path, "<section>hello</section>");
    await page.goto("/");
    await expect(page.getByText("Search commands", { exact: true })).toBeVisible();
    await page.evaluate(async ({ builtins, root, path }) => {
      const fixture = await import("/tests/vscode-linked-editing.fixture.ts");
      await fixture.prepareContributions(builtins, root);
      await fixture.openDocument(path);
      fixture.configureLinkedEditing(true);
      fixture.resetTags();
    }, { builtins, root, path });
    const state = () => page.evaluate(async () =>
      (await import("/tests/vscode-linked-editing.fixture.ts")).linkedEditingState());
    try {
      await expect.poll(async () => (await state()).enabled).toBe(true);
      await expect.poll(async () => (await state()).ranges.length, { timeout: 30_000 }).toBe(2);
      await page.keyboard.type("x");
      await expect.poll(async () => (await state()).text).toBe("<secxtion>hello</secxtion>");
      await page.evaluate(async () => {
        const fixture = await import("/tests/vscode-linked-editing.fixture.ts");
        fixture.configureLinkedEditing(false);
        fixture.resetTags();
      });
      await expect.poll(async () => (await state()).enabled).toBe(false);
      await expect.poll(async () => (await state()).ranges.length).toBe(0);
      await page.keyboard.type("x");
      await expect.poll(async () => (await state()).text).toBe("<secxtion>hello</section>");
    } finally {
      await page.evaluate(async () =>
        (await import("/tests/vscode-linked-editing.fixture.ts")).configureLinkedEditing());
          rmSync(root, { recursive: true, force: true });
}
  });
}
