import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { afterAll, describe, expect, it } from "vite-plus/test";
import * as presetMod from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import * as di from "../../packages/di/src/index.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as moduleLoaderMod from "../../packages/module-loader/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
const tempDirs: string[] = [];

afterAll(async () => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("ModuleLoaderService arbitrary-path TS compilation and loading", () => {
  it("compiles and loads a TS module from an arbitrary path with relative imports and decorators, and invalidates cache on edit", async () => {
    const presetDir = makeTempDir("harness-arbitrary-module-");
    const helperFile = join(presetDir, "helper.ts");
    const presetFile = join(presetDir, "custom.ts");

    writeFileSync(helperFile, `export const PRESET_LABEL = "Dynamic Reviewer v1";\n`, "utf8");
    writeFileSync(
      presetFile,
      `
import { AgentPreset, type AgentPresetIcon } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { variant } from "@harness/variants";
import { PRESET_LABEL } from "./helper.ts";

@variant("test:module-loader:custom-v1")
export class CustomDynamicPreset extends AgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("dynamic-custom");
  }
  override get name(): string {
    return PRESET_LABEL;
  }
  override get description(): string {
    return "Loaded from arbitrary path";
  }
  override get icon(): AgentPresetIcon {
    return { src: "" };
  }
  override setup(): void {}
}

export default CustomDynamicPreset;
`,
      "utf8",
    );

    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      identityMod.HarnessIdentityService,
      presetMod.AgentPresetRegistry,
      di.createDescriptor(moduleLoaderMod.ModuleLoaderService, { sourceRoot: process.cwd() }),
    ]);

    try {
      await root.ready();
      const harnessId = root.get(identityMod.HarnessIdentityService).id;
      const fsPath = fsMod.OsFsPath.create({ harnessId, path: presetFile });

      const child = root.createChild();
      child.setup(() => {
        presetSetups.useAgentPresetModule(fsPath);
      });
      await child.ready();
      const registry = root.get(presetMod.AgentPresetRegistry);
      const first = registry.presets.get(brand<AgentPresetId>("dynamic-custom"))!;
      expect(first).toBeInstanceOf(presetMod.AgentPreset);
      expect(first.name).toBe("Dynamic Reviewer v1");
      expect(first.modulePath).toEqual(fsPath);

      // Edit the helper only (keeping the same @variant name) and reload via ModuleLoaderService:
      // must replace the previous class version without throwing DuplicateVariantError.
      writeFileSync(helperFile, `export const PRESET_LABEL = "Dynamic Reviewer v2";\n`, "utf8");
      const second = await presetMod.loadAgentPresetModule(
        root.get(moduleLoaderMod.ModuleLoaderService),
        fsPath,
      );
      expect(second.name).toBe("Dynamic Reviewer v2");
      expect(second).toBeInstanceOf(presetMod.AgentPreset);
    } finally {
      root.dispose();
    }
  });

  it("still rejects duplicate @variant names within the same module or across different modules", async () => {
    const presetDir = makeTempDir("harness-dup-variant-");
    const sameFile = join(presetDir, "same-file-dup.ts");
    const firstFile = join(presetDir, "first.ts");
    const secondFile = join(presetDir, "second.ts");

    writeFileSync(
      sameFile,
      `
import { ExtensibleVariants, variant } from "@harness/variants";

@variant("test:module-loader:same-file-dup")
export class First extends ExtensibleVariants {}

@variant("test:module-loader:same-file-dup")
export class Second extends ExtensibleVariants {}
`,
      "utf8",
    );
    writeFileSync(
      firstFile,
      `
import { ExtensibleVariants, variant } from "@harness/variants";

@variant("test:module-loader:cross-file-dup")
export class First extends ExtensibleVariants {}
`,
      "utf8",
    );
    writeFileSync(
      secondFile,
      `
import { ExtensibleVariants, variant } from "@harness/variants";

@variant("test:module-loader:cross-file-dup")
export class Second extends ExtensibleVariants {}
`,
      "utf8",
    );

    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      identityMod.HarnessIdentityService,
      presetMod.AgentPresetRegistry,
      di.createDescriptor(moduleLoaderMod.ModuleLoaderService, { sourceRoot: process.cwd() }),
    ]);

    try {
      await root.ready();
      const loader = root.get(moduleLoaderMod.ModuleLoaderService);
      const harnessId = root.get(identityMod.HarnessIdentityService).id;

      await expect(
        loader.load(fsMod.OsFsPath.create({ harnessId, path: sameFile })),
      ).rejects.toThrow("Duplicate variant name");

      await loader.load(fsMod.OsFsPath.create({ harnessId, path: firstFile }));
      await expect(
        loader.load(fsMod.OsFsPath.create({ harnessId, path: secondFile })),
      ).rejects.toThrow("Duplicate variant name");
    } finally {
      root.dispose();
    }
  });

  it("reports immediate structured errors for missing, syntax-broken, and runtime-failing modules", async () => {
    const presetDir = makeTempDir("harness-invalid-module-");
    const root = di.Scope.createRoot();
    root.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      identityMod.HarnessIdentityService,
      presetMod.AgentPresetRegistry,
      di.createDescriptor(moduleLoaderMod.ModuleLoaderService, { sourceRoot: process.cwd() }),
    ]);

    try {
      await root.ready();
      const loader = root.get(moduleLoaderMod.ModuleLoaderService);
      const harnessId = root.get(identityMod.HarnessIdentityService).id;

      // 1. Missing file -> resolve error
      const missingPath = fsMod.OsFsPath.create({ harnessId, path: join(presetDir, "missing.ts") });
      await expect(loader.load(missingPath)).rejects.toThrow("Failed to resolve module");

      // 2. Syntax error -> compile error
      const syntaxFile = join(presetDir, "syntax-error.ts");
      writeFileSync(syntaxFile, `export default const broken = {{{;\n`, "utf8");
      await expect(
        loader.load(fsMod.OsFsPath.create({ harnessId, path: syntaxFile })),
      ).rejects.toThrow("Failed to compile module");

      // 3. Runtime throw -> load error
      const throwFile = join(presetDir, "runtime-throw.ts");
      writeFileSync(throwFile, `throw new Error("boom at top level");\n`, "utf8");
      await expect(
        loader.load(fsMod.OsFsPath.create({ harnessId, path: throwFile })),
      ).rejects.toThrow("Failed to load module");

      // 4. Invalid default export -> rejected by useAgentPresetModule
      const invalidExportFile = join(presetDir, "invalid-export.ts");
      writeFileSync(invalidExportFile, `export default { notAPreset: true };\n`, "utf8");
      const badScope = root.createChild();
      badScope.setup(() => {
        presetSetups.useAgentPresetModule(
          fsMod.OsFsPath.create({ harnessId, path: invalidExportFile }),
        );
      });
      await expect(badScope.ready()).rejects.toThrow("must default-export an AgentPreset subclass");
      badScope.dispose();
    } finally {
      root.dispose();
    }
  });
});
