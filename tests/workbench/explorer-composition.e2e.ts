import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

const evidence = process.env.HARNESS_UX_EVIDENCE;

test("Explorer does not start renaming during IME composition", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("composition-explorer");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "original.txt"), "original");
  await page.goto("/tests/explorer-expanded-refresh.fixture.html");
  await page.evaluate(async (root) =>
    (await import("/tests/explorer-expanded-refresh.fixture.ts")).mountExplorer(root), root);
  const tree = page.getByRole("tree", { name: "Explorer", exact: true });
  await tree.getByRole("treeitem", { name: "original.txt", exact: true }).click();
  for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
    await tree.dispatchEvent("keydown", { key: "F2", bubbles: true, ...composition });
    if (evidence) await page.screenshot({ path: `${evidence}/explorer-composition.png` });
    await expect(tree.getByRole("textbox", { name: "Rename to", exact: true }), JSON.stringify(composition)).toHaveCount(0);
  }
  await tree.press("F2");
  await expect(tree.getByRole("textbox", { name: "Rename to", exact: true })).toBeFocused();
});
