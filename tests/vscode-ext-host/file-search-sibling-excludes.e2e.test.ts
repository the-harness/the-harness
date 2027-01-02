import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

it("honors sibling clauses in extension file searches", async () => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, "vscode-sibling-excludes-"));
  const workspace = join(root, "workspace");
  const extensions = join(root, "extensions");
  const extension = join(extensions, "search");
  await mkdir(extension, { recursive: true });
  await writeFile(
    join(extension, "package.json"),
    JSON.stringify({
      publisher: "audit",
      name: "sibling-excludes",
      version: "1.0.0",
      main: "extension.cjs",
      activationEvents: ["onStartupFinished"],
    }),
  );
  await writeFile(join(extension, "extension.cjs"), `
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(vscode.commands.registerCommand("audit.search", async () => {
    const { findFiles, findFiles2, asRelativePath } = vscode.workspace;
    const { FilesExclude, None } = vscode.ExcludeSettingOptions;
    const glob = "**/*.{js,css}";
    const names = files => files.map(uri => asRelativePath(uri, false)).sort();
    return {
      legacy: names(await findFiles(glob)),
      default: names(await findFiles2([glob])),
      fileSettingsOnly: names(await findFiles2([glob], { useExcludeSettings: FilesExclude })),
      disabled: names(await findFiles2([glob], { useExcludeSettings: None })),
      literal: names(await findFiles2(["src/paired.js"])),
      limited: names(await findFiles2(["src/pair*.js", "src/lone.js"], { maxResults: 1 })),
    };
  }));
};
`);
  for (const name of [
    "src/paired.js",
    "src/paired.ts",
    "src/lone.js",
    "other/lone.ts",
    "src/ignored.js",
    "src/ignored.ts",
    "src/excluded-source.js",
    "src/excluded-source.ts",
    "src/site.css",
    "src/site.less",
    "src/manifest.json",
    "src/cache/generated.js",
  ]) {
    const target = join(workspace, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, "");
  }
  await writeFile(join(workspace, ".gitignore"), "src/ignored.ts\n");

  const fixture = await createExtensionHostFixture();
  const { service: host } = fixture;
  const session = "file-search-sibling-excludes";
  const stop = host.onMainThreadCall((_session, _method, _args, id) => {
    host.resolveMainCall(id, undefined);
  });
  const sortedPaths = (...names: string[]) => names.sort();
  try {
    await host.scanExtensions(extensions);
    await host.startSession(session, [workspace], {
      storageRoot: join(root, "storage"),
      configuration: {
        defaults: {},
        user: {},
        workspace: {
          "files.exclude": {
            "**/*.js": { when: "$(basename).ts" },
            "src/cache": { when: "manifest.json" },
            "src/excluded-source.ts": true,
          },
          "search.exclude": {
            "**/*.css": { when: "$(basename).less" },
          },
        },
      },
    });
    await host.activateByEvent(session, "onStartupFinished");
    expect(await host.executeCommand(session, "audit.search")).toEqual({
      legacy: sortedPaths("src/excluded-source.js", "src/lone.js", "src/site.css"),
      default: sortedPaths("src/excluded-source.js", "src/ignored.js", "src/lone.js"),
      fileSettingsOnly: sortedPaths(
        "src/excluded-source.js",
        "src/ignored.js",
        "src/lone.js",
        "src/site.css",
      ),
      disabled: sortedPaths(
        "src/cache/generated.js",
        "src/excluded-source.js",
        "src/ignored.js",
        "src/lone.js",
        "src/paired.js",
        "src/site.css",
      ),
      literal: sortedPaths("src/paired.js"),
      limited: sortedPaths("src/lone.js"),
    });
  } finally {
    stop();
    await fixture.dispose(session);
    await rm(root, { recursive: true, force: true });
  }
});
