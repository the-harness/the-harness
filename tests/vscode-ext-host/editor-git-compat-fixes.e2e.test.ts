import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type FsNodeModule = typeof import("../../packages/fs-node/src/index.ts");
type FsSetupsModule = typeof import("../../packages/fs-node/src/setups.ts");
type MainThreadWorkspaceModule = typeof import("../../packages/vscode-ext-host/src/main-thread/workspace.ts");
type MainThreadLanguagesModule = typeof import("../../packages/vscode-ext-host/src/main-thread/languages.ts");
type MainThreadEditorModule = typeof import("../../packages/vscode-ext-host/src/main-thread/editor.ts");
type WorkspaceNodeModule = typeof import("../../packages/workspace-fs/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/storage.ts");
type ConfigModule = typeof import("../../packages/config/src/ui/index.ts");
type VscodeConfigModule = typeof import("../../packages/vscode-config/src/index.ts");
type VscodeTypesModule = typeof import("../../packages/vscode-types/src/index.ts");

let modules: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let fsNode: FsNodeModule;
let fsSetups: FsSetupsModule;
let mainThreadWorkspace: MainThreadWorkspaceModule;
let mainThreadLanguages: MainThreadLanguagesModule;
let mainThreadEditor: MainThreadEditorModule;
let workspaceNode: WorkspaceNodeModule;
let storage: StorageModule;
let configuration: ConfigModule;
let vscodeConfig: VscodeConfigModule;
let vscodeTypes: VscodeTypesModule;
let temp: string;
let monacoStubPath: string;
let monacoMod: any;

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), "harness-editor-git-compat-"));
  monacoStubPath = join(temp, "monaco-stub.mjs");
  writeFileSync(
    monacoStubPath,
    `
const models = new Map();
const commands = new Map();
const textModelService = {
  createModelReference(resource) {
    const model = models.get(resource.toString());
    if (!model) return Promise.reject(new Error("Model not found"));
    return Promise.resolve({ object: { textEditorModel: model, dispose() {} }, dispose() {} });
  },
};
export const Uri = {
  file: (p) => ({ scheme: "file", path: p, authority: "", query: "", fragment: "", toString: () => "file://" + p, toJSON: () => ({ scheme: "file", path: p }) }),
  from: (u) => {
    const s = (u.scheme || "file") + "://" + (u.authority || "") + (u.path || "");
    return { ...u, toString: () => s, toJSON: () => u };
  },
};
export const editor = {
  EditorOption: { readOnly: 1, cursorStyle: 2, lineNumbers: 3, tabSize: 4, insertSpaces: 5 },
  TextEditorCursorStyle: { Line: 1, Block: 2, Underline: 3, LineThin: 4, BlockOutline: 5, UnderlineThin: 6 },
  RenderLineNumbersType: { Off: 0, On: 1, Relative: 2, Interval: 3, Custom: 4 },
  EndOfLineSequence: { LF: 1, CRLF: 2 },
  registerCommand: (id, handler) => {
    commands.set(id, handler);
    return { dispose: () => commands.delete(id) };
  },
  __commands: commands,
  getModel: (uri) => models.get(uri.toString()),
  createModel: (value, language, uri) => {
    let text = value;
    let disposed = false;
    const model = {
      uri,
      getValue: () => text,
      setValue: (v) => { text = v; },
      getLanguageId: () => language,
      getVersionId: () => 1,
      getFullModelRange: () => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }),
      getOptions: () => ({ tabSize: 2, insertSpaces: true }),
      setEOL: () => {},
      pushEditOperations: (_s, edits) => { if (edits[0]) text = edits[0].text; },
      updateOptions: () => {},
      onDidChangeContent: () => ({ dispose: () => {} }),
      onWillDispose: () => ({ dispose: () => {} }),
      isDisposed: () => disposed,
      dispose: () => { disposed = true; models.delete(uri.toString()); },
    };
    models.set(uri.toString(), model);
    return model;
  },
  setModelLanguage: () => {},
};
export const languages = { registerHoverProvider: () => ({ dispose: () => {} }) };
export class Range {}
export const KeyMod = { CtrlCmd: 1 };
export const KeyCode = { KeyS: 1 };
export const StandaloneServices = {
  get: (token) => {
    if (token === "ITextModelService") return textModelService;
    if (token === "ILanguageFeaturesService") return { codeActionProvider: { onDidChange: () => ({ dispose: () => {} }) } };
    return {};
  },
};
export const ITextModelService = "ITextModelService";
export const ICommandService = "ICommandService";
export const ILanguageFeaturesService = "ILanguageFeaturesService";
export const score = () => 1;
export const getCodeLensModel = () => undefined;
export const InlayHintsFragments = {};
export const rename = () => undefined;
export const HierarchicalKind = class {};
export const getCodeActions = () => undefined;
export const CodeActionTriggerSource = {};
export const getLinks = () => undefined;
export const provideSuggestionItems = () => undefined;
export default { editor, languages, Range, Uri, KeyMod, KeyCode };
`,
  );
  modules = await createHarnessModules({
    aliases: [{ find: /^monaco-editor(?:\/.*)?$/, replacement: monacoStubPath }],
  });
  [
    di,
    fsMod,
    fsNode,
    fsSetups,
    mainThreadWorkspace,
    mainThreadLanguages,
    mainThreadEditor,
    workspaceNode,
    storage,
    configuration,
    vscodeConfig,
    vscodeTypes,
    monacoMod,
  ] = await Promise.all([
    modules.load<DiModule>("/packages/di/src/index.ts"),
    modules.load<FsModule>("/packages/fs/src/index.ts"),
    modules.load<FsNodeModule>("/packages/fs-node/src/index.ts"),
    modules.load<FsSetupsModule>("/packages/fs-node/src/setups.ts"),
    modules.load<MainThreadWorkspaceModule>("/packages/vscode-ext-host/src/main-thread/workspace.ts"),
    modules.load<MainThreadLanguagesModule>("/packages/vscode-ext-host/src/main-thread/languages.ts"),
    modules.load<MainThreadEditorModule>("/packages/vscode-ext-host/src/main-thread/editor.ts"),
    modules.load<WorkspaceNodeModule>("/packages/workspace-fs/src/index.ts"),
    modules.load<StorageModule>("/packages/ui-storage/src/storage.ts"),
    modules.load<ConfigModule>("/packages/config/src/ui/index.ts"),
    modules.load<VscodeConfigModule>("/packages/vscode-config/src/index.ts"),
    modules.load<VscodeTypesModule>("/packages/vscode-types/src/index.ts"),
    modules.load<any>(monacoStubPath),
  ]);
});

