import { expect, test } from "./component-fixtures.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("editor columns select exact file and virtual views and emit only column changes", async ({
  page,
}) => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-editor-columns-"));
  try {
    const workspace = join(root, "workspace");
    const file = join(workspace, "indent.ts");
    mkdirSync(workspace);
    writeFileSync(file, "first\nsecond\nthird\n");
    await page.goto("/tests/vscode-editor-columns.fixture.html");
    const execute = (id: string, ...args: unknown[]) => page.evaluate(async ({ id, args }) => {
      const fixture = await import("/tests/vscode-editor-columns.fixture.ts");
      return fixture[id](...args);
    }, { id, args });
    expect(await execute("open", file, 1, false, false)).toMatchObject({ index: 0, column: 1, active: 0 });
    expect(await execute("open", file, -2, false, false)).toMatchObject({ index: 1, column: 2, active: 1 });
    expect(await execute("open", file, 1, true, false)).toMatchObject({ index: 0, column: 1, active: 1 });
    expect(await execute("select", 0, 1)).toEqual([1, 0]);
    expect(await execute("open", file, 2, false, false)).toMatchObject({ index: 1, column: 2 });
    expect(await execute("open", file, 1, false, true)).toMatchObject({ index: 2, column: 1 });
    expect(await execute("open", file, 2, true, true)).toMatchObject({ index: 3, column: 2, active: 2 });
    expect(await execute("open", file, 1, false, true)).toMatchObject({ index: 2, column: 1 });
    expect(await execute("select", 2, 1)).toEqual([1, 0, 1, 0]);
    expect(await execute("state")).toMatchObject({ columns: [1, 2, 1, 2], events: [] });
    expect(await execute("open", file, -2, false, true)).toMatchObject({ index: 3, column: 2 });
    await execute("insert");
    await expect.poll(() => execute("state")).toMatchObject({ columns: [1, 3, 1, 3], events: [{ index: 1, column: 3 }, { index: 3, column: 3 }] });
    await execute("move", 1, 1);
    await expect.poll(() => execute("state")).toMatchObject({ columns: [1, 1, 1, 3], events: [{ index: 1, column: 3 }, { index: 3, column: 3 }, { index: 1, column: 1 }] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
