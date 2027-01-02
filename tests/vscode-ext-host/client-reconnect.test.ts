import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type FsModule = typeof import("../../packages/fs/src/index.ts");
type VueModule = typeof import("vue");
type ClientModule = typeof import("../../packages/vscode-ext-host/src/client.ts");
type GatewayUiModule = typeof import("../../packages/gateway/src/ui/index.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StateSyncModule = typeof import("../../packages/state-sync/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type SessionDigestModule = typeof import("../../packages/session-digest/src/ui.ts");
type SessionManagerModule = typeof import("../../packages/session-manager/src/ui/index.ts");
type WorkspaceModule = typeof import("../../packages/ui-workspace/src/index.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type ThemeModule = typeof import("../../packages/ui-theme/src/index.ts");
type SecondarySidebarModule = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
type VscodeConfigModule = typeof import("../../packages/vscode-config/src/index.ts");
type NotificationsModule = typeof import("../../packages/ui-notifications/src/index.ts");
type CommandsModule = typeof import("../../packages/ui-commands/src/index.ts");
type WebviewModule = typeof import("../../packages/ui-webview/src/index.ts");
type PanelModule = typeof import("../../packages/ui-panel/src/index.ts");
type BreakpointsModule = typeof import("../../packages/ui-breakpoints/src/index.ts");
type OutputModule = typeof import("../../packages/ui-output/src/index.ts");
type QuickInputModule = typeof import("../../packages/ui-quick-input/src/index.ts");
type FilePickerModule = typeof import("../../packages/ui-file-picker/src/index.ts");
type StatusBarModule = typeof import("../../packages/ui-status-bar/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");
type TerminalUiModule = typeof import("../../packages/terminal/src/ui/index.ts");
type WindowCompatModule = typeof import("../../packages/vscode-window-compat/src/index.ts");
type LanguagesCompatModule = typeof import("../../packages/vscode-languages-compat/src/index.ts");
type WorkspaceCompatModule = typeof import("../../packages/vscode-workspace-compat/src/index.ts");
type EnvCompatModule = typeof import("../../packages/vscode-env-compat/src/index.ts");

let stubDir: string;
let harness: HarnessModules;
let di: DiModule;
let fsMod: FsModule;
let vue: VueModule;
let clientMod: ClientModule;
let gatewayUi: GatewayUiModule;
let rpcMod: RpcModule;
let stateSyncMod: StateSyncModule;
let streamMod: StreamModule;
let transportMod: TransportModule;
let digestMod: SessionDigestModule;
let sessionMgrMod: SessionManagerModule;
let workspaceMod: WorkspaceModule;
let tabsMod: TabsModule;
let themeMod: ThemeModule;
let secondarySidebarMod: SecondarySidebarModule;
let vscodeConfigMod: VscodeConfigModule;
let notificationsMod: NotificationsModule;
let commandsMod: CommandsModule;
let webviewMod: WebviewModule;
let panelMod: PanelModule;
let breakpointsMod: BreakpointsModule;
let outputMod: OutputModule;
let quickInputMod: QuickInputModule;
let filePickerMod: FilePickerModule;
let statusBarMod: StatusBarModule;
let storageMod: StorageModule;
let terminalUiMod: TerminalUiModule;
let windowCompatMod: WindowCompatModule;
let languagesCompatMod: LanguagesCompatModule;
let workspaceCompatMod: WorkspaceCompatModule;
let envCompatMod: EnvCompatModule;

beforeAll(async () => {
  stubDir = mkdtempSync(join(tmpdir(), "vscode-ext-host-monaco-stub-"));
  const monacoStub = join(stubDir, "monaco-stub.mjs");
  writeFileSync(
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
    vue,
    clientMod,
    gatewayUi,
    rpcMod,
    stateSyncMod,
    streamMod,
    transportMod,
    digestMod,
    sessionMgrMod,
    workspaceMod,
    tabsMod,
    themeMod,
    secondarySidebarMod,
    vscodeConfigMod,
    notificationsMod,
    commandsMod,
    webviewMod,
    panelMod,
    breakpointsMod,
    outputMod,
    quickInputMod,
    filePickerMod,
    statusBarMod,
    storageMod,
    terminalUiMod,
    windowCompatMod,
    languagesCompatMod,
    workspaceCompatMod,
    envCompatMod,
  ] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<FsModule>("/packages/fs/src/index.ts"),
    harness.load<VueModule>("/apps/web/src/reactivity.ts"),
    harness.load<ClientModule>("/packages/vscode-ext-host/src/client.ts"),
    harness.load<GatewayUiModule>("/packages/gateway/src/ui/index.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StateSyncModule>("/packages/state-sync/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<SessionDigestModule>("/packages/session-digest/src/ui.ts"),
    harness.load<SessionManagerModule>("/packages/session-manager/src/ui/index.ts"),
    harness.load<WorkspaceModule>("/packages/ui-workspace/src/index.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<ThemeModule>("/packages/ui-theme/src/index.ts"),
    harness.load<SecondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
    harness.load<VscodeConfigModule>("/packages/vscode-config/src/index.ts"),
    harness.load<NotificationsModule>("/packages/ui-notifications/src/index.ts"),
    harness.load<CommandsModule>("/packages/ui-commands/src/index.ts"),
    harness.load<WebviewModule>("/packages/ui-webview/src/index.ts"),
    harness.load<PanelModule>("/packages/ui-panel/src/index.ts"),
    harness.load<BreakpointsModule>("/packages/ui-breakpoints/src/index.ts"),
    harness.load<OutputModule>("/packages/ui-output/src/index.ts"),
    harness.load<QuickInputModule>("/packages/ui-quick-input/src/index.ts"),
    harness.load<FilePickerModule>("/packages/ui-file-picker/src/index.ts"),
    harness.load<StatusBarModule>("/packages/ui-status-bar/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
    harness.load<TerminalUiModule>("/packages/terminal/src/ui/index.ts"),
    harness.load<WindowCompatModule>("/packages/vscode-window-compat/src/index.ts"),
    harness.load<LanguagesCompatModule>("/packages/vscode-languages-compat/src/index.ts"),
    harness.load<WorkspaceCompatModule>("/packages/vscode-workspace-compat/src/index.ts"),
    harness.load<EnvCompatModule>("/packages/vscode-env-compat/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
  rmSync(stubDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExtensionHostClientService reconnect recovery", () => {
  it("suppresses timeout notification while disconnected and restarts workspace host on reconnect", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    vi.stubGlobal("location", { href: "http://harness.test/" });
    vi.stubGlobal("watchEffect", vue.watchEffect);

    const connected = vue.shallowRef(true);
    const notify = vi.fn();
    const startedSessions: string[] = [];
    const streamControllers: Array<{ fail: (error: Error) => void }> = [];
    const rootPath = fsMod.OsFsPath.create({
      harnessId: "h_local" as never,
      path: "/workspace",
    });

    const scope = di.Scope.createRoot();
    const disposable = { dispose: () => {} };
    const noopUnsub = () => {};

    const stub = <T extends abstract new (...args: never[]) => unknown>(Base: T, value: unknown) => {
      function Stub() {
        return value;
      }
      Stub.prototype = Object.create(Base.prototype);
      Object.setPrototypeOf(Stub, Base);
      return di.createDescriptor(Stub as unknown as new () => unknown);
    };

    scope.provideAll([
      [
        rpcMod.RpcClientService,
        stub(rpcMod.RpcClientService, {
          use: () => ({
            getContributions: async () => [],
            startSession: async (input: { sessionId: string }) => {
              startedSessions.push(input.sessionId);
            },
            stopSession: async () => {},
            activateByEvent: async () => {},
            executeCommand: async () => undefined,
          }),
        }),
      ],
      [
        streamMod.StreamClientService,
        stub(streamMod.StreamClientService, {
          use: () => ({
            events: async function* (_input: unknown, signal?: AbortSignal) {
              yield { ready: true };
              await new Promise<void>((_resolve, reject) => {
                streamControllers.push({ fail: reject });
                signal?.addEventListener("abort", () => reject(new Error("aborted")), {
                  once: true,
                });
              });
            },
          }),
        }),
      ],
      [
        stateSyncMod.StateSyncClientService,
        stub(stateSyncMod.StateSyncClientService, {
          use: () => ({ contributionsVersion: vue.shallowRef(undefined) }),
        }),
      ],
      [
        transportMod.TransportClient,
        stub(transportMod.TransportClient, { resourceUrl: () => undefined }),
      ],
      [
        sessionMgrMod.UiSessionManagerService,
        stub(sessionMgrMod.UiSessionManagerService, { current: vue.shallowRef(undefined) }),
      ],
      [
        digestMod.UiSessionDigestService,
        stub(digestMod.UiSessionDigestService, { workspaceId: () => undefined }),
      ],
      [
        workspaceMod.UiWorkspaceManagerService,
        stub(workspaceMod.UiWorkspaceManagerService, {
          currentWorkspace: vue.shallowRef({ id: "ws-1" }),
          activeRoots: vue.shallowRef([rootPath]),
          getRoot: () => ({ onFileChange: () => noopUnsub }),
        }),
      ],
      [
        gatewayUi.UiGatewayService,
        stub(gatewayUi.UiGatewayService, {
          connected,
          defaultHarnessId: vue.shallowRef("h_local"),
        }),
      ],
      [
        tabsMod.UiTabsService,
        stub(tabsMod.UiTabsService, { groups: vue.shallowRef([]), tabs: new Map(), close: () => {} }),
      ],
      [
        themeMod.UiThemeService,
        stub(themeMod.UiThemeService, { theme: vue.shallowRef("dark"), setKind: () => {} }),
      ],
      [
        secondarySidebarMod.UiSecondarySidebarService,
        stub(secondarySidebarMod.UiSecondarySidebarService, {
          views: vue.shallowRef([]),
          visible: vue.shallowRef(false),
          active: vue.shallowRef(undefined),
        }),
      ],
      [
        vscodeConfigMod.VscodeConfigService,
        stub(vscodeConfigMod.VscodeConfigService, {
          get: (_key: string, fallback: unknown) => fallback,
          snapshot: vue.shallowRef({}),
          forWorkspace: () => ({
            snapshot: vue.shallowRef({}),
            get: (_key: string, fallback: unknown) => fallback,
          }),
        }),
      ],
      [
        notificationsMod.UiNotificationService,
        stub(notificationsMod.UiNotificationService, { notify }),
      ],
      [
        commandsMod.UiCommandsService,
        stub(commandsMod.UiCommandsService, {
          useCommand: () => {},
          has: () => false,
          execute: async () => {},
        }),
      ],
      [
        webviewMod.UiWebviewService,
        stub(webviewMod.UiWebviewService, { onMessage: () => noopUnsub, panels: new Map() }),
      ],
      [
        panelMod.UiPanelService,
        stub(panelMod.UiPanelService, {}),
      ],
      [
        breakpointsMod.UiBreakpointsService,
        stub(breakpointsMod.UiBreakpointsService, { breakpoints: vue.shallowRef([]) }),
      ],
      [
        outputMod.UiOutputService,
        stub(outputMod.UiOutputService, {
          register: () => () => {},
          channel: () => ({ append: () => {}, clear: () => {}, dispose: () => {} }),
        }),
      ],
      [
        quickInputMod.UiQuickInputService,
        stub(quickInputMod.UiQuickInputService, {
          activeRequest: vue.shallowRef(undefined),
          showQuickPick: async () => undefined,
          showInputBox: async () => undefined,
          cancelActive: () => {},
        }),
      ],
      [
        filePickerMod.UiFilePickerService,
        stub(filePickerMod.UiFilePickerService, {}),
      ],
      [
        statusBarMod.UiStatusBarService,
        stub(statusBarMod.UiStatusBarService, {
          addItem: () => ({ dispose: () => {} }),
        }),
      ],
      [
        storageMod.UiStorageService,
        stub(storageMod.UiStorageService, {
          scope: () => ({
            use: () => ({ get: () => undefined, set: () => {}, remove: () => {} }),
          }),
          get: () => undefined,
          set: () => {},
          remove: () => {},
        }),
      ],
      [
        terminalUiMod.UiTerminalService,
        stub(terminalUiMod.UiTerminalService, {}),
      ],
      [
        windowCompatMod.VscodeWindowCompatService,
        stub(windowCompatMod.VscodeWindowCompatService, {
          activeTextEditor: vue.shallowRef(undefined),
          visibleTextEditors: vue.shallowRef([]),
          tabGroupsSnapshot: vue.shallowRef({ groups: [] }),
          windowState: vue.shallowRef({ active: true, focused: true }),
          onDidChangeActiveTextEditor: () => disposable,
          onDidChangeVisibleTextEditors: () => disposable,
          onDidChangeTextEditorSelection: () => disposable,
          onDidChangeTextEditorViewColumn: () => disposable,
          onDidChangeTextEditorOptions: () => disposable,
          onDidChangeTextEditorVisibleRanges: () => disposable,
          closeVirtualTextDocuments: () => {},
          createTextEditorDecorationType: () => disposable,
        }),
      ],
      [
        languagesCompatMod.VscodeLanguagesCompatService,
        stub(languagesCompatMod.VscodeLanguagesCompatService, {
          onDidChangeEditorDiagnostics: () => disposable,
          getEditorDiagnostics: () => [],
        }),
      ],
      [
        workspaceCompatMod.VscodeWorkspaceCompatService,
        stub(workspaceCompatMod.VscodeWorkspaceCompatService, {
          textDocuments: vue.shallowRef([]),
          workspaceFolders: vue.shallowRef([]),
          toUri: (path: { path: string }) => ({ toString: () => `file://${path.path}` }),
          onDidOpenTextDocument: () => disposable,
          onDidCloseTextDocument: () => disposable,
          onDidSaveTextDocument: () => disposable,
          onDidChangeTextDocument: () => disposable,
          onDidChangeWorkspaceFolders: () => disposable,
          registerSaveParticipant: () => noopUnsub,
        }),
      ],
      [
        envCompatMod.VscodeEnvCompatService,
        stub(envCompatMod.VscodeEnvCompatService, { language: "en" }),
      ],
      clientMod.ExtensionHostClientService,
    ]);

    try {
      const service = scope.get(clientMod.ExtensionHostClientService) as unknown as {
        active: { value?: { client: { id: string } } };
      };
      await vi.waitFor(() => expect(startedSessions).toHaveLength(1));
      const firstId = service.active.value?.client.id;
      expect(firstId).toBeDefined();

      // Simulate TransportDisconnectedError even before gateway.connected flips to false.
      streamControllers[0]!.fail(
        new transportMod.TransportDisconnectedError("WebSocket connection timed out"),
      );
      connected.value = false;
      await vi.waitFor(() => expect(service.active.value).toBeUndefined());
      expect(notify).not.toHaveBeenCalled();

      // Simulate WebSocket reconnect: ExtensionHostClientService restarts the workspace host.
      connected.value = true;
      await vi.waitFor(() => expect(startedSessions).toHaveLength(2));
      expect(service.active.value?.client.id).toBeDefined();
      expect(service.active.value?.client.id).not.toBe(firstId);

      // Stream error while connected is still reported.
      streamControllers[1]!.fail(new Error("Unexpected extension host stream failure"));
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith(
          "Extension host: Unexpected extension host stream failure",
          { severity: "error" },
        ),
      );
    } finally {
      scope.dispose();
    }
  });
});
