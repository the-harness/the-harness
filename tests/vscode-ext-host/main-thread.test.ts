import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { StorageLike } from "@vueuse/core";
import { createMainThreadAuthentication } from "../../packages/vscode-ext-host/src/main-thread/authentication.ts";
import { findWorkspaceFiles } from "../../packages/vscode-ext-host/src/node/file-search.ts";
import {
  findWorkspaceText,
  type TextSearchQuery,
  type TextSearchResult,
} from "../../packages/vscode-ext-host/src/node/text-search.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type FsSetupsModule = typeof import("../../packages/fs-node/src/setups.ts");
type MainThreadWorkspaceModule = typeof import("../../packages/vscode-ext-host/src/main-thread/workspace.ts");
type WorkspaceNodeModule = typeof import("../../packages/workspace-fs/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/storage.ts");
type ConfigModule = typeof import("../../packages/ui-config/src/index.ts");
type VscodeConfigModule = typeof import("../../packages/vscode-config/src/index.ts");
type ReactivityModule = typeof import("reactivity");

let harness: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let fsNode: FsNodeModule;
let fsSetups: FsSetupsModule;
let mainThreadWorkspace: MainThreadWorkspaceModule;
let workspaceNode: WorkspaceNodeModule;
let storageModule: StorageModule;
let configModule: ConfigModule;
let vscodeConfig: VscodeConfigModule;
let reactivity: ReactivityModule;
let tempDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    di,
    fsMod,
    fsNode,
    fsSetups,
    mainThreadWorkspace,
    workspaceNode,
    storageModule,
    configModule,
    vscodeConfig,
    reactivity,
  ] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    harness.load<FsSetupsModule>("/packages/fs-node/src/setups.ts"),
    harness.load<MainThreadWorkspaceModule>("/packages/vscode-ext-host/src/main-thread/workspace.ts"),
    harness.load<WorkspaceNodeModule>("/packages/workspace-fs/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/storage.ts"),
    harness.load<ConfigModule>("/packages/ui-config/src/index.ts"),
    harness.load<VscodeConfigModule>("/packages/vscode-config/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
  ]);
  tempDir = mkdtempSync(join(tmpdir(), "harness-main-thread-"));
});

afterAll(async () => {
  rmSync(tempDir, { recursive: true, force: true });
  await harness.close();
});

interface ScopeHandle {
  readonly root: string;
  readonly handler: (method: string, args: unknown[]) => Promise<unknown>;
  readonly scope: InstanceType<DiModule["Scope"]>;
  readonly config: InstanceType<VscodeConfigModule["VscodeConfigService"]>;
}

async function createWorkspaceHandler(options: { storage?: StorageLike } = {}): Promise<ScopeHandle> {
  const root = mkdtempSync(join(tempDir, "workspace-"));
  mkdirSync(join(root, "src"), { recursive: true });
  const harnessId = "h_main_thread" as never;
  const rootPath = fsMod.OsFsPath.create({ harnessId, path: root });
  const scope = di.Scope.createRoot();
  scope.setup(() => {
    di.useServices([
      options.storage
        ? di.createDescriptor(storageModule.UiStorageService, { localStorage: options.storage })
        : storageModule.UiStorageService,
      configModule.UiConfigService,
      vscodeConfig.VscodeConfigService,
      di.createDescriptor(fsNode.NodeFsService, { overrideId: "fsi_main_thread" }),
      fsMod.FsService,
      workspaceNode.WorkspaceBrowseService,
    ]);
    fsSetups.useLocalOsFsProvider({ harnessId });
  });
  await scope.ready();
  const fs = scope.get(fsMod.FsService);
  const browse = scope.get(workspaceNode.WorkspaceBrowseService);
  const config = scope.run(
    () => scope.get(vscodeConfig.VscodeConfigService),
  );
  const roots = [rootPath];
  const workspace = {
    activeRoots: reactivity.computed(() => roots),
    fs,
    defaultHarnessId: () => harnessId,
    getRoot: () => ({
      loadDir: async (relativePath = "") => {
        const dir = relativePath ? rootPath.join(relativePath) : rootPath;
        const result = await browse.readDir(rootPath.path, dir.path);
        return {
          truncated: result.truncated,
          entries: result.entries.map((entry) => ({
            ...entry,
            path: rootPath.join(entry.relativePath),
          })),
        };
      },
      refreshDir() {},
    }),
  };
  return {
    root,
    scope,
    config,
    handler: mainThreadWorkspace.createMainThreadWorkspace(workspace as never, config),
  };
}

