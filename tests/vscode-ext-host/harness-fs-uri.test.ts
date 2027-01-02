import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { Uri as VscodeUri } from "../../packages/vscode-types/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { FsExecutorId, FsProvider, OsFsPath } from "../../packages/fs/src/index.ts";
import type { ExtHostBridge } from "../../packages/vscode-ext-host/src/vscode/bridge.ts";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiMod = typeof import("../../packages/di/src/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type MainThreadWorkspaceMod = typeof import("../../packages/vscode-ext-host/src/main-thread/workspace.ts");
type MainThreadFileDecorationsMod = typeof import("../../packages/vscode-ext-host/src/main-thread/file-decorations.ts");
type ClientSessionMod = typeof import("../../packages/vscode-ext-host/src/client-session.ts");
type WorkbenchActionsMod = typeof import("../../packages/vscode-ext-host/src/workbench-actions.ts");
type WorkspaceUriMod = typeof import("../../packages/vscode-ext-host/src/workspace-uri.ts");
type VscodeIndexMod = typeof import("../../packages/vscode-ext-host/src/vscode/index.ts");
type VscodeTypesMod = typeof import("../../packages/vscode-types/src/index.ts");
type VscodeWsMod = typeof import("../../packages/vscode-workspace-compat/src/index.ts");
type UiEditorMod = typeof import("../../packages/ui-editor/src/index.ts");
type StorageMod = typeof import("../../packages/ui-storage/src/storage.ts");
type ConfigMod = typeof import("../../packages/ui-config/src/index.ts");
type VscodeConfigMod = typeof import("../../packages/vscode-config/src/index.ts");
type VueMod = typeof import("vue");

const H_LOCAL = "h_Local-1111" as HarnessId;
const H_REMOTE = "h_Remote-2222" as HarnessId;
const EXEC_A = "ssh:DevBox-A" as FsExecutorId;
const EXEC_B = "ssh:DevBox-B" as FsExecutorId;

interface MemoryNode {
  type: "file" | "directory";
  bytes?: Uint8Array;
  mtimeMs: number;
  writable?: boolean;
}

function createInMemoryOsFsProvider(
  fsMod: FsMod,
  initial: ReadonlyArray<readonly [OsFsPath, MemoryNode]>,
): {
  readonly nodes: Map<string, { readonly path: OsFsPath; node: MemoryNode }>;
  readonly provider: FsProvider<OsFsPath>;
} {
  const nodes = new Map<string, { readonly path: OsFsPath; node: MemoryNode }>();
  for (const [path, node] of initial) {
    nodes.set(path.key, { path, node });
  }
  const ensureParents = (target: OsFsPath) => {
    let cur = target;
    for (;;) {
      const parent = cur.join("..");
      if (parent.equals(cur) || nodes.has(parent.key)) break;
      nodes.set(parent.key, { path: parent, node: { type: "directory", mtimeMs: Date.now() } });
      cur = parent;
    }
  };
  const provider: FsProvider<OsFsPath> = {
    type: fsMod.OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: false, listDir: true }),
    async stat(path) {
      const entry = nodes.get(path.key);
      if (!entry) throw new fsMod.FsError(new fsMod.FsNotFoundError({ path }));
      return {
        type: entry.node.type,
        size: entry.node.bytes?.byteLength ?? 0,
        mtimeMs: entry.node.mtimeMs,
        ...(entry.node.writable !== undefined ? { writable: entry.node.writable } : {}),
      };
    },
    async read(path, options) {
      const entry = nodes.get(path.key);
      if (!entry) throw new fsMod.FsError(new fsMod.FsNotFoundError({ path }));
      if (entry.node.type === "directory") {
        throw new fsMod.FsError(
          new fsMod.FsInvalidPathError({ path }),
          `Path is a directory: ${path.path}`,
        );
      }
      const bytes = entry.node.bytes ?? new Uint8Array();
      if (options?.maxBytes !== undefined && bytes.byteLength > options.maxBytes) {
        return {
          bytes: new Uint8Array(),
          size: bytes.byteLength,
          mtimeMs: entry.node.mtimeMs,
          tooLarge: true,
        };
      }
      return {
        bytes: new Uint8Array(bytes),
        size: bytes.byteLength,
        mtimeMs: entry.node.mtimeMs,
        tooLarge: false,
      };
    },
    async write(path, bytes, options) {
      const existing = nodes.get(path.key);
      const create = options?.create ?? false;
      const overwrite = options?.overwrite ?? true;
      if (existing?.node.type === "directory") {
        throw new fsMod.FsError(
          new fsMod.FsInvalidPathError({ path }),
          `Path is a directory: ${path.path}`,
        );
      }
      if (existing && !overwrite) {
        throw new fsMod.FsError(new fsMod.FsAlreadyExistsError({ path }));
      }
      if (!existing && !create) {
        throw new fsMod.FsError(new fsMod.FsNotFoundError({ path }));
      }
      ensureParents(path);
      const mtimeMs = Date.now();
      nodes.set(path.key, {
        path,
        node: { type: "file", bytes: new Uint8Array(bytes), mtimeMs },
      });
      return { size: bytes.byteLength, mtimeMs };
    },
    async readDir(path) {
      const entry = nodes.get(path.key);
      if (!entry) throw new fsMod.FsError(new fsMod.FsNotFoundError({ path }));
      if (entry.node.type !== "directory") {
        throw new fsMod.FsError(
          new fsMod.FsInvalidPathError({ path }),
          `Path is not a directory: ${path.path}`,
        );
      }
      const entries = [];
      for (const candidate of nodes.values()) {
        if (candidate.path.equals(path)) continue;
        const rel = candidate.path.relativeTo(path);
        if (rel && !rel.includes("/")) {
          entries.push({
            path: candidate.path,
            name: rel,
            type: candidate.node.type,
            size: candidate.node.bytes?.byteLength ?? 0,
            mtimeMs: candidate.node.mtimeMs,
          });
        }
      }
      return { entries, truncated: false };
    },
    async mkdir(path) {
      ensureParents(path);
      if (!nodes.has(path.key)) {
        nodes.set(path.key, { path, node: { type: "directory", mtimeMs: Date.now() } });
      }
    },
    async delete(path, options) {
      const entry = nodes.get(path.key);
      if (!entry) return false;
      const toDelete = [...nodes.values()].filter(
        (candidate) => candidate.path.equals(path) || candidate.path.isWithin(path),
      );
      if (!options?.recursive && toDelete.length > 1) {
        throw new Error("Directory is not empty");
      }
      for (const item of toDelete) nodes.delete(item.path.key);
      return true;
    },
    async rename(from, to) {
      const entry = nodes.get(from.key);
      if (!entry) throw new fsMod.FsError(new fsMod.FsNotFoundError({ path: from }));
      if (nodes.has(to.key) && !from.equals(to)) {
        throw new fsMod.FsError(new fsMod.FsAlreadyExistsError({ path: to }));
      }
      ensureParents(to);
      const affected = [...nodes.values()].filter(
        (candidate) => candidate.path.equals(from) || candidate.path.isWithin(from),
      );
      for (const item of affected) nodes.delete(item.path.key);
      for (const item of affected) {
        const rel = item.path.relativeTo(from);
        const nextPath = rel ? to.join(rel) : to;
        nodes.set(nextPath.key, { path: nextPath, node: item.node });
      }
      return { path: to };
    },
  };
  return { nodes, provider };
}

