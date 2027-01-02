import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vite-plus/test";
import { readExtensionManifest } from "../../packages/vscode-ext-host/src/manifest.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

const probeSource = String.raw`
const vscode = require("vscode");
exports.activate = ({ subscriptions }) => {
  subscriptions.push(
    vscode.commands.registerCommand("dynamic.isActive", (id) =>
      vscode.extensions.getExtension(id)?.isActive ?? false,
    ),
  );
};
`;

function writeExtension(
  dir: string,
  pkg: Record<string, unknown>,
  source: string,
): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  writeFileSync(join(dir, "extension.cjs"), source);
  return dir;
}

it("replays startup, language, and view activations on dynamic sync and reloads updated extensions", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "vscode-dynamic-sync-"));
  const extensionsRoot = join(root, "extensions");
  const probeDir = writeExtension(
    join(extensionsRoot, "probe"),
    {
      publisher: "fixture",
      name: "probe",
      version: "1.0.0",
      main: "./extension.cjs",
      activationEvents: ["onCommand:dynamic.isActive"],
    },
    probeSource,
  );

  const fixture = await createExtensionHostFixture();
  const host = fixture.service;
  const session = "dynamic-sync";
  const unsubscribe = host.onMainThreadCall(async (_id, _method, _args, requestId) => {
    if (requestId) host.resolveMainCall(requestId, undefined);
  });

  const isActive = (id: string) => host.executeCommand<boolean>(session, "dynamic.isActive", id);
  const expectActive = (id: string) =>
    vi.waitFor(async () => expect(await isActive(id)).toBe(true));

  try {
    const probeManifest = await readExtensionManifest(probeDir);
    expect(probeManifest).not.toBeNull();
    await host.registerExtension(probeManifest!);

    await host.startSession(session, [root], {
      storageRoot: join(root, "storage"),
      documents: [
        {
          uri: { scheme: "file", path: join(root, "index.ts") },
          text: "export const n = 1;\n",
          version: 1,
          languageId: "typescript",
          isDirty: false,
          eol: 1,
        },
      ],
    });
    await host.activateByEvent(session, "*");
    await host.activateByEvent(session, "onStartupFinished");
    await host.activateByEvent(session, "onView:fixture.sidebar");

    const starDir = writeExtension(
      join(extensionsRoot, "star"),
      {
        publisher: "fixture",
        name: "star",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["*"],
      },
      "exports.activate = () => {};",
    );
    const startupDir = writeExtension(
      join(extensionsRoot, "startup"),
      {
        publisher: "fixture",
        name: "startup",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["onStartupFinished"],
      },
      "exports.activate = () => {};",
    );
    const langDir = writeExtension(
      join(extensionsRoot, "lang"),
      {
        publisher: "fixture",
        name: "lang",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["onLanguage:typescript"],
      },
      "exports.activate = () => {};",
    );
    const viewDir = writeExtension(
      join(extensionsRoot, "view"),
      {
        publisher: "fixture",
        name: "view",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["onView:fixture.sidebar"],
      },
      "exports.activate = () => {};",
    );

    for (const dir of [starDir, startupDir, langDir, viewDir]) {
      const manifest = await readExtensionManifest(dir);
      expect(manifest).not.toBeNull();
      await host.registerExtension(manifest!);
    }

    await expectActive("fixture.star");
    await expectActive("fixture.startup");
    await expectActive("fixture.lang");
    await expectActive("fixture.view");

    // Register v1 of an updatable extension, then update version in-place and then to a new path.
    const v1Dir = writeExtension(
      join(extensionsRoot, "reloadable-v1"),
      {
        publisher: "fixture",
        name: "reloadable",
        version: "1.0.0",
        main: "./extension.cjs",
        activationEvents: ["onStartupFinished"],
      },
      String.raw`
        const fs = require("node:fs");
        const path = require("node:path");
        const vscode = require("vscode");
        exports.activate = (context) => {
          context.subscriptions.push(
            vscode.commands.registerCommand("fixture.reloadable.version", () => "1.0.0"),
          );
        };
        exports.deactivate = () => {
          fs.writeFileSync(path.join(__dirname, "deactivated-v1"), "yes");
        };
      `,
    );
    await host.registerExtension((await readExtensionManifest(v1Dir))!);
    await expectActive("fixture.reloadable");
    expect(await host.executeCommand(session, "fixture.reloadable.version")).toBe("1.0.0");

    // In-place version bump at the same extensionPath.
    writeExtension(
      v1Dir,
      {
        publisher: "fixture",
        name: "reloadable",
        version: "1.1.0",
        main: "./extension.cjs",
        activationEvents: ["onStartupFinished"],
      },
      String.raw`
        const fs = require("node:fs");
        const path = require("node:path");
        const vscode = require("vscode");
        exports.activate = (context) => {
          context.subscriptions.push(
            vscode.commands.registerCommand("fixture.reloadable.version", () => "1.1.0"),
          );
        };
        exports.deactivate = () => {
          fs.writeFileSync(path.join(__dirname, "deactivated-v1.1"), "yes");
        };
      `,
    );
    await host.registerExtension((await readExtensionManifest(v1Dir))!);
    expect(existsSync(join(v1Dir, "deactivated-v1"))).toBe(true);
    await vi.waitFor(async () =>
      expect(await host.executeCommand(session, "fixture.reloadable.version")).toBe("1.1.0"),
    );

    // Update to a new extensionPath (same version string).
    const v2Dir = writeExtension(
      join(extensionsRoot, "reloadable-v2"),
      {
        publisher: "fixture",
        name: "reloadable",
        version: "1.1.0",
        main: "./extension.cjs",
        activationEvents: ["onStartupFinished"],
      },
      String.raw`
        const vscode = require("vscode");
        exports.activate = (context) => {
          context.subscriptions.push(
            vscode.commands.registerCommand("fixture.reloadable.version", () => "v2-path"),
          );
        };
      `,
    );
    await host.registerExtension((await readExtensionManifest(v2Dir))!);
    expect(existsSync(join(v1Dir, "deactivated-v1.1"))).toBe(true);
    await vi.waitFor(async () =>
      expect(await host.executeCommand(session, "fixture.reloadable.version")).toBe("v2-path"),
    );
  } finally {
    unsubscribe();
    await fixture.dispose(session);
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