describe("main thread workspace bridge", () => {
  it("reads, writes, lists, renames and deletes real workspace files", async () => {
    const opened = await createWorkspaceHandler();
    try {
      const { handler, root } = opened;
      await handler("workspace.writeFile", [join(root, "src/app.ts"), "export const value = 1;\n"]);
      expect(readFileSync(join(root, "src/app.ts"), "utf-8")).toBe("export const value = 1;\n");
      expect(await handler("workspace.readFile", [join(root, "src/app.ts")])).toBe(
        "export const value = 1;\n",
      );

      await handler("workspace.createDirectory", [join(root, "notes")]);
      expect(statSync(join(root, "notes")).isDirectory()).toBe(true);
      await handler("workspace.writeFile", [join(root, "notes/todo.md"), "# todo"]);
      const listing = (await handler("workspace.readDirectory", [root])) as Array<[string, number]>;
      expect(listing).toEqual(
        expect.arrayContaining([
          ["notes", 2],
          ["src", 2],
        ]),
      );
      expect(listing).not.toContainEqual(["todo.md", 1]);

      await handler("workspace.rename", [join(root, "notes/todo.md"), join(root, "notes/done.md")]);
      expect(readFileSync(join(root, "notes/done.md"), "utf-8")).toBe("# todo");
      expect(() => readFileSync(join(root, "notes/todo.md"))).toThrow();

      const document = await handler("workspace.openTextDocument", [join(root, "notes/done.md")]);
      expect(document).toMatchObject({
        uri: { scheme: "file", path: join(root, "notes/done.md") },
        text: "# todo",
        version: 1,
        languageId: "plaintext",
        isDirty: false,
      });

      await handler("workspace.delete", [join(root, "notes/done.md")]);
      expect(() => readFileSync(join(root, "notes/done.md"))).toThrow();
    } finally {
      opened.scope.dispose();
    }
  });

  it("rejects paths outside the active workspace roots without touching disk", async () => {
    const opened = await createWorkspaceHandler();
    try {
      const { handler, root } = opened;
      const sibling = `${root}-sibling`;
      writeFileSync(sibling, "outside");
      try {
        await expect(handler("workspace.writeFile", [sibling, "hacked"])).rejects.toThrow(
          "outside active workspace roots",
        );
        expect(readFileSync(sibling, "utf-8")).toBe("outside");
        await expect(handler("workspace.readFile", ["/etc/passwd"])).rejects.toThrow(
          "outside active workspace roots",
        );
        await expect(handler("workspace.readFile", [`${root}/../escape.txt`])).rejects.toThrow(
          /outside active workspace roots|Path escapes workspace root/,
        );
        await expect(handler("workspace.delete", [root])).rejects.toThrow(
          "Cannot delete workspace root",
        );
      } finally {
        rmSync(sibling, { force: true });
      }
    } finally {
      opened.scope.dispose();
    }
  });

  it("finds files by glob with a result limit and reads workspace configuration", async () => {
    const opened = await createWorkspaceHandler();
    try {
      const { handler, root } = opened;
      writeFileSync(join(root, "a.ts"), "alpha\n");
      writeFileSync(join(root, "b.ts"), "beta\n");
      writeFileSync(join(root, "c.md"), "# c\n");
      writeFileSync(join(root, "src/nested.ts"), "nested\n");

      const { config } = opened;
      const tsFiles = (await findWorkspaceFiles([root], ["*.ts"], {}, config)).map(
        (uri) => uri.fsPath,
      );
      expect(tsFiles).toEqual(expect.arrayContaining([join(root, "a.ts"), join(root, "b.ts")]));
      expect(tsFiles).not.toContain(join(root, "src/nested.ts"));

      const limited = await findWorkspaceFiles([root], ["*.ts"], { maxResults: 1 }, config);
      expect(limited).toHaveLength(1);

      expect(await handler("workspace.getConfig", ["demo.greeting", "fallback"])).toBe("fallback");
      await handler("workspace.updateConfig", ["demo.greeting", "workspace", "workspace"]);
      expect(await handler("workspace.getConfig", ["demo.greeting"])).toBe("workspace");
      await handler("workspace.updateConfig", ["demo.greeting", undefined, "workspace"]);
      expect(await handler("workspace.getConfig", ["demo.greeting", "fallback"])).toBe("fallback");
    } finally {
      opened.scope.dispose();
    }
  });

  it("searches file text case-insensitively and as a regular expression", async () => {
    const opened = await createWorkspaceHandler();
    try {
      const { root } = opened;
      writeFileSync(join(root, "one.txt"), "Alpha\nbeta\n");
      writeFileSync(join(root, "two.txt"), "alpha gamma\n");

      const search = async (query: TextSearchQuery) => {
        const config = opened.scope.get(configModule.UiConfigService);
        const hits: Extract<TextSearchResult, { ranges: unknown }>[] = [];
        await findWorkspaceText([root], query, {}, config, (result) => {
          if ("ranges" in result) hits.push(result);
        });
        return hits;
      };
      const insensitive = await search({ pattern: "alpha", isCaseSensitive: false });
      expect(insensitive.map((hit) => hit.preview.text).sort()).toEqual(["Alpha", "alpha gamma"]);

      const sensitive = await search({ pattern: "alpha", isCaseSensitive: true });
      expect(sensitive).toHaveLength(1);
      expect(sensitive[0]!.uri.fsPath).toBe(join(root, "two.txt"));
      expect(sensitive[0]!.ranges).toMatchObject({ start: { line: 0, character: 0 } });

      const regex = await search({ pattern: "a\\w+", isRegExp: true, isCaseSensitive: false });
      expect(regex.map((hit) => hit.preview.text).sort()).toEqual(["Alpha", "alpha gamma"]);
      expect(regex.find((hit) => hit.uri.fsPath === join(root, "two.txt"))?.ranges).toHaveLength(2);
    } finally {
      opened.scope.dispose();
    }
  });
});