describe("vscode-ext-host harness-fs:// URI migration", () => {
  let harness: HarnessModules;
  let stubDir: string;
  let di: DiMod;
  let fsMod: FsMod;
  let mainThreadWorkspace: MainThreadWorkspaceMod;
  let mainThreadFileDecorations: MainThreadFileDecorationsMod;
  let clientSession: ClientSessionMod;
  let workbenchActions: WorkbenchActionsMod;
  let workspaceUri: WorkspaceUriMod;
  let vscodeIndex: VscodeIndexMod;
  let vscodeTypes: VscodeTypesMod;
  let vscodeWs: VscodeWsMod;
  let uiEditor: UiEditorMod;
  let storageMod: StorageMod;
  let configMod: ConfigMod;
  let vscodeConfig: VscodeConfigMod;
  let vue: VueMod;

  beforeAll(async () => {
    stubDir = await mkdtemp(join(tmpdir(), "vscode-ext-host-monaco-stub-"));
    const monacoStub = join(stubDir, "monaco-stub.mjs");
    await writeFile(
      monacoStub,
      `
export const editor = {
  registerCommand: () => ({ dispose() {} }),
  getEditors: () => [],
  getModel: () => null,
  onDidCreateEditor: () => ({ dispose() {} }),
};
export const languages = {
  FoldingRangeKind: { Comment: "comment", Imports: "imports", Region: "region" },
  CompletionItemKind: {},
  SymbolKind: {},
  DiagnosticSeverity: {},
  MarkerSeverity: {},
};
export const Range = class {};
export const Uri = { parse: (v) => v, from: (v) => v };
export const score = () => 0;
export const getCodeLensModel = () => undefined;
export const InlayHintsFragments = {};
export const StandaloneServices = {};
export const ICommandService = {};
export const rename = () => undefined;
export const ILanguageFeaturesService = {};
export class HierarchicalKind {}
export const getCodeActions = () => undefined;
export const CodeActionTriggerSource = {};
export const getLinks = () => undefined;
export const provideSuggestionItems = () => undefined;
export default { editor, languages, Range, Uri };
`,
    );
    harness = await createHarnessModules({
      aliases: [{ find: /^monaco-editor(?:\/.*)?$/, replacement: monacoStub }],
    });
    [
      di,
      fsMod,
      mainThreadWorkspace,
      mainThreadFileDecorations,
      clientSession,
      workbenchActions,
      workspaceUri,
      vscodeIndex,
      vscodeTypes,
      vscodeWs,
      uiEditor,
      storageMod,
      configMod,
      vscodeConfig,
      vue,
    ] = await Promise.all([
      harness.load<DiMod>("/packages/di/src/index.ts"),
      harness.load<FsMod>("/packages/fs/src/index.ts"),
      harness.load<MainThreadWorkspaceMod>(
        "/packages/vscode-ext-host/src/main-thread/workspace.ts",
      ),
      harness.load<MainThreadFileDecorationsMod>(
        "/packages/vscode-ext-host/src/main-thread/file-decorations.ts",
      ),
      harness.load<ClientSessionMod>("/packages/vscode-ext-host/src/client-session.ts"),
      harness.load<WorkbenchActionsMod>("/packages/vscode-ext-host/src/workbench-actions.ts"),
      harness.load<WorkspaceUriMod>("/packages/vscode-ext-host/src/workspace-uri.ts"),
      harness.load<VscodeIndexMod>("/packages/vscode-ext-host/src/vscode/index.ts"),
      harness.load<VscodeTypesMod>("/packages/vscode-types/src/index.ts"),
      harness.load<VscodeWsMod>("/packages/vscode-workspace-compat/src/index.ts"),
      harness.load<UiEditorMod>("/packages/ui-editor/src/index.ts"),
      harness.load<StorageMod>("/packages/ui-storage/src/storage.ts"),
      harness.load<ConfigMod>("/packages/ui-config/src/index.ts"),
      harness.load<VscodeConfigMod>("/packages/vscode-config/src/index.ts"),
      harness.load<VueMod>("/apps/web/src/reactivity.ts"),
    ]);
  }, 30_000);

  afterAll(async () => {
    await harness.close();
    await rm(stubDir, { recursive: true, force: true });
  });

  it("handles workspace-uri target identity, case-sensitivity, parsing, and dirname", () => {
    const { Uri } = vscodeTypes;
    const {
      findContainingUri,
      isUriCaseSensitive,
      isWorkspaceFileScheme,
      parseWorkspaceUri,
      relativeUriPath,
      sameWorkspaceTarget,
      uriBasename,
      uriDirname,
    } = workspaceUri;
    expect(isWorkspaceFileScheme("file")).toBe(true);
    expect(isWorkspaceFileScheme("harness-fs")).toBe(true);
    expect(isWorkspaceFileScheme("untitled")).toBe(false);

    const posixA = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, executorId: EXEC_A, path: "/repo" }),
      H_LOCAL,
    );
    const posixARoundTripped = parseWorkspaceUri(posixA.toString());
    const posixB = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, executorId: EXEC_B, path: "/repo" }),
      H_LOCAL,
    );
    const posixLowerHarness = Uri.parse(
      `harness-fs://${encodeURIComponent(`${H_REMOTE.toLowerCase()}@${EXEC_A}`)}/repo?harness=${encodeURIComponent(H_REMOTE.toLowerCase())}&executor=${encodeURIComponent(EXEC_A)}`,
    );

    expect(sameWorkspaceTarget(posixA, posixARoundTripped)).toBe(true);
    expect(sameWorkspaceTarget(posixA, posixB)).toBe(false);
    expect(sameWorkspaceTarget(posixA, posixLowerHarness)).toBe(false);

    expect(isUriCaseSensitive(posixA)).toBe(true);
    expect(
      relativeUriPath(posixA, Uri.joinPath(posixARoundTripped, "src", "app.ts")),
    ).toBe("src/app.ts");
    expect(
      relativeUriPath(posixA, posixARoundTripped.with({ path: "/REPO/src/app.ts" })),
    ).toBeUndefined();

    const winRoot = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, path: "C:\\Repo" }),
      H_LOCAL,
    );
    const winChild = Uri.parse(winRoot.toString()).with({ path: "/c:/repo/Src/Main.ts" });
    expect(isUriCaseSensitive(winRoot)).toBe(false);
    expect(relativeUriPath(winRoot, winChild)).toBe("Src/Main.ts");
    expect(uriBasename(winRoot)).toBe("Repo");
    expect(uriDirname(winRoot)?.path).toBe("/C:/");
    expect(uriDirname(winRoot.with({ path: "/C:/" }))).toBeUndefined();

    const fileRoot = Uri.file("/repo");
    const fileWithQuery = Uri.joinPath(fileRoot, "src", "index.ts").with({ query: "open" });
    expect(relativeUriPath(fileRoot, fileWithQuery)).toBe("src/index.ts");
    expect(findContainingUri([posixA, posixB, fileRoot], Uri.joinPath(posixB, "a.ts"))).toBe(
      posixB,
    );

    expect(parseWorkspaceUri("C:\\Users\\dev\\repo").scheme).toBe("file");
    expect(parseWorkspaceUri(posixA.toString()).scheme).toBe("harness-fs");
  });

  it("executes main-thread workspace FS RPCs over harness-fs:// via FsService without local disk", async () => {
    const { FileType, Uri } = vscodeTypes;
    const remoteRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_A,
      path: "/nonexistent-remote-only/repo",
    });
    const otherExecRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_B,
      path: "/nonexistent-remote-only/repo",
    });
    const remoteRootUri = vscodeWs.osFsPathToUri(remoteRoot, H_LOCAL);
    const otherExecFileUri = vscodeWs.osFsPathToUri(otherExecRoot.join("secret.txt"), H_LOCAL);

    const { nodes, provider } = createInMemoryOsFsProvider(fsMod, [
      [remoteRoot, { type: "directory", mtimeMs: 100 }],
      [
        remoteRoot.join("readonly.txt"),
        { type: "file", bytes: new TextEncoder().encode("locked"), mtimeMs: 101, writable: false },
      ],
    ]);

    const scope = di.Scope.createRoot();
    scope.setup(() => {
      di.useServices([
        storageMod.UiStorageService,
        configMod.UiConfigService,
        vscodeConfig.VscodeConfigService,
        fsMod.FsService,
      ]);
      scope.get(fsMod.FsService).useProvider(provider);
    });
    await scope.ready();

    try {
      const fs = scope.get(fsMod.FsService);
      const config = scope.get(vscodeConfig.VscodeConfigService);
      const handler = mainThreadWorkspace.createMainThreadWorkspace(
        {
          activeRoots: { value: [remoteRoot] },
          fs,
          defaultHarnessId: () => H_LOCAL,
          getRoot: () => ({ refreshDir() {} }) as never,
        },
        config,
      );

      // Large binary payload (> 2MB) passes verbatim without MAX_TEXT_BYTES truncation.
      const largeBytes = new Uint8Array(2 * 1024 * 1024 + 64);
      largeBytes[0] = 0xde;
      largeBytes[largeBytes.length - 1] = 0xad;
      const binUri = Uri.joinPath(remoteRootUri, "nested", "blob.bin");
      await handler("workspace.writeFileBytes", [binUri.toJSON(), Array.from(largeBytes)]);
      const readBack = (await handler("workspace.readFileBytes", [binUri.toJSON()])) as number[];
      expect(readBack.length).toBe(largeBytes.length);
      expect(readBack[0]).toBe(0xde);
      expect(readBack[readBack.length - 1]).toBe(0xad);

      // Stat reflects file metadata & readonly permissions, and translates missing files.
      const roStat = (await handler("workspace.stat", [
        Uri.joinPath(remoteRootUri, "readonly.txt").toJSON(),
      ])) as { type: number; size: number; permissions?: number };
      expect(roStat.type).toBe(FileType.File);
      expect(roStat.size).toBe(6);
      expect(roStat.permissions).toBe(1);

      await expect(
        handler("workspace.stat", [Uri.joinPath(remoteRootUri, "missing.txt").toJSON()]),
      ).rejects.toMatchObject({ code: "FileNotFound" });

      // writeFileBytes respects overwrite: false -> FileExists
      await expect(
        handler("workspace.writeFileBytes", [
          binUri.toJSON(),
          [1, 2, 3],
          { create: true, overwrite: false },
        ]),
      ).rejects.toMatchObject({ code: "FileExists" });

      // Cross-executor URI with identical path is rejected with NoPermissions.
      await expect(handler("workspace.stat", [otherExecFileUri.toJSON()])).rejects.toMatchObject({
        code: "NoPermissions",
      });

      // Rename with overwrite: false vs overwrite: true.
      const dstUri = Uri.joinPath(remoteRootUri, "nested", "renamed.bin");
      await handler("workspace.writeFileBytes", [dstUri.toJSON(), [9]]);
      await expect(
        handler("workspace.rename", [binUri.toJSON(), dstUri.toJSON(), { overwrite: false }]),
      ).rejects.toMatchObject({ code: "FileExists" });
      await handler("workspace.rename", [binUri.toJSON(), dstUri.toJSON(), { overwrite: true }]);
      expect(nodes.has(remoteRoot.join("nested/blob.bin").key)).toBe(false);
      expect(nodes.get(remoteRoot.join("nested/renamed.bin").key)?.node.bytes?.byteLength).toBe(
        largeBytes.length,
      );

      // Non-recursive delete rejects non-empty directory; recursive delete removes it.
      const nestedDirUri = Uri.joinPath(remoteRootUri, "nested");
      await expect(
        handler("workspace.delete", [nestedDirUri.toJSON(), { recursive: false }]),
      ).rejects.toThrow("Directory is not empty");
      await handler("workspace.delete", [nestedDirUri.toJSON(), { recursive: true }]);
      expect(nodes.has(remoteRoot.join("nested").key)).toBe(false);
    } finally {
      scope.dispose();
    }
  });

  it("enforces ownsUri isolation, harness-fs setTextDocumentLanguage, dialogs, decorations, and workbench menu context", async () => {
    const { Uri } = vscodeTypes;
    const remotePosixRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_A,
      path: "/repo",
    });
    const remoteWinRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      path: "C:\\Work",
    });
    const localRoot = fsMod.OsFsPath.create({
      harnessId: H_LOCAL,
      path: "/local-repo",
    });

    const remoteRpcStub = { tag: "remote-rpc" };
    const pickSavePath = vi.fn(async (_options: unknown, _signal?: AbortSignal) =>
      remotePosixRoot.join("src/saved.ts"),
    );
    const setTextDocumentLanguage = vi.fn();
    const mockClient = Object.assign(
      Object.create(clientSession.WorkspaceExtensionHostClient.prototype),
      {
        topLevel: [remotePosixRoot, remoteWinRoot, localRoot],
        gateway: {
          defaultHarnessId: vue.shallowRef<string | undefined>(H_LOCAL),
          scope: vi.fn(() => ({ get: () => remoteRpcStub })),
        },
        fs: {
          stat: vi.fn(async () => ({ type: "file", size: 10, mtimeMs: 1 })),
        },
        filePicker: { pickSavePath },
        fileDecorations: { handle: () => false },
        foregroundState: vue.shallowRef(true),
        languages: { getLanguages: async () => ["typescript", "markdown"] },
        workspaceCompat: {
          toUri: (path: OsFsPath) => vscodeWs.osFsPathToUri(path, H_LOCAL),
          setTextDocumentLanguage,
        },
        windowCompat: { setVirtualTextDocumentLanguage: vi.fn() },
      },
    ) as unknown as {
      ownsUri(uri: VscodeUri): boolean;
      handleMainCall(sessionId: string, method: string, args: unknown[]): Promise<unknown>;
    };

    const ownedRemote = vscodeWs.osFsPathToUri(remotePosixRoot.join("src/a.ts"), H_LOCAL);
    const otherExecSamePath = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, executorId: EXEC_B, path: "/repo/src/a.ts" }),
      H_LOCAL,
    );
    const localSamePathAsRemote = Uri.file("/repo/src/a.ts");
    const ownedLocal = Uri.file("/local-repo/index.ts");
    const ownedWinCaseVariant = vscodeWs
      .osFsPathToUri(remoteWinRoot, H_LOCAL)
      .with({ path: "/c:/work/Sub/File.ts" });

    expect(mockClient.ownsUri(ownedRemote)).toBe(true);
    expect(mockClient.ownsUri(otherExecSamePath)).toBe(false);
    expect(mockClient.ownsUri(localSamePathAsRemote)).toBe(false);
    expect(mockClient.ownsUri(ownedLocal)).toBe(true);
    expect(mockClient.ownsUri(ownedWinCaseVariant)).toBe(true);

    // languages.setTextDocumentLanguage supports harness-fs:// and requires foreground.
    await mockClient.handleMainCall("s1", "languages.setTextDocumentLanguage", [
      ownedRemote.toJSON(),
      "typescript",
    ]);
    expect(setTextDocumentLanguage).toHaveBeenCalledTimes(1);
    expect(
      (setTextDocumentLanguage.mock.calls[0]![0] as { toString(): string }).toString(),
    ).toBe(ownedRemote.toString());

    // window.showSaveDialog resolves harness-fs:// file defaultUri into parent dir, filename, executorId, and remote rpc.
    const savedDialogResult = (await mockClient.handleMainCall("s1", "window.showSaveDialog", [
      { defaultUri: ownedRemote.toJSON(), title: "Save Remote" },
    ])) as Parameters<typeof Uri.from>[0];
    expect(pickSavePath).toHaveBeenCalledTimes(1);
    expect(pickSavePath.mock.calls[0]![0]).toMatchObject({
      title: "Save Remote",
      initialPath: "/repo/src",
      initialName: "a.ts",
      executorId: EXEC_A,
      rpc: remoteRpcStub,
    });
    expect(Uri.from(savedDialogResult).toString()).toBe(
      vscodeWs.osFsPathToUri(remotePosixRoot.join("src/saved.ts"), H_LOCAL).toString(),
    );

    // Background session rejects languages.setTextDocumentLanguage on harness-fs://.
    (mockClient as unknown as { foregroundState: { value: boolean } }).foregroundState.value =
      false;
    await expect(
      mockClient.handleMainCall("s1", "languages.setTextDocumentLanguage", [
        ownedRemote.toJSON(),
        "markdown",
      ]),
    ).rejects.toThrow("requires its workspace to be active");

    // main-thread file-decorations isolates directory propagation across executors and parses harness-fs strings.
    const seenUris: VscodeUri[] = [];
    const decorations = mainThreadFileDecorations.createMainThreadFileDecorations(
      async (_session, command, args) => {
        if (command.startsWith("__fileDeco.provideBatch.")) {
          const list = args[0] as Parameters<typeof Uri.from>[0][];
          return list.map((comp) => {
            const u = Uri.from(comp);
            return u.toString() === ownedRemote.toString()
              ? { badge: "M", color: "gitDecoration.modifiedResourceForeground", propagate: true }
              : null;
          });
        }
        const u = Uri.from(args[0] as Parameters<typeof Uri.from>[0]);
        seenUris.push(u);
        return { badge: "R" };
      },
    );
    decorations.handle("s1", "window.registerFileDecorationProvider", ["fd-1"]);
    decorations.readDecoration(ownedRemote, false);
    await Promise.resolve();
    await Promise.resolve();
    expect(
      decorations.readDecoration(
        vscodeWs.osFsPathToUri(remotePosixRoot.join("src"), H_LOCAL),
        true,
      )?.badge,
    ).toBe("•");
    expect(
      decorations.readDecoration(
        vscodeWs.osFsPathToUri(
          fsMod.OsFsPath.create({ harnessId: H_REMOTE, executorId: EXEC_B, path: "/repo/src" }),
          H_LOCAL,
        ),
        true,
      ),
    ).toBeUndefined();
    const directDeco = await decorations.getDecoration(ownedRemote);
    expect(directDeco).toEqual({ badge: "R" });
    expect(seenUris[0]?.scheme).toBe("harness-fs");
    expect(seenUris[0]?.toString()).toBe(ownedRemote.toString());

    // workbench-actions emits resourceScheme="harness-fs", basename on Windows paths, and harness-fs URI.
    const winFile = remoteWinRoot.join("Sub/README.md");
    const winFileUri = vscodeWs.osFsPathToUri(winFile, H_LOCAL);
    const seenContexts: Record<string, unknown>[] = [];
    const executed: unknown[][] = [];
    const fakeExtHost = {
      menuContributions: {
        commands: [
          { command: "ext.explorerCmd", title: "Explorer Cmd", icon: "i-codicon-file" },
          { command: "ext.titleCmd", title: "Title Cmd", icon: "i-codicon-eye" },
        ],
        explorerContext: [{ command: "ext.explorerCmd", when: "resourceScheme == harness-fs" }],
        editorTitleContext: [{ command: "ext.titleCmd", when: "resourceScheme == harness-fs" }],
        editorTitle: [
          { command: "ext.titleCmd", group: "navigation", when: "resourceScheme == harness-fs" },
        ],
        editorContent: [],
      },
      evaluateWhen: (_when: string | undefined, overrides?: Record<string, unknown>) => {
        if (overrides) seenContexts.push(overrides);
        return overrides?.resourceScheme === "harness-fs";
      },
      executeCommand: (...args: unknown[]) => {
        executed.push(args);
        return Promise.resolve();
      },
    } as never;

    const toUri = (path: OsFsPath) => vscodeWs.osFsPathToUri(path, H_LOCAL);
    const explorerGroups = workbenchActions.buildExtHostExplorerMenu(
      fakeExtHost,
      { target: { path: winFile, isDirectory: false } } as never,
      [],
      toUri as never,
    );
    expect(explorerGroups).toHaveLength(1);
    expect(seenContexts.at(-1)).toMatchObject({
      resourceScheme: "harness-fs",
      resourceFilename: "README.md",
      resourceExtname: ".md",
    });
    const explorerItems = explorerGroups[0]!.resolve({} as never);
    (explorerItems[0] as unknown as { run(): void }).run();
    expect(executed.at(-1)).toEqual([
      "__explorer.executeCommand",
      "ext.explorerCmd",
      winFileUri.toJSON(),
    ]);

    const descriptor = new uiEditor.FileEditorTabDescriptor({
      documentId: 7,
      path: winFile,
      name: "README.md",
    });
    const fakeTabs = { get: () => ({ descriptor }) } as never;
    const fakeEditor = {
      getDocumentById: () => ({
        id: 7,
        path: winFile,
        displayPath: winFile.display,
        language: "markdown",
      }),
    } as never;

    const titleGroups = workbenchActions.buildExtHostEditorTitleMenu(
      fakeExtHost,
      fakeTabs,
      fakeEditor,
      "tab-1",
      [],
      toUri as never,
    );
    expect(titleGroups).toHaveLength(1);
    expect(seenContexts.at(-1)).toMatchObject({
      resourceScheme: "harness-fs",
      resourceFilename: "README.md",
      resourceExtname: ".md",
    });

    const titleActions = workbenchActions.buildExtHostEditorTitleActions(
      fakeExtHost,
      fakeEditor,
      descriptor,
      toUri as never,
    );
    expect(titleActions).toHaveLength(1);
    (titleActions[0] as unknown as { run(): void }).run();
    expect(executed.at(-1)?.[0]).toBe("__editor.executeCommand");
    expect(executed.at(-1)?.[1]).toBe("ext.titleCmd");
    expect(Uri.from(executed.at(-1)?.[2] as Parameters<typeof Uri.from>[0]).toString()).toBe(
      winFileUri.toString(),
    );
  });

  it("routes worker workspace.fs, watchers, dialogs, documents, and edits over harness-fs:// without touching local disk", async () => {
    const { FileSystemError, FileType, Uri, WorkspaceEdit } = vscodeTypes;
    const { createVscodeApi } = vscodeIndex;
    const rootA = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_A,
      path: "/nonexistent-worker-remote/repo",
    });
    const rootB = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_B,
      path: "/nonexistent-worker-remote/repo",
    });
    const rootAUri = vscodeWs.osFsPathToUri(rootA, H_LOCAL);
    const rootBUri = vscodeWs.osFsPathToUri(rootB, H_LOCAL);
    const { provider } = createInMemoryOsFsProvider(fsMod, [
      [rootA, { type: "directory", mtimeMs: 1 }],
      [rootB, { type: "directory", mtimeMs: 1 }],
      [
        rootA.join("hello.ts"),
        { type: "file", bytes: new TextEncoder().encode("export const x = 1;\n"), mtimeMs: 1 },
      ],
    ]);

    const scope = di.Scope.createRoot();
    scope.setup(() => {
      di.useServices([
        storageMod.UiStorageService,
        configMod.UiConfigService,
        vscodeConfig.VscodeConfigService,
        fsMod.FsService,
      ]);
      scope.get(fsMod.FsService).useProvider(provider);
    });
    await scope.ready();

    try {
      const wsHandler = mainThreadWorkspace.createMainThreadWorkspace(
        {
          activeRoots: { value: [rootA, rootB] },
          fs: scope.get(fsMod.FsService),
          defaultHarnessId: () => H_LOCAL,
          getRoot: () => ({ refreshDir() {} }) as never,
        },
        scope.get(vscodeConfig.VscodeConfigService),
      );
      const mainCalls: { method: string; args: unknown[] }[] = [];
      const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
      const bridge: ExtHostBridge = {
        commandHandlers,
        getWorkspaceRoots: () => [rootAUri, rootBUri],
        async callMain(method, ...args) {
          mainCalls.push({ method, args });
          if (method === "workspace.saveTextDocument") return true;
          if (method === "workspace.applyEdit") return true;
          if (method === "window.showOpenDialog") {
            return [Uri.joinPath(rootAUri, "picked.ts").toJSON()];
          }
          if (method === "window.showSaveDialog") {
            return Uri.joinPath(rootAUri, "saved.ts").toJSON();
          }
          if (method === "window.showTextDocument") {
            return {
              id: "ed-1",
              document: await wsHandler("workspace.openTextDocument", [args[0]]),
              selections: [{ anchor: { line: 0, character: 0 }, active: { line: 0, character: 0 } }],
              visibleRanges: [{ start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }],
              options: { tabSize: 2, insertSpaces: true },
              viewColumn: 1,
            };
          }
          if (method.startsWith("workspace.")) return await wsHandler(method, args);
          return undefined;
        },
      };

      const vscode = createVscodeApi(bridge);

      expect(vscode.workspace.fs.isWritableFileSystem("harness-fs")).toBe(true);
      expect(() =>
        vscode.workspace.registerFileSystemProvider("harness-fs", {} as never),
      ).toThrow("File system provider already registered: harness-fs");

      // CRUD via workspace.fs on harness-fs:// (never touches local node:fs).
      const srcUri = Uri.joinPath(rootAUri, "hello.ts");
      const copiedInSameTarget = Uri.joinPath(rootAUri, "sub", "hello-copy.ts");
      await vscode.workspace.fs.writeFile(copiedInSameTarget, new TextEncoder().encode("copied"));
      expect(new TextDecoder().decode(await vscode.workspace.fs.readFile(copiedInSameTarget))).toBe(
        "copied",
      );
      const stat = await vscode.workspace.fs.stat(copiedInSameTarget);
      expect(stat.type).toBe(FileType.File);
      expect(stat.size).toBe(6);

      // Cross-target rename (EXEC_A -> EXEC_B) falls back to read + write + delete transfer.
      const movedAcrossExecutors = Uri.joinPath(rootBUri, "moved.ts");
      await vscode.workspace.fs.rename(copiedInSameTarget, movedAcrossExecutors);
      expect(
        new TextDecoder().decode(await vscode.workspace.fs.readFile(movedAcrossExecutors)),
      ).toBe("copied");
      await expect(vscode.workspace.fs.stat(copiedInSameTarget)).rejects.toThrow(FileSystemError);

      // openTextDocument & document.save() work on harness-fs://
      const doc = await vscode.workspace.openTextDocument(srcUri);
      expect(doc.uri.scheme).toBe("harness-fs");
      expect(doc.getText()).toBe("export const x = 1;\n");
      expect(await doc.save()).toBe(true);
      expect(mainCalls.some((c) => c.method === "workspace.saveTextDocument")).toBe(true);

      // window.showTextDocument, vscode.open, vscode.diff treat harness-fs:// as workspace files.
      await vscode.window.showTextDocument(srcUri);
      expect(mainCalls.some((c) => c.method === "window.showTextDocument")).toBe(true);
      await vscode.commands.executeCommand("vscode.open", srcUri);
      expect(
        mainCalls.some((c) => c.method === "commands.execute" && c.args[0] === "vscode.open"),
      ).toBe(true);
      await vscode.commands.executeCommand("vscode.diff", srcUri, movedAcrossExecutors, "Compare");
      expect(
        mainCalls.some((c) => c.method === "commands.execute" && c.args[0] === "vscode.diff"),
      ).toBe(true);

      // WorkspaceEdit same-root rename uses workspace.rename RPC.
      const renameEdit = new WorkspaceEdit();
      const renamedUri = Uri.joinPath(rootAUri, "hello-renamed.ts");
      renameEdit.renameFile(srcUri, renamedUri);
      expect(await vscode.workspace.applyEdit(renameEdit)).toBe(true);
      expect(
        mainCalls.some((c) => c.method === "workspace.rename"),
      ).toBe(true);

      // FileSystemWatcher honors serialized URI in __ws.fileChanged and isolates executors.
      const seenA: string[] = [];
      const watcher = vscode.workspace.createFileSystemWatcher({
        baseUri: rootAUri,
        pattern: "**/*.ts",
      });
      watcher.onDidChange((uri) => seenA.push(uri.toString()));
      const fireFileChanged = commandHandlers.get("__ws.fileChanged")!;
      fireFileChanged({
        type: "change",
        uri: Uri.joinPath(rootAUri, "a.ts").toString(),
      });
      fireFileChanged({
        type: "change",
        uri: Uri.joinPath(rootBUri, "a.ts").toString(),
      });
      watcher.dispose();
      expect(seenA).toEqual([Uri.joinPath(rootAUri, "a.ts").toString()]);

      // Webview localResourceRoots & asWebviewUri support harness-fs:// via host workspace.readFileBytes.
      commandHandlers.get("__webview.configure")?.("http://localhost:5173/api/vscode-webview-resource/s1/");
      const panel = vscode.window.createWebviewPanel("test.view", "Test", 1, {
        localResourceRoots: [rootAUri],
      });
      const webviewAssetUri = panel.webview.asWebviewUri(renamedUri);
      expect(webviewAssetUri.path).toContain("/harness-fs/");
      const resourceHandlerKey = [...commandHandlers.keys()].find((key) =>
        key.startsWith("__webview.resource."),
      )!;
      const resourceResult = (await commandHandlers.get(resourceHandlerKey)!(
        renamedUri.toJSON(),
      )) as { body: string; mime: string };
      expect(Buffer.from(resourceResult.body, "base64").toString("utf-8")).toBe(
        "export const x = 1;\n",
      );
      await expect(
        commandHandlers.get(resourceHandlerKey)!(movedAcrossExecutors.toJSON()),
      ).rejects.toThrow("outside localResourceRoots");
      panel.dispose();

      // showOpenDialog / showSaveDialog accept harness-fs:// without calling local node:fs.
      const opened = await vscode.window.showOpenDialog({ defaultUri: rootAUri });
      expect(opened?.[0]?.toString()).toBe(Uri.joinPath(rootAUri, "picked.ts").toString());
      const saved = await vscode.window.showSaveDialog({ defaultUri: renamedUri });
      expect(saved?.toString()).toBe(Uri.joinPath(rootAUri, "saved.ts").toString());
    } finally {
      scope.dispose();
    }
  });

  it("restores serialized harness-fs:// workspace roots end-to-end inside a forked extension worker", async () => {
    const temp = await mkdtemp(join(tmpdir(), "vscode-harness-fs-worker-"));
    const extensions = join(temp, "extensions");
    const extDir = join(extensions, "remote-check");
    const posixRoot = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, executorId: EXEC_A, path: "/srv/app" }),
      H_LOCAL,
    );
    const winRoot = vscodeWs.osFsPathToUri(
      fsMod.OsFsPath.create({ harnessId: H_REMOTE, path: "C:\\Projects\\WinApp" }),
      H_LOCAL,
    );
    const fixture = await createExtensionHostFixture();
    const host = fixture.service;
    const session = "harness-fs-worker-e2e";
    const stop = host.onMainThreadCall((_session, _method, _args, id) => {
      host.resolveMainCall(id, undefined);
    });
    try {
      await mkdir(extDir, { recursive: true });
      await writeFile(
        join(extDir, "package.json"),
        JSON.stringify({
          publisher: "test",
          name: "remote-check",
          version: "1.0.0",
          main: "./index.cjs",
          activationEvents: ["onStartupFinished"],
        }),
      );
      await writeFile(
        join(extDir, "index.cjs"),
        `
const { Uri, commands, workspace } = require("vscode");
exports.activate = (context) => {
  context.subscriptions.push(commands.registerCommand("test.inspectRemote", () => {
    const folders = workspace.workspaceFolders ?? [];
    const posix = folders[0].uri;
    const win = folders[1].uri;
    const posixChild = Uri.joinPath(posix, "src", "main.ts");
    const winChildLower = win.with({ path: "/c:/projects/winapp/Sub/Index.ts" });
    const otherExec = Uri.parse(${JSON.stringify(
      vscodeWs
        .osFsPathToUri(
          fsMod.OsFsPath.create({
            harnessId: H_REMOTE,
            executorId: EXEC_B,
            path: "/srv/app/src/main.ts",
          }),
          H_LOCAL,
        )
        .toString(),
    )});
    return {
      hasStorageUri: Boolean(context.storageUri),
      folders: folders.map((f) => ({ name: f.name, uri: f.uri.toString(), scheme: f.uri.scheme })),
      posixFolderName: workspace.getWorkspaceFolder(posixChild)?.name ?? null,
      posixRelative: workspace.asRelativePath(posixChild, false),
      winFolderName: workspace.getWorkspaceFolder(winChildLower)?.name ?? null,
      winRelative: workspace.asRelativePath(winChildLower, false),
      otherExecFolder: workspace.getWorkspaceFolder(otherExec)?.name ?? null,
    };
  }));
};
`,
      );
      await host.scanExtensions(extensions);
      await host.startSession(session, [posixRoot.toString(), winRoot.toString()], {
        storageRoot: join(temp, "storage"),
      });
      await host.activateByEvent(session, "onStartupFinished");
      const info = await host.executeCommand(session, "test.inspectRemote");
      expect(info).toEqual({
        hasStorageUri: true,
        folders: [
          { name: "app", uri: posixRoot.toString(), scheme: "harness-fs" },
          { name: "WinApp", uri: winRoot.toString(), scheme: "harness-fs" },
        ],
        posixFolderName: "app",
        posixRelative: "src/main.ts",
        winFolderName: "WinApp",
        winRelative: "Sub/Index.ts",
        otherExecFolder: null,
      });
    } finally {
      stop();
      await fixture.dispose(session);
      await rm(temp, { recursive: true, force: true });
    }
  }, 15_000);
});
