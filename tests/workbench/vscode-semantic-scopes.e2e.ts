import { expect, test } from "./component-fixtures.ts";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readExtensionContributions } from "../../packages/vscode-ext-host/src/contributions.ts";
import { readExtensionManifest } from "../../packages/vscode-ext-host/src/manifest.ts";

test("semantic token scopes color real JS and TS provider tokens by model language", async ({ page }) => {
  const builtins = process.env.HARNESS_VSCODE_EXTENSIONS_DIR ??
    "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions";
  test.skip(!existsSync(join(builtins, "typescript-basics/package.json")), "Requires VS Code builtins");
  const manifests = await Promise.all(["javascript", "typescript-basics"].map(
    (directory) => readExtensionManifest(join(builtins, directory)),
  ));
  const snapshots = await readExtensionContributions(manifests.filter((manifest) => manifest !== null));
  const contributions = snapshots.flatMap((snapshot) => snapshot.contributes.semanticTokenScopes as {
    language: string; scopes: Record<string, string[]>;
  }[]);
  const scopes = [...new Set(contributions.flatMap((contribution) => Object.values(contribution.scopes).flat()))];
  const scopeColors = Object.fromEntries(scopes.map((scope, index) => [
    scope, `#${(0x214163 + index * 0x050403).toString(16)}`,
  ]));
  snapshots.push({
    id: "fixture.semantic-theme",
    contributes: { themes: [{ id: "scope-fixture", label: "Scope Fixture", path: "theme.json", uiTheme: "vs-dark" }] },
    resources: {
      "theme.json": {
        encoding: "utf8",
        mimeType: "application/json",
        contents: JSON.stringify({
          colors: { "editor.foreground": "#dddddd", "editor.background": "#111111" },
          tokenColors: Object.entries(scopeColors).map(([scope, foreground]) => ({ scope, settings: { foreground } })),
        }),
      },
    },
    errors: [],
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/vscode-semantic-scopes.fixture.html");
  await page.waitForFunction(() => (window as any).semanticScopesReady);
  const report = await page.evaluate((snapshots) => (window as any).semanticScopesFixture.renderSemanticScopes(snapshots), snapshots);
  mkdirSync("temp/artifacts", { recursive: true });
  writeFileSync("temp/artifacts/semantic-scopes-result.json", JSON.stringify({ ...report, errors }, null, 2));
  expect(report.issues).toEqual([]);
  expect(errors).toEqual([]);
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).join(", ")})`;
  const selectors = ["property", "property.readonly", "variable", "variable.readonly", "function", "namespace", "variable.defaultLibrary", "function.defaultLibrary"];
  for (const contribution of contributions) {
    const language = contribution.language;
    const colors = selectors.map((selector) => rgb(scopeColors[contribution.scopes[selector]![0]!]!));
    const result = report.results.find((item: any) => item.language === language);
    expect.soft(report.calls).toContain(language);
    expect.soft(result.colors, language).toEqual(colors);
    expect.soft(result.deltaColors, `${language} modifier-only delta`).toEqual([colors[1], colors[0], ...colors.slice(2)]);
    expect.soft(report.deltaCalls.some((call: any) => call.language === language && call.previousResultId)).toBe(true);
    if (language === "typescript") expect(report.rangeColors).toEqual(colors);
  }
  const plaintext = report.results.find((item: any) => item.language === "plaintext");
  expect(plaintext.colors).toEqual(Array(8).fill("rgb(221, 221, 221)"));
  expect(plaintext.deltaColors).toEqual(plaintext.colors);
  expect(report.rangeCalls).toBeGreaterThan(0);
});

test("semantic scope colors stay correct when a theme removes the ordinary property rule", async ({ page }) => {
  const theme = (readonlyOnly: boolean) => JSON.stringify({
    colors: { "editor.foreground": "#dddddd", "editor.background": "#111111" },
    tokenColors: [
      ...(!readonlyOnly ? [{ scope: "variable.other.property.ts", settings: { foreground: "#ee4444" } }] : []),
      { scope: "variable.other.constant.property.ts", settings: { foreground: "#4488ee" } },
    ],
  });
  const snapshots = [{
    id: "fixture.semantic-theme-switch",
    contributes: {
      semanticTokenScopes: [{ language: "typescript", scopes: {
        property: ["variable.other.property.ts"],
        "property.readonly": ["variable.other.constant.property.ts"],
      } }],
      themes: ["a", "b"].map((name) => ({ id: `theme-${name}`, label: name, path: `${name}.json`, uiTheme: "vs-dark" })),
    },
    resources: Object.fromEntries(["a", "b"].map((name) => [`${name}.json`, {
      encoding: "utf8", mimeType: "application/json", contents: theme(name === "b"),
    }])),
    errors: [],
  }];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/tests/vscode-semantic-scopes.fixture.html");
  await page.waitForFunction(() => (window as any).semanticScopesReady);
  const report = await page.evaluate((snapshots) =>
    (window as any).semanticScopesFixture.observeSemanticThemeChanges(snapshots), snapshots);
  mkdirSync("temp/artifacts", { recursive: true });
  writeFileSync("temp/artifacts/semantic-theme-switch-result.json", JSON.stringify({ ...report, errors }, null, 2));
  expect(report.initial.colors).toEqual(["rgb(238, 68, 68)", "rgb(68, 136, 238)"]);
  expect(report.readonlyOnly.colors).toEqual(["rgb(221, 221, 221)", "rgb(68, 136, 238)"]);
  expect(report.restored.colors).toEqual(report.initial.colors);
  expect(report.readonlyOnly.modelId).toBe(report.initial.modelId);
  expect(report.restored.modelId).toBe(report.initial.modelId);
  expect(report.readonlyOnly.calls).toBeGreaterThan(report.initial.calls);
  expect(report.restored.calls).toBeGreaterThan(report.readonlyOnly.calls);
  expect(report.issues).toEqual([]);
  expect(errors).toEqual([]);
});