interface QuickPickRequest {
  readonly items: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
  readonly options?: { readonly title?: string };
}

class DeferredQuickInput {
  readonly requests: QuickPickRequest[] = [];
  private resolve: ((value: unknown) => void) | null = null;

  showQuickPick(
    items: QuickPickRequest["items"],
    options?: QuickPickRequest["options"],
  ): Promise<unknown> {
    this.requests.push({ items, options });
    return new Promise((resolve) => {
      this.resolve = resolve;
    });
  }

  settle(value: unknown): void {
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(value);
  }
}

async function createSecretStorage(path: string) {
  const [sqlite, secretStorage] = await Promise.all([
    harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
      "/packages/sqlite/src/index.ts",
    ),
    harness.load<typeof import("../../packages/secret-storage/src/index.ts")>(
      "/packages/secret-storage/src/index.ts",
    ),
  ]);
  const scope = di.Scope.createRoot();
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path }),
    di.createDescriptor(secretStorage.SecretStorageService, {
      profileId: "fixture",
      key: new Uint8Array(32),
    }),
  ]);
  await scope.ready();
  return {
    service: scope.get(secretStorage.SecretStorageService),
    async dispose() {
      await scope.get(sqlite.SqliteService).close();
      scope.dispose();
    },
  };
}

describe("main thread authentication bridge", () => {
  it("rejects unknown authentication providers without inventing credentials", async () => {
    const quickInput = new DeferredQuickInput();
    const auth = createMainThreadAuthentication(quickInput as never);
    await expect(auth("auth.getSession", ["github", ["repo"]])).resolves.toBeUndefined();
    await expect(
      auth("auth.getSession", ["github", ["repo"], { silent: true }]),
    ).resolves.toBeUndefined();
    await expect(
      auth("auth.getSession", ["github", ["repo"], { createIfNone: true }]),
    ).rejects.toThrow("No authentication provider");
    expect(quickInput.requests).toHaveLength(0);
  });

  it("stores, reads and deletes secrets through the persisted storage", async () => {
    const path = join(tempDir, "secrets.db");
    const first = await createSecretStorage(path);
    const token = "secret-token";
    try {
      await first.service.store("audit.github", "token", token);
      expect(await first.service.get("audit.github", "token")).toBe(token);
    } finally {
      await first.dispose();
    }
    const second = await createSecretStorage(path);
    try {
      expect(await second.service.get("audit.github", "token")).toBe(token);
      await second.service.delete("audit.github", "token");
      expect(await second.service.get("audit.github", "token")).toBeUndefined();
      await second.service.delete("audit.github", "missing");
    } finally {
      await second.dispose();
    }
  });

  it("keeps authentication state isolated between storage instances", async () => {
    const first = await createSecretStorage(":memory:");
    const second = await createSecretStorage(":memory:");
    try {
      await first.service.store("audit.github", "token", "first");
      expect(await first.service.get("audit.github", "token")).toBe("first");
      expect(await second.service.get("audit.github", "token")).toBeUndefined();
      await second.service.store("audit.github", "token", "second");
      expect(await first.service.get("audit.github", "token")).toBe("first");
      expect(await second.service.get("audit.github", "token")).toBe("second");
    } finally {
      await Promise.all([first.dispose(), second.dispose()]);
    }
  });
});