afterAll(async () => {
  if (temp) rmSync(temp, { recursive: true, force: true });
  await modules?.close();
});

describe("VS Code editor & git compat fixes", () => {
  it("#1319: opens, edits, and saves untitled: documents (with path and language options)", async () => {
    const dir = join(temp, "untitled-repo");
    mkdirSync(dir, { recursive: true });
    const rootScope = di.Scope.createRoot();
    rootScope.provide(di.createDescriptor(storage.UiStorageService));
    rootScope.provide(di.createDescriptor(configuration.UiConfigService));
    rootScope.provide(di.createDescriptor(fsMod.FsService));
    rootScope.provide(di.createDescriptor(fsNode.NodeFsService));
    rootScope.provide(di.createDescriptor(vscodeConfig.VscodeConfigService));
    rootScope.setup(() => fsSetups.useLocalOsFsProvider({ harnessId: "surface" }));
    await rootScope.ready();

    const osPath = fsMod.OsFsPath.create({ harnessId: "surface", path: dir });
    const fsService = rootScope.get(fsMod.FsService);
    const workspace = {
      activeRoots: { value: [osPath] },
      getRoot: (root: typeof osPath) => ({
        async readDir(relativePath: string) {
          const res = await fsService.readDir(relativePath ? root.join(relativePath) : root);
          return {
            entries: res.entries.map((entry) => ({
              ...entry,
              path: root.join(entry.relativePath),
            })),
          };
        },
        refreshDir() {},
      }),
    };

    const { UiEditorService } = await modules.load<
      typeof import("../../packages/ui-editor/src/index.ts")
    >("/packages/ui-editor/src/index.ts");
    const { VscodeWorkspaceCompatService } = await modules.load<
      typeof import("../../packages/vscode-workspace-compat/src/index.ts")
    >("/packages/vscode-workspace-compat/src/index.ts");
    const { UiWorkspaceManagerService } = await modules.load<
      typeof import("../../packages/ui-workspace/src/index.ts")
    >("/packages/ui-workspace/src/index.ts");

    const editorScope = rootScope.createChild({ id: "untitled-compat" });
    class MockWorkspaceManager extends UiWorkspaceManagerService {
      constructor() {
        return Object.assign(Object.create(UiWorkspaceManagerService.prototype), {
          activeRoots: { value: [osPath] },
          getRoot: (root: typeof osPath) => workspace.getRoot(root),
        });
      }
    }
    editorScope.provide([UiWorkspaceManagerService, MockWorkspaceManager]);
    editorScope.provide(di.createDescriptor(UiEditorService));
    editorScope.provide(di.createDescriptor(VscodeWorkspaceCompatService));
    await editorScope.ready();

    const compat = editorScope.get(VscodeWorkspaceCompatService);
    const config = rootScope.get(vscodeConfig.VscodeConfigService);
    const handleMain = mainThreadWorkspace.createMainThreadWorkspace(
      workspace as never,
      config,
      compat as never,
    );

    const extRoot = join(temp, "untitled-exts");
    const extDir = join(extRoot, "untitled-fixture");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        name: "untitled-fixture",
        publisher: "test",
        version: "0.0.1",
        engines: { vscode: "^1.90.0" },
        main: "./extension.js",
        activationEvents: ["onCommand:test.untitledGitignore", "onCommand:test.untitledMarkdown"],
      }),
    );
    writeFileSync(
      join(extDir, "extension.js"),
      `
const vscode = require("vscode");
exports.activate = (context) => {
  context.subscriptions.push(
    vscode.commands.registerCommand("test.untitledGitignore", async (ignorePath) => {
      const uri = vscode.Uri.file(ignorePath).with({ scheme: "untitled" });
      const doc = await vscode.workspace.openTextDocument(uri);
      const isUntitledBefore = doc.isUntitled;
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, new vscode.Position(0, 0), "untracked.txt\\n");
      const applied = await vscode.workspace.applyEdit(edit);
      const saved = await doc.save();
      return { isUntitled: isUntitledBefore, applied, saved, text: doc.getText() };
    }),
    vscode.commands.registerCommand("test.untitledMarkdown", async () => {
      const doc = await vscode.workspace.openTextDocument({ language: "markdown", content: "# Notes" });
      return {
        scheme: doc.uri.scheme,
        isUntitled: doc.isUntitled,
        languageId: doc.languageId,
        text: doc.getText(),
      };
    }),
  );
};
`,
    );

    const fixture = await createExtensionHostFixture();
    const host = fixture.service;
    const stopMain = host.onMainThreadCall(async (_sessionId, method, args, id) => {
      try {
        host.resolveMainCall(id, await handleMain(method, args));
      } catch (error) {
        host.resolveMainCall(id, undefined, String(error));
      }
    });

    const session = "untitled-session";
    const stopChange = compat.onDidChangeTextDocument((e) => {
      void host.executeCommand(session, "__ws.onDidChangeTextDocument", {
        document: e.document.toJSON(),
        contentChanges: e.contentChanges,
        reason: e.reason,
      });
    });
    try {
      await host.scanExtensions(extRoot);
      await host.startSession(session, [dir], { configuration: config.snapshot.value });
      const ignoreFile = join(dir, ".gitignore");
      const gitignoreResult = await host.executeCommand(
        session,
        "test.untitledGitignore",
        ignoreFile,
      );
      expect(gitignoreResult).toEqual({
        isUntitled: true,
        applied: true,
        saved: true,
        text: "untracked.txt\n",
      });
      expect(readFileSync(ignoreFile, "utf8")).toBe("untracked.txt\n");

      const mdResult = await host.executeCommand(session, "test.untitledMarkdown");
      expect(mdResult).toEqual({
        scheme: "untitled",
        isUntitled: true,
        languageId: "markdown",
        text: "# Notes",
      });
    } finally {
      stopChange.dispose();
      stopMain();
      await fixture.dispose(session);
      editorScope.dispose();
      rootScope.dispose();
    }
  });

  it("#1314: dispatches trusted hover command: links to owning host and blocks untrusted/disposed", async () => {
    const monaco = monacoMod;
    let registeredCommandId: string | undefined;
    let registeredHandler: ((accessor: unknown, ...args: unknown[]) => unknown) | undefined;
    const origRegisterCommand = monaco.editor.registerCommand;
    const disposeSpy = vi.fn();
    vi.spyOn(monaco.editor, "registerCommand").mockImplementation(((id: string, handler: any) => {
      registeredCommandId = id;
      registeredHandler = handler;
      return { dispose: disposeSpy };
    }) as typeof origRegisterCommand);

    let capturedProvider: any;
    const languagesMock = {
      registerHoverProvider: (_selector: unknown, provider: any) => {
        capturedProvider = provider;
        return { dispose: vi.fn() };
      },
    };
    const executed: Array<{ sessionId: string; command: string; args: unknown[] }> = [];
    let unmountFn: (() => void) | undefined;
    const handler = mainThreadLanguages.createMainThreadLanguages(
      languagesMock as never,
      async (sessionId, command, args) => {
        if (command.startsWith("__lang.provide.")) {
          return {
            contents: [
              {
                value: '[Run](command:npm.runScriptFromHover?%5B%22build%22%5D) [Bad](command:npm.evil)',
                isTrusted: { enabledCommands: ["npm.runScriptFromHover"] },
              },
              {
                value: '[Untrusted](command:npm.runScriptFromHover?%5B%22x%22%5D)',
                isTrusted: false,
              },
            ],
          };
        }
        executed.push({ sessionId, command, args });
        return "ok";
      },
      (register) => {
        unmountFn = register();
        return () => unmountFn?.();
      },
    );

    try {
      handler("owner-session-1", "languages.registerProvider", [
        "hover",
        "h-1",
        "json",
        undefined,
        ["provideHover"],
      ]);

      expect(registeredCommandId).toBe("__harness.hover.owner-session-1.h-1");
      const hover = await capturedProvider.provideHover({} as never, {} as never, {} as never);
      const trustedMd = hover.contents[0];
      const untrustedMd = hover.contents[1];

      expect(trustedMd.value).toContain(`command:${registeredCommandId}?`);
      expect(trustedMd.value).toContain("[Bad](command:npm.evil)");
      expect(trustedMd.isTrusted).toEqual({ enabledCommands: [registeredCommandId] });
      expect(untrustedMd.value).toBe('[Untrusted](command:npm.runScriptFromHover?%5B%22x%22%5D)');

      const match = trustedMd.value.match(/command:[^?]+\?([^)]+)\)/);
      const tokenArg = JSON.parse(decodeURIComponent(match![1]!))[0];
      await registeredHandler!({}, tokenArg);

      expect(executed).toEqual([
        { sessionId: "owner-session-1", command: "npm.runScriptFromHover", args: ["build"] },
      ]);

      unmountFn?.();
      expect(disposeSpy).toHaveBeenCalledTimes(1);
      await registeredHandler!({}, tokenArg);
      expect(executed).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("#1309: serializes TextEditor.diffInformation with line changes", async () => {
    const { VscodeTextEditor } = await modules.load<
      typeof import("../../packages/vscode-window-compat/src/index.ts")
    >("/packages/vscode-window-compat/src/index.ts");
    const doc = new vscodeTypes.TextDocumentData({
      uri: vscodeTypes.Uri.file("/repo/modified.ts").toJSON(),
      text: "line1\nline2\nline3\n",
      languageId: "typescript",
      version: 2,
      eol: 1,
      isDirty: true,
    });
    const fakeMonacoEditor = {
      getId: () => "ed-1",
      getModel: () => undefined,
      getOption: () => 1,
      getSelections: () => [],
      getVisibleRanges: () => [],
    } as never;
    const editor = new VscodeTextEditor(doc, fakeMonacoEditor);
    expect(editor.diffInformation).toBeUndefined();

    const originalUri = vscodeTypes.Uri.file("/repo/original.ts");
    editor.setDiffSource({
      original: originalUri,
      diffEditor: {
        getLineChanges: () => [
          {
            originalStartLineNumber: 1,
            originalEndLineNumber: 0,
            modifiedStartLineNumber: 2,
            modifiedEndLineNumber: 2,
          },
          {
            originalStartLineNumber: 4,
            originalEndLineNumber: 5,
            modifiedStartLineNumber: 5,
            modifiedEndLineNumber: 0,
          },
        ],
      } as never,
    });

    const serialized = mainThreadEditor.serializeEditor(editor);
    expect(serialized.diffInformation).toEqual([
      {
        documentVersion: 2,
        original: originalUri.toJSON(),
        modified: doc.uri.toJSON(),
        changes: [
          {
            original: { startLineNumber: 2, endLineNumberExclusive: 2 },
            modified: { startLineNumber: 2, endLineNumberExclusive: 3 },
            kind: 1,
          },
          {
            original: { startLineNumber: 4, endLineNumberExclusive: 6 },
            modified: { startLineNumber: 6, endLineNumberExclusive: 6 },
            kind: 2,
          },
        ],
        isStale: false,
      },
    ]);
  });

  it("#1272: vscode.diff resolves git: and merge-conflict.conflict-diff: virtual URIs", async () => {
    const dir = join(temp, "virtual-diff-repo");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.txt"), "working\n");

    const extRoot = join(temp, "virtual-diff-exts");
    const extDir = join(extRoot, "virtual-diff-fixture");
    mkdirSync(extDir, { recursive: true });
    writeFileSync(
      join(extDir, "package.json"),
      JSON.stringify({
        name: "virtual-diff-fixture",
        publisher: "test",
        version: "0.0.1",
        engines: { vscode: "^1.90.0" },
        main: "./extension.js",
        activationEvents: ["onCommand:test.runVirtualDiff"],
      }),
    );
    writeFileSync(
      join(extDir, "extension.js"),
      `
const vscode = require("vscode");
exports.activate = (context) => {
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("git", {
      provideTextDocumentContent(uri) {
        return "git-content:" + uri.query;
      },
    }),
    vscode.workspace.registerTextDocumentContentProvider("merge-conflict.conflict-diff", {
      provideTextDocumentContent(uri) {
        return "conflict:" + uri.query;
      },
    }),
    vscode.commands.registerCommand("test.runVirtualDiff", async (filePath) => {
      const gitUri = vscode.Uri.file(filePath).with({ scheme: "git", query: "HEAD" });
      const fileUri = vscode.Uri.file(filePath);
      await vscode.commands.executeCommand("vscode.diff", gitUri, fileUri, "Git Diff");

      const leftMerge = vscode.Uri.parse("merge-conflict.conflict-diff:/a.txt?current");
      const rightMerge = vscode.Uri.parse("merge-conflict.conflict-diff:/a.txt?incoming");
      await vscode.commands.executeCommand("vscode.diff", leftMerge, rightMerge, "Merge Diff");
      return true;
    }),
  );
};
`,
    );

    const fixture = await createExtensionHostFixture();
    const host = fixture.service;
    const virtualDiffCalls: unknown[][] = [];
    const stopMain = host.onMainThreadCall(async (_sessionId, method, args, id) => {
      if (method === "window.showVirtualDiff") {
        virtualDiffCalls.push(args);
        host.resolveMainCall(id);
        return;
      }
      if (method === "workspace.resolveDocumentLanguage") {
        host.resolveMainCall(id, "plaintext");
        return;
      }
      host.resolveMainCall(id);
    });

    const session = "vdiff-session";
    try {
      await host.scanExtensions(extRoot);
      await host.startSession(session, [dir]);
      const ok = await host.executeCommand(session, "test.runVirtualDiff", join(dir, "a.txt"));
      expect(ok).toBe(true);
      expect(virtualDiffCalls).toHaveLength(2);
      expect((virtualDiffCalls[0]![0] as { kind: string; snapshot: { text: string } }).kind).toBe("virtual");
      expect((virtualDiffCalls[0]![0] as { snapshot: { text: string } }).snapshot.text).toBe("git-content:HEAD");
      expect((virtualDiffCalls[0]![1] as { kind: string }).kind).toBe("file");
      expect((virtualDiffCalls[1]![0] as { kind: string; snapshot: { text: string } }).snapshot.text).toBe("conflict:current");
      expect((virtualDiffCalls[1]![1] as { kind: string; snapshot: { text: string } }).snapshot.text).toBe("conflict:incoming");
    } finally {
      stopMain();
      await fixture.dispose(session);
    }
  });

  it("#1322: UiEditorService.acquireModelReference leases unopened and dirty open models with refcounting", async () => {
    const dir = join(temp, "peek-lease-repo");
    const otherDir = join(temp, "peek-other-repo");
    mkdirSync(dir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(join(dir, "lib.ts"), "export const message = 'from-disk';\n");
    writeFileSync(join(dir, "dirty.ts"), "export const x = 1;\n");
    writeFileSync(join(otherDir, "outside.ts"), "export const out = true;\n");

    const monaco = monacoMod;
    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(storage.UiStorageService));
    scope.provide(di.createDescriptor(configuration.UiConfigService));
    scope.provide(di.createDescriptor(fsMod.FsService));
    scope.provide(di.createDescriptor(fsNode.NodeFsService));
    scope.setup(() => fsSetups.useLocalOsFsProvider({ harnessId: "surface" }));
    await scope.ready();

    const rootPath = fsMod.OsFsPath.create({ harnessId: "surface", path: dir });
    const outsidePath = fsMod.OsFsPath.create({ harnessId: "surface", path: join(otherDir, "outside.ts") });

    const { UiEditorService } = await modules.load<
      typeof import("../../packages/ui-editor/src/index.ts")
    >("/packages/ui-editor/src/index.ts");
    const editorScope = scope.createChild({ id: "peek-editor" });
    editorScope.provide(di.createDescriptor(UiEditorService));
    await editorScope.ready();
    const editorService = editorScope.get(UiEditorService);
    editorScope.run(() => editorService.useScopePredicate((p) => p.isWithin(rootPath)));

    try {
      await expect(editorService.acquireModelReference(outsidePath, monaco)).rejects.toThrow("Model not found");

      const libPath = rootPath.join("lib.ts");
      const libUri = monaco.Uri.file(join(dir, "lib.ts"));
      const [lease1, lease2] = await Promise.all([
        editorService.acquireModelReference(libPath, monaco, libUri),
        editorService.acquireModelReference(libPath, monaco, libUri),
      ]);
      expect(lease1.model).toBe(lease2.model);
      expect(lease1.model.getValue()).toBe("export const message = 'from-disk';\n");
      lease1.dispose();
      expect(lease2.model.isDisposed()).toBe(false);
      lease2.dispose();
      expect(lease2.model.isDisposed()).toBe(true);

      const dirtyPath = rootPath.join("dirty.ts");
      await editorService.openDocument(dirtyPath);
      editorService.updateContent(dirtyPath, "export const x = 999;\n");
      const dirtyLease = await editorService.acquireModelReference(dirtyPath, monaco);
      expect(dirtyLease.model.getValue()).toBe("export const x = 999;\n");
      editorService.closeDocument(dirtyPath);
      expect(dirtyLease.model.isDisposed()).toBe(false);
      dirtyLease.dispose();
      expect(dirtyLease.model.isDisposed()).toBe(true);
    } finally {
      editorScope.dispose();
      scope.dispose();
    }
  });
});
