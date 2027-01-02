import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { Scope } from "../../packages/di/src/index.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import type { FsExecutorId } from "../../packages/fs/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiMod = typeof import("../../packages/di/src/index.ts");
type VariantsMod = typeof import("../../packages/variants/src/index.ts");
type FsMod = typeof import("../../packages/fs/src/index.ts");
type EditorMod = typeof import("../../packages/ui-editor/src/index.ts");
type WorkspaceUiMod = typeof import("../../packages/ui-workspace/src/index.ts");
type GatewayUiMod = typeof import("../../packages/gateway/src/ui/index.ts");
type VscodeWsMod = typeof import("../../packages/vscode-workspace-compat/src/index.ts");
type VueMod = typeof import("vue");

const H_LOCAL = "h_local-1111" as HarnessId;
const H_REMOTE = "h_remote-2222" as HarnessId;
const EXEC_SSH = "ssh:dev-box" as FsExecutorId;

function stubService<T>(
  base: abstract new (...args: never[]) => T,
  factory: () => unknown,
): new () => T {
  function Stub() {
    return factory();
  }
  Object.setPrototypeOf(Stub, base);
  Object.setPrototypeOf(Stub.prototype, base.prototype);
  return Stub as unknown as new () => T;
}

describe("vscode-workspace-compat URI, Windows case-folding, and rename snapshot consistency", () => {
  let harness: HarnessModules;
  let di: DiMod;
  let variants: VariantsMod;
  let fsMod: FsMod;
  let editorMod: EditorMod;
  let workspaceUiMod: WorkspaceUiMod;
  let gatewayUiMod: GatewayUiMod;
  let vscodeWs: VscodeWsMod;
  let vue: VueMod;
  const scopes: Scope[] = [];
  const vueScopes: ReturnType<VueMod["effectScope"]>[] = [];

  beforeAll(async () => {
    harness = await createHarnessModules();
    [di, variants, fsMod, editorMod, workspaceUiMod, gatewayUiMod, vscodeWs, vue] =
      await Promise.all([
        harness.load<DiMod>("/packages/di/src/index.ts"),
        harness.load<VariantsMod>("/packages/variants/src/index.ts"),
        harness.load<FsMod>("/packages/fs/src/index.ts"),
        harness.load<EditorMod>("/packages/ui-editor/src/index.ts"),
        harness.load<WorkspaceUiMod>("/packages/ui-workspace/src/index.ts"),
        harness.load<GatewayUiMod>("/packages/gateway/src/ui/index.ts"),
        harness.load<VscodeWsMod>("/packages/vscode-workspace-compat/src/index.ts"),
        harness.load<VueMod>("/apps/web/src/reactivity.ts"),
      ]);
  }, 30_000);

  afterEach(() => {
    while (vueScopes.length > 0) {
      vueScopes.pop()!.stop();
    }
    while (scopes.length > 0) {
      scopes.pop()!.dispose();
    }
  });

  afterAll(async () => {
    await harness.close();
  });

  function createCompatHarness(options: {
    readonly roots: InstanceType<FsMod["OsFsPath"]>[];
    readonly defaultHarnessId?: HarnessId;
  }) {
    const activeRoots = vue.shallowRef(options.roots);
    const defaultHarnessId = vue.shallowRef<string | undefined>(options.defaultHarnessId);
    const documents = vue.reactive(
      new Map<string, import("../../packages/ui-editor/src/index.ts").EditorDocument>(),
    );
    const openDocumentSpy = vi.fn(async (target: InstanceType<FsMod["FsPath"]>) => {
      const existing = documents.get(target.key);
      if (existing) return existing;
      const doc = createReactiveDoc(target, "opened");
      documents.set(doc.key, doc);
      return doc;
    });

    const scope = di.Scope.createRoot();
    scopes.push(scope);
    scope.provideAll([
      [
        workspaceUiMod.UiWorkspaceManagerService,
        stubService(workspaceUiMod.UiWorkspaceManagerService, () => ({
          activeRoots: vue.computed(() => activeRoots.value),
          getRoot: () => ({}),
        })),
      ],
      [
        editorMod.UiEditorService,
        stubService(editorMod.UiEditorService, () => ({
          documents,
          getDocument: (target: InstanceType<FsMod["FsPath"]>) => documents.get(target.key),
          openDocument: openDocumentSpy,
          saveDocument: vi.fn(async () => {}),
          updateContent: vi.fn(),
          setDocumentLanguage: vi.fn(),
          resolveLanguage: () => "typescript",
          registerSaveParticipant: () => () => {},
          onDidEditContent: () => () => {},
        })),
      ],
      [
        gatewayUiMod.UiGatewayService,
        stubService(gatewayUiMod.UiGatewayService, () => ({
          defaultHarnessId: vue.computed(() => defaultHarnessId.value),
        })),
      ],
      vscodeWs.VscodeWorkspaceCompatService,
    ]);
    const vueScope = vue.effectScope(true);
    vueScopes.push(vueScope);
    const compat = vueScope.run(() => scope.get(vscodeWs.VscodeWorkspaceCompatService))!;
    return { compat, documents, activeRoots, defaultHarnessId, openDocumentSpy };
  }

  function createReactiveDoc(
    initialPath: InstanceType<FsMod["FsPath"]>,
    content: string,
  ): import("../../packages/ui-editor/src/index.ts").EditorDocument & {
    location: InstanceType<FsMod["FsPath"]>;
  } {
    const doc = vue.reactive({
      id: 1,
      location: initialPath,
      get path() {
        return this.location;
      },
      get key() {
        return this.location.key;
      },
      get name() {
        return this.location.basename;
      },
      content,
      savedContent: content,
      language: "typescript",
      version: "v1",
      mtimeMs: 1000,
      loading: false,
      offline: false,
      saving: false,
      binary: false,
      tooLarge: false,
      error: undefined,
      capabilities: { read: true, write: true, watch: true, listDir: true },
    });
    return doc as unknown as import("../../packages/ui-editor/src/index.ts").EditorDocument & {
      location: InstanceType<FsMod["FsPath"]>;
    };
  }

  it("snapshots fsPath, docKey, and uri on VscodeTextDocument so in-place rename close events consistently report the old path", async () => {
    const root = fsMod.OsFsPath.create({ harnessId: H_LOCAL, path: "/repo" });
    const oldPath = root.join("old.ts");
    const newPath = root.join("new.ts");
    const { compat, documents } = createCompatHarness({
      roots: [root],
      defaultHarnessId: H_LOCAL,
    });

    const opened: InstanceType<VscodeWsMod["VscodeTextDocument"]>[] = [];
    const closed: InstanceType<VscodeWsMod["VscodeTextDocument"]>[] = [];
    compat.onDidOpenTextDocument((doc) => opened.push(doc));
    compat.onDidCloseTextDocument((doc) => closed.push(doc));

    const source = createReactiveDoc(oldPath, "export const a = 1;\n");
    documents.set(source.key, source);
    await vue.nextTick();

    expect(opened).toHaveLength(1);
    const oldDoc = opened[0]!;
    expect(oldDoc.fsPath.equals(oldPath)).toBe(true);
    expect(oldDoc.docKey).toBe(oldPath.key);
    expect(oldDoc.uri.toString()).toBe(compat.toUri(oldPath).toString());

    // Simulate UiEditorService.renamePath mutating doc.location in-place and re-keying documents map
    documents.delete(oldPath.key);
    source.location = newPath;
    documents.set(newPath.key, source);
    await vue.nextTick();

    expect(closed).toHaveLength(1);
    const closedDoc = closed[0]!;
    expect(closedDoc).toBe(oldDoc);
    expect(closedDoc.isClosed).toBe(true);
    expect(closedDoc.uri.toString()).toBe(compat.toUri(oldPath).toString());
    expect(closedDoc.fsPath.equals(oldPath)).toBe(true);
    expect(closedDoc.docKey).toBe(oldPath.key);

    expect(opened).toHaveLength(2);
    const newDoc = opened[1]!;
    expect(newDoc).not.toBe(oldDoc);
    expect(newDoc.isClosed).toBe(false);
    expect(newDoc.uri.toString()).toBe(compat.toUri(newPath).toString());
    expect(newDoc.fsPath.equals(newPath)).toBe(true);
    expect(newDoc.docKey).toBe(newPath.key);
  });

  it("handles Windows drive/UNC ASCII case-folding, raw Windows strings, POSIX case-sensitivity, and harness-fs:// in workspace lookups", async () => {
    const winRoot = fsMod.OsFsPath.create({ harnessId: H_LOCAL, path: "C:\\Users\\Alice\\Repo" });
    const uncRoot = fsMod.OsFsPath.create({
      harnessId: H_LOCAL,
      path: "\\\\FileServer\\Projects\\App",
    });
    const posixRoot = fsMod.OsFsPath.create({ harnessId: H_LOCAL, path: "/tmp/Parent" });
    const remoteExecRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      executorId: EXEC_SSH,
      path: "/srv/remote",
    });
    const remoteWinRoot = fsMod.OsFsPath.create({
      harnessId: H_REMOTE,
      path: "D:\\Work\\Service",
    });

    const { compat, openDocumentSpy } = createCompatHarness({
      roots: [winRoot, uncRoot, posixRoot, remoteExecRoot, remoteWinRoot],
      defaultHarnessId: H_LOCAL,
    });

    // Windows drive URI with lowercase drive + lowercase segments
    const winLowerUri = vscodeWs.Uri.from({
      scheme: "file",
      path: "/c:/users/alice/repo/Src/Main.ts",
    });
    const winResolved = compat.resolveOsFsPath(winLowerUri);
    expect(winResolved?.path).toBe("C:\\Users\\Alice\\Repo\\Src\\Main.ts");
    expect(compat.getWorkspaceFolder(winLowerUri)?.name).toBe("Repo");
    expect(compat.asRelativePath(winLowerUri, false)).toBe("Src/Main.ts");
    expect(compat.asRelativePath(winLowerUri, true)).toBe("Repo/Src/Main.ts");

    // Raw Windows drive strings (with backslashes and forward slashes) work on POSIX/browser
    expect(compat.resolveOsFsPath("c:\\users\\alice\\repo\\Src\\Main.ts")?.path).toBe(
      "C:\\Users\\Alice\\Repo\\Src\\Main.ts",
    );
    expect(compat.asRelativePath("c:\\users\\alice\\repo\\Src\\Main.ts", false)).toBe("Src/Main.ts");
    expect(compat.asRelativePath("c:/users/alice/repo/Src/Main.ts", true)).toBe("Repo/Src/Main.ts");
    await compat.openTextDocument("c:\\users\\alice\\repo\\Src\\Main.ts");
    expect(openDocumentSpy).toHaveBeenCalledWith(
      expect.objectContaining({ path: "C:\\Users\\Alice\\Repo\\Src\\Main.ts" }),
    );

    // Windows UNC URI and raw UNC string with case-folded host/share/segments
    const uncLowerUri = vscodeWs.Uri.from({
      scheme: "file",
      authority: "fileserver",
      path: "/projects/app/Sub/Index.ts",
    });
    expect(compat.resolveOsFsPath(uncLowerUri)?.path).toBe(
      "\\\\FileServer\\Projects\\App\\Sub\\Index.ts",
    );
    expect(compat.getWorkspaceFolder(uncLowerUri)?.name).toBe("App");
    expect(compat.asRelativePath(uncLowerUri, false)).toBe("Sub/Index.ts");
    expect(compat.resolveOsFsPath("\\\\fileserver\\projects\\app\\Sub\\Index.ts")?.path).toBe(
      "\\\\FileServer\\Projects\\App\\Sub\\Index.ts",
    );
    expect(compat.asRelativePath("\\\\fileserver\\projects\\app\\Sub\\Index.ts", true)).toBe(
      "App/Sub/Index.ts",
    );

    // Remote harness-fs:// POSIX and Windows roots
    const remoteFileUri = compat.toUri(remoteExecRoot.join("lib/util.ts"));
    expect(remoteFileUri.scheme).toBe("harness-fs");
    expect(compat.getWorkspaceFolder(remoteFileUri)?.name).toBe("remote");
    expect(compat.asRelativePath(remoteFileUri, false)).toBe("lib/util.ts");
    expect(compat.asRelativePath(remoteFileUri, true)).toBe("remote/lib/util.ts");

    const remoteWinUri = vscodeWs.Uri.from({
      scheme: "harness-fs",
      authority: encodeURIComponent(H_REMOTE),
      path: "/d:/work/service/Api.ts",
      query: `harness=${encodeURIComponent(H_REMOTE)}`,
    });
    expect(compat.getWorkspaceFolder(remoteWinUri)?.name).toBe("Service");
    expect(compat.asRelativePath(remoteWinUri, false)).toBe("Api.ts");

    // POSIX stays case-sensitive and rejects foreign authority / non-file schemes / relative strings
    expect(compat.getWorkspaceFolder(vscodeWs.Uri.file("/tmp/Parent/a.ts"))?.name).toBe("Parent");
    expect(compat.getWorkspaceFolder(vscodeWs.Uri.file("/tmp/PARENT/a.ts"))).toBeUndefined();
    expect(
      compat.getWorkspaceFolder(vscodeWs.Uri.file("/tmp/Parent/a.ts").with({ authority: "remote" })),
    ).toBeUndefined();
    expect(
      compat.getWorkspaceFolder(vscodeWs.Uri.file("/tmp/Parent/a.ts").with({ scheme: "archive" })),
    ).toBeUndefined();
    expect(compat.resolveOsFsPath("relative/file.ts")).toBeUndefined();
    expect(compat.asRelativePath("relative/file.ts", true)).toBe("relative/file.ts");
  });

  it("returns undefined on malformed harness-fs:// authority and maps non-OsFsPath variants to harness-fs://", () => {
    const root = fsMod.OsFsPath.create({ harnessId: H_LOCAL, path: "/repo" });
    const malformedUri = vscodeWs.Uri.from({
      scheme: "harness-fs",
      authority: "%E0%A4%A",
      path: "/repo/a.ts",
    });
    expect(() => vscodeWs.uriToOsFsPath(malformedUri, [root], H_LOCAL)).not.toThrow();
    expect(vscodeWs.uriToOsFsPath(malformedUri, [root], H_LOCAL)).toBeUndefined();

    const { compat } = createCompatHarness({ roots: [root], defaultHarnessId: H_LOCAL });
    expect(compat.resolveOsFsPath(malformedUri)).toBeUndefined();
    expect(compat.getWorkspaceFolder(malformedUri)).toBeUndefined();

    class VirtualDocPath extends fsMod.FsPath.withFields({
      docId: z.string(),
      basename: z.string(),
      display: z.string(),
    }) {}
    variants.variant("test:vscode-compat:virtual-doc")(VirtualDocPath);

    const withHarness = VirtualDocPath.create({
      harnessId: H_LOCAL,
      docId: "v1",
      basename: "plan.md",
      display: "/repo/plan.md",
    });
    const localUri = vscodeWs.fsPathToUri(withHarness, H_LOCAL);
    expect(localUri.scheme).toBe("harness-fs");
    expect(localUri.authority).toBe(encodeURIComponent(H_LOCAL));
    expect(localUri.path).toBe(`/${encodeURIComponent(withHarness.key)}`);

    const surfaceLocal = VirtualDocPath.create({
      docId: "v2",
      basename: "scratch.md",
      display: "/repo/scratch.md",
    });
    const virtualUri = vscodeWs.fsPathToUri(surfaceLocal, H_LOCAL);
    expect(virtualUri.scheme).toBe("harness-fs");
    expect(virtualUri.authority).toBe("virtual");
    expect(virtualUri.path).toBe(`/${encodeURIComponent(surfaceLocal.key)}`);
  });
});
