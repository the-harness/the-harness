import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("opening a file uses the longest matching language filename pattern", async ({ page }) => {
  const artifacts = join(process.cwd(), "temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "language-pattern-priority-"));
  try {
    const extensions = join(root, "extensions");
    const extension = join(extensions, "patterns");
    await mkdir(extension, { recursive: true });
    await writeFile(
      join(extension, "package.json"),
      JSON.stringify({
        publisher: "fixture",
        name: "patterns",
        version: "1.0.0",
        contributes: {
          languages: [
            { id: "jsonc", filenames: ["tsconfig.json"], filenamePatterns: ["tsconfig.*.json"] },
            {
              id: "snippets",
              filenamePatterns: ["**/User/snippets/*.json", "**/User/profiles/*/snippets/*.json"],
            },
          ],
        },
      }),
    );
    const cases = [
      ["User/snippets/tsconfig.project.json", "snippets"],
      ["User/profiles/work/snippets/tsconfig.project.json", "snippets"],
      ["tsconfig.project.json", "jsonc"],
      ["User/snippets/tsconfig.json", "jsonc"],
    ] as const;
    for (const [name] of cases) {
      const path = join(root, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '{"sample":true}\n');
    }
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Open command palette" })).toBeVisible();
    await page.evaluate(
      async ({ extensions, root }) =>
        (await import("/tests/vscode-content-configuration-app.fixture.ts")).load(extensions, root),
      { extensions, root },
    );
    for (const [name, language] of cases) {
      const path = join(root, name);
      await page.evaluate(
        async (path) =>
          (await import("/tests/vscode-content-configuration-app.fixture.ts")).open(path),
        path,
      );
      await expect
        .poll(() =>
          page.evaluate(
            async (path) =>
              (await import("/tests/vscode-content-configuration-app.fixture.ts")).snapshot(path),
            path,
          ),
        )
        .toMatchObject({ language, text: '{"sample":true}\n' });
      await expect(
        page.getByRole("tabpanel", { name: name.split("/").at(-1), exact: true }),
      ).toBeVisible();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
