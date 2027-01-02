import { inject, optionalInject } from "@harness/di";
import { TransportDisconnectedError } from "@harness/transport";
import { FsError, FsNotFoundError, FsService, OsFsPath, type FsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { StatusBarUpdate } from "./vscode/status-bar.ts";
import type { TreeExpansionChange } from "./main-thread/tree.ts";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { UiCommandsService } from "@harness/ui-commands";
import { UiBreakpointsService, type FileBreakpoint } from "@harness/ui-breakpoints";
import {
  VscodeConfigService,
  type VscodeConfigTarget,
  type VscodeConfigView,
} from "@harness/vscode-config";
import type { ConfigurationSnapshot } from "@harness/config/configuration";
import {
  UiFilePickerService,
  type FilePickerDialogOptions,
  type FilePickerOpenOptions,
} from "@harness/ui-file-picker";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiOutputService } from "@harness/ui-output";
import {
  UiQuickInputService,
  type InputBoxOptions,
  type InputValidation,
  type QuickInputRequest,
  type QuickPickItem,
  type QuickPickOptions,
} from "@harness/ui-quick-input";
import { UiStatusBarService, type StatusBarItem } from "@harness/ui-status-bar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTerminalService } from "@harness/terminal/ui";
import { UiWebviewService, WebviewTabDescriptor } from "@harness/ui-webview";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiTabsService, type TabInstance } from "@harness/ui-tabs";
import { UiPanelService } from "@harness/ui-panel";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import {
  Uri,
  VscodeWorkspaceCompatService,
  uriToOsFsPath,
} from "@harness/vscode-workspace-compat";
import { FileSystemError, type UriComponents } from "@harness/vscode-types";
import { editor as monacoEditor } from "monaco-editor";
import {
  effectScope,
  onScopeDispose,
  reactive,
  shallowRef,
  toRaw,
  watch,
  watchEffect,
  type EffectScope,
  type Ref,
} from "vue";
import { createMainThreadAuthentication } from "./main-thread/authentication.ts";
import { createMainThreadChatInputNotifications } from "./main-thread/chat-input.ts";
import { createMainThreadChatStatus } from "./main-thread/chat-status.ts";
import { createMainThreadComments } from "./main-thread/comments.ts";
import { createMainThreadEditor, serializeEditor } from "./main-thread/editor.ts";
import { createMainThreadOutput } from "./main-thread/output.ts";
import { createMainThreadDebug, type WorkerFileBreakpoint } from "./main-thread/debug.ts";
import { createMainThreadCommands } from "./main-thread/commands.ts";
import { createMainThreadFileDecorations } from "./main-thread/file-decorations.ts";
import { createMainThreadLanguages } from "./main-thread/languages.ts";
import { createMainThreadScm } from "./main-thread/scm.ts";
import { createMainThreadMemento } from "./main-thread/memento.ts";
import { createMainThreadProgress, type ProgressEntry } from "./main-thread/progress.ts";
import { createMainThreadQuickPick } from "./main-thread/quick-pick.ts";
import { createMainThreadInputBox } from "./main-thread/input-box.ts";
import { createMainThreadTasks } from "./main-thread/tasks.ts";
import { createMainThreadTerminal } from "./main-thread/terminal.ts";
import { createMainThreadTree } from "./main-thread/tree.ts";
import type { TreeRevealRequest } from "./tree-reveal.ts";
import { createMainThreadWebview } from "./main-thread/webview.ts";
import { createMainThreadWorkspace } from "./main-thread/workspace.ts";
import { encodeExtHostError } from "./wire-error.ts";
import { ExtHostRpcContract, ExtHostStreamContract } from "./rpc.ts";
import { ForegroundRegistrations } from "./foreground.ts";
import { nativeTerminalPrefix } from "./terminal-link-types.ts";
import type { TreeCheckboxChange } from "./tree-checkbox.ts";
import type { ShowMessageArgs } from "./vscode/messages.ts";
import type { ContributedViewContainer } from "./view-contributions.ts";
import type { TerminalProfileContribution } from "./client-contributions.ts";
import { isWorkspaceFileScheme } from "./workspace-uri.ts";

type WorkerFileDialogOptions = FilePickerOpenOptions & {
  readonly defaultUri?: UriComponents;
  readonly defaultUriIsDirectory?: boolean;
};

function requiresForeground(method: string, args: unknown[]): boolean {
  if (method === "commands.execute") return args[0] !== "setContext";
  if (method === "comments.reveal") return true;
  if (method === "languages.setTextDocumentLanguage")
    return isWorkspaceFileScheme((args[0] as UriComponents).scheme) || args[2] !== undefined;
  if (
    method === "workspace.applyEdit" ||
    method === "workspace.saveTextDocument" ||
    method === "workspace.save" ||
    method === "workspace.saveAll" ||
    method === "workspace.updateConfig"
  )
    return true;
  if (method.startsWith("editor.") || method.startsWith("env.")) return true;
  if (
    method.startsWith("terminal.") &&
    typeof args[0] === "string" &&
    args[0].startsWith(nativeTerminalPrefix)
  ) return true;
  if (method === "auth.getSession") return !(args[2] as { silent?: boolean } | undefined)?.silent;
  return [
    "languages.executeCompletionItemProvider",
    "languages.executeDefinitionProvider",
    "languages.executeDocumentSymbolProvider",
    "languages.executeCodeActionProvider",
    "languages.executeSignatureHelpProvider",
    "languages.executeInlayHintProvider",
    "languages.executeDocumentColorProvider",
    "languages.executeColorPresentationProvider",
    "languages.prepareRename",
    "languages.executeRenameProvider",
    "languages.executeLinkProvider",
    "languages.executeSelectionRangeProvider",
    "languages.executeCodeLensProvider",
    "window.showTextDocument",
    "window.showVirtualTextDocument",
    "window.showVirtualDiff",
    "window.showWebviewView",
    "window.closeTabs",
    "window.closeTabGroups",
    "window.showQuickPick",
    "window.showLiveQuickPick",
    "window.showLiveInputBox",
    "window.showInputBox",
    "window.showOpenDialog",
    "window.showSaveDialog",
    "window.showMessage",
    "languages.provideSemanticTokens",
    "terminal.create",
    "tasks.execute",
    "debug.runInTerminal",
    "languages.executeFormattingProvider",
  ].includes(method);
}

interface WebviewViewRegistration {
  readonly options?: { retainContextWhenHidden?: boolean };
  panelId?: string;
  state?: unknown;
}

export class WorkspaceExtensionHostClient {
  private readonly foregroundState = shallowRef(false);
  private readonly rpc = inject(RpcClientService).use(ExtHostRpcContract);
  private readonly stream = inject(StreamClientService).use(ExtHostStreamContract);
  private readonly workspace = inject(UiWorkspaceManagerService);
  private readonly fs = optionalInject(FsService);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly tabs = inject(UiTabsService);
  private readonly secondarySidebar = inject(UiSecondarySidebarService);
  private readonly bottomPanel = inject(UiPanelService);
  private readonly pageCommands = inject(UiCommandsService);
  private readonly registrations = new ForegroundRegistrations((error) => this.report(error));
  private readonly commands: Pick<UiCommandsService, "useCommand" | "execute" | "has"> = {
    useCommand: (id, handler, meta) => {
      onScopeDispose(this.registrations.use(() => this.pageCommands.useCommand(id, handler, meta)));
    },
    execute: <T>(id: string, ...args: unknown[]) => this.pageCommands.execute<T>(id, ...args),
    has: (id) => this.pageCommands.has(id),
  };
  private readonly config = inject(VscodeConfigService);
  private readonly configView: VscodeConfigView;
  private readonly breakpointStore = inject(UiBreakpointsService);
  private configurationRevision = 0;
  private readonly notifications = inject(UiNotificationService);
  private foregroundLifetime = new AbortController();
  private readonly statusBar = inject(UiStatusBarService);
  private readonly outputService = inject(UiOutputService);
  private readonly quickInput = inject(UiQuickInputService);
  private readonly filePicker = inject(UiFilePickerService);
  private fileDialog?: AbortController;
  private readonly storage = inject(UiStorageService);
  private readonly terminal = inject(UiTerminalService);
  private readonly webviewStore = inject(UiWebviewService);
  private readonly languages = inject(VscodeLanguagesCompatService);
  private readonly windowCompat = inject(VscodeWindowCompatService);
  private readonly workspaceCompat = inject(VscodeWorkspaceCompatService);
  private readonly envCompat = inject(VscodeEnvCompatService);

  private readonly commandScopes = new Map<string, EffectScope>();
  private readonly mainCommands = createMainThreadCommands(
    this.commands,
    (id, args) => {
      const editor = this.windowCompat.activeTextEditor.value;
      if (!this.foreground || !editor) return;
      if (id === "editor.action.triggerSuggest" && !editor.isFocused) return;
      return editor.runAction(id, args);
    },
    (uri) => this.workspaceCompat.resolveOsFsPath(uri),
  );
  private readonly chatInput = createMainThreadChatInputNotifications((sessionId, command, args) =>
    this.rpc.executeCommand({ sessionId, command, args }),
  );
  readonly chatInputNotifications = this.chatInput.notifications;
  private readonly chatStatus = createMainThreadChatStatus();
  readonly chatStatusItems = this.chatStatus.items;
  readonly commandContexts = this.mainCommands.contexts;
  readonly comments = createMainThreadComments(
    this.windowCompat,
    (sessionId, command, args) => this.rpc.executeCommand({ sessionId, command, args }),
    () => this.secondarySidebar.open("ext-comments"),
    this.commandContexts,
    () => this.foreground,
  );
  private readonly statusItems = new Map<string, { item: StatusBarItem; scope: EffectScope }>();
  private readonly output: ReturnType<typeof createMainThreadOutput>;
  private readonly editor = createMainThreadEditor(this.windowCompat, this.workspaceCompat);
  private readonly virtualDocuments = new Set<string>();
  private readonly webviewViews = new Map<string, WebviewViewRegistration>();
  private readonly handleWorkspace: ReturnType<typeof createMainThreadWorkspace>;
  private readonly handleBackgroundWorkspace: ReturnType<typeof createMainThreadWorkspace>;
  private readonly handleAuth = createMainThreadAuthentication(
    {
      showQuickPick: (items, options) =>
        this.foreground
          ? this.trackQuickInput(this.quickInput.showQuickPick(items, options))
          : Promise.resolve(undefined),
    },
    {
      executeCommand: (sessionId, command, args) =>
        this.rpc.executeCommand({ sessionId, command, args }),
    },
  );
  private readonly handleMemento = createMainThreadMemento(this.storage);
  private readonly scm = createMainThreadScm((command, args) => {
    void this.rpc.executeCommand({ sessionId: this.id, command, args });
  });
  readonly scmProviders = this.scm.providers;
  private readonly progress = createMainThreadProgress((id) => {
    void this.emit("__win.progress.cancel", id);
  });
  readonly progressEntries = this.progress.entries;
  private readonly handleLanguages = createMainThreadLanguages(
    this.languages,
    (sessionId, command, args, signal) =>
      this.rpc.executeCommand({ sessionId, command, args }, signal),
    (mount) => this.registrations.use(() => onScopeDispose(mount())),
  );
  private readonly webview = createMainThreadWebview(undefined, {
    show: (panel, column, preserveFocus) => {
      if (!this.foreground) return;
      const viewEntry = this.webviewViewByPanelId(panel.id);
      if (viewEntry) {
        const revealed = this.webviewStore.panels.has(panel.id);
        this.webviewStore.panels.set(panel.id, panel);
        if (revealed) this.openViewContainerForView(viewEntry[0]);
        return;
      }
      this.webviewStore.panels.set(panel.id, panel);
      this.lastShownWebviewTab = this.tabs.open(
        new WebviewTabDescriptor({ webviewId: panel.id, title: panel.title }),
        {
          preserveFocus,
          groupId: column && column > 0 ? this.tabs.groups.value[column - 1]?.id : undefined,
          split: column === -2 ? { direction: "right" } : undefined,
          keepMounted: panel.retainContextWhenHidden,
        },
      );
    },
    dispose: (id) => {
      if (!this.foreground) return;
      if (this.webviewViewByPanelId(id)) this.webviewStore.panels.delete(id);
      else this.hideWebview(id);
    },
    title: (id, title) => {
      if (!this.foreground || this.webviewViewByPanelId(id)) return;
      for (const tab of this.tabs.tabs.values())
        if (tab.descriptor instanceof WebviewTabDescriptor && tab.descriptor.webviewId === id)
          tab.title = title;
    },
  });
  readonly webviewPanels = this.webview.panels;
  private lastShownWebviewTab: TabInstance | undefined;
  private readonly tree = createMainThreadTree((viewId) => {
    if (!this.foreground) return;
    const container = this.viewContainers.value.find((c) => c.views.some((v) => v.id === viewId));
    if (container) this.openViewContainer(container);
  });
  readonly treeViews = this.tree.views;
  private readonly fileDecorations = createMainThreadFileDecorations((sessionId, command, args) =>
    this.rpc.executeCommand({ sessionId, command, args }),
  );
  private readonly handleTerminal = createMainThreadTerminal(
    this.terminal,
    this.commands,
    (sessionId, command, args, signal) => this.rpc.executeCommand({ sessionId, command, args }, signal),
    (mount) => this.registrations.use(() => onScopeDispose(mount())),
  );
  private readonly handleTasks = createMainThreadTasks(
    this.terminal,
    this.commands,
    (command, args) => this.rpc.executeCommand({ sessionId: this.id, command, args }),
  );
  private readonly handleDebug = createMainThreadDebug(
    this.terminal,
    this.commands,
    (sessionId, command, args) => this.rpc.executeCommand({ sessionId, command, args }),
    (event) => {
      const upserts = [...event.added, ...event.changed]
        .map((value): FileBreakpoint | undefined => {
          const resolved = this.resolveWorkerBreakpointPath(value.path);
          return resolved ? { ...value, path: resolved } : undefined;
        })
        .filter((value): value is FileBreakpoint => value !== undefined);
      if (upserts.length) this.breakpointStore.upsert(upserts);
      const removedIds = event.removed
        .filter((value) => this.resolveWorkerBreakpointPath(value.path) !== undefined)
        .map((value) => value.id);
      if (removedIds.length) this.breakpointStore.remove(removedIds);
    },
  );

  get debugType(): string | undefined {
    return this.handleDebug.activeType.value;
  }

  private readonly controller = new AbortController();
  private started = false;
  private closing = false;
  private shutdown?: Promise<void>;
  private quickInputRequest?: { request: QuickInputRequest | null; id?: string };
  private readonly liveQuickPick = createMainThreadQuickPick(
    this.quickInput,
    (command, payload) => this.emit(command, payload),
  );
  private readonly liveInputBox = createMainThreadInputBox(
    this.quickInput,
    (command, payload) => this.emit(command, payload),
  );
  private readonly pendingEvents: [string, unknown][] = [];
  private readonly pendingActivations = new Set<string>();
  readonly topLevel: readonly OsFsPath[];
  private readonly viewContainers: Readonly<Ref<readonly ContributedViewContainer[]>>;
  private readonly onStop: () => void;
  private readonly onReady?: () => void;

  constructor(
    readonly id: string,
    private readonly workspaceKey: string,
    workspaceId: string,
    roots: readonly OsFsPath[],
    viewContainers: Readonly<Ref<readonly ContributedViewContainer[]>>,
    onStop: () => void,
    resolveConfigTarget?: (key: string, target: VscodeConfigTarget) => VscodeConfigTarget,
    onReady?: () => void,
  ) {
    this.topLevel = roots;
    this.viewContainers = viewContainers;
    this.onStop = onStop;
    this.onReady = onReady;
    const files = {
      activeRoots: { value: roots },
      fs: this.fs,
      defaultHarnessId: () => this.gateway?.defaultHarnessId.value,
      getRoot: (root: OsFsPath) => this.workspace.getRoot(root),
      resolveDocumentLanguage: (path: string, firstLine: string) =>
        this.workspaceCompat.resolveDocumentLanguage(path, firstLine),
      renamePath: (from: OsFsPath, to: OsFsPath) => this.workspaceCompat.renamePath(from, to),
      saveFileEditor: (uri: Uri) => this.windowCompat.saveFileEditor(uri),
      saveAllFileEditors: () => this.windowCompat.saveAllFileEditors(),
    };
    this.configView = roots[0] ? this.config.forWorkspace(roots[0]) : this.config;
    this.handleWorkspace = createMainThreadWorkspace(
      files,
      this.configView,
      this.workspaceCompat,
      () => this.configurationSnapshot(),
      resolveConfigTarget,
    );
    this.handleBackgroundWorkspace = createMainThreadWorkspace(
      files,
      this.configView,
      undefined,
      undefined,
      resolveConfigTarget,
    );
    watch(
      () => JSON.stringify(this.sourceBreakpoints()),
      () => this.emit("__debug.syncBreakpoints", this.sourceBreakpoints()),
    );
    this.commands.useCommand(
      "harness.notebook.preview",
      async () => {
        const document = this.windowCompat.activeTextEditor.value?.document;
        if (!document || !document.uri.path.toLowerCase().endsWith(".ipynb")) {
          this.notifications.notify("Open an .ipynb file to preview its saved outputs.");
          return;
        }
        await this.rpc.executeCommand({
          sessionId: this.id,
          command: "__notebooks.preview",
          args: [document.uri.toJSON()],
        });
      },
      { title: "Preview Saved Notebook Outputs", category: "Notebook" },
    );
    const workspace = this.workspace;
    this.output = createMainThreadOutput(
      this.outputService,
      {
        id,
        get label() {
          return workspace.getWorkspace(workspaceId)?.name ?? "Workspace";
        },
        detail: roots.map((root) => root.display).join(", "),
      },
      () => this.foreground,
      this.bottomPanel,
      this.tabs,
    );
  }

  private get foreground(): boolean {
    return this.foregroundState.value;
  }

  get isReady(): boolean {
    return this.started && !this.closing;
  }

  private trackQuickInput<T>(result: Promise<T>, id?: string): Promise<T> {
    const request = { request: this.quickInput.activeRequest.value, id };
    this.quickInputRequest = request;
    return result.finally(() => {
      if (this.quickInputRequest === request) this.quickInputRequest = undefined;
    });
  }

  async pickTerminalProfile(profiles: readonly TerminalProfileContribution[]): Promise<void> {
    if (!this.foreground || !this.isReady) return;
    const signal = this.foregroundLifetime.signal;
    const picked = await this.trackQuickInput(
      this.quickInput.showQuickPick(
        profiles.map((profile) => ({
          label: profile.title,
          description: profile.extensionId,
          profile,
        })),
        { title: "Select Terminal Profile" },
      ),
    );
    if (!picked || signal.aborted) return;
    try {
      const created = await this.rpc.executeCommand(
        {
          sessionId: this.id,
          command: "__term.createProfile",
          args: [picked.profile.extensionId, picked.profile.id],
        },
        signal,
      );
      if (created && !signal.aborted) this.bottomPanel.open("terminal");
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  ownsOsPath(path: OsFsPath): boolean {
    return this.topLevel.some((root) => path.isWithin(root));
  }

  private ownsPath(path: FsPath): boolean {
    return path instanceof OsFsPath && this.ownsOsPath(path);
  }

  private resolveWorkerBreakpointPath(rawPath: string): OsFsPath | undefined {
    const resolved = this.workspaceCompat.resolveOsFsPath(rawPath);
    if (resolved && this.ownsOsPath(resolved)) return resolved;
    for (const root of this.topLevel) {
      let candidate: OsFsPath;
      try {
        candidate = OsFsPath.create({
          harnessId: root.harnessId,
          ...(root.executorId !== undefined ? { executorId: root.executorId } : {}),
          path: rawPath,
        });
      } catch {
        continue;
      }
      if (candidate.isWithin(root)) return candidate;
    }
    return undefined;
  }

  ownsUri(uri: Uri): boolean {
    const resolved = uriToOsFsPath(uri, this.topLevel, this.gateway?.defaultHarnessId.value);
    return resolved !== undefined && this.ownsOsPath(resolved);
  }

  private async resolveFileDialogOptions<T extends WorkerFileDialogOptions>(
    raw: T,
  ): Promise<Omit<T, "defaultUri" | "defaultUriIsDirectory">> {
    const { defaultUri, defaultUriIsDirectory, ...rest } = raw;
    if (!defaultUri) return rest;
    const uri = Uri.from(defaultUri);
    if (!isWorkspaceFileScheme(uri.scheme)) {
      throw FileSystemError.Unavailable(`File dialogs cannot browse the ${uri.scheme} scheme`);
    }
    const defaultHarnessId = this.gateway?.defaultHarnessId.value;
    const targetPath = uriToOsFsPath(uri, this.topLevel, defaultHarnessId);
    if (!targetPath) return rest;
    let isDirectory = defaultUriIsDirectory;
    if (isDirectory === undefined && this.fs) {
      try {
        isDirectory = (await this.fs.stat(targetPath)).type === "directory";
      } catch (error) {
        if (error instanceof FsError && error.reason instanceof FsNotFoundError) {
          isDirectory = false;
        } else {
          throw error;
        }
      }
    }
    const initialPath = isDirectory ? targetPath.path : targetPath.join("..").path;
    const initialName = isDirectory ? undefined : targetPath.basename;
    const rpc =
      defaultHarnessId !== undefined && targetPath.harnessId !== defaultHarnessId
        ? this.gateway?.scope(targetPath.harnessId).get(RpcClientService)
        : undefined;
    return {
      ...rest,
      initialPath,
      ...(initialName !== undefined ? { initialName } : {}),
      ...(targetPath.executorId !== undefined ? { executorId: targetPath.executorId } : {}),
      ...(rpc ? { rpc } : {}),
    };
  }

  private sourceBreakpoints(): readonly WorkerFileBreakpoint[] {
    return this.breakpointStore.breakpoints.value
      .filter((value) => this.ownsPath(value.path))
      .map((value) => ({ ...value, path: value.path.display }));
  }

  setForeground(visible: boolean): void {
    if (visible === this.foreground) return;
    if (visible) this.foregroundLifetime = new AbortController();
    else {
      this.foregroundLifetime.abort();
      this.fileDecorations.clear();
    }

    this.foregroundState.value = visible;
    this.registrations.setVisible(visible);
    if (!visible) this.fileDialog?.abort();
    if (visible) {
      for (const panel of this.webviewPanels.values()) {
        this.webviewStore.panels.set(panel.id, panel);
        if (!this.webviewViewByPanelId(panel.id)) {
          this.tabs.open(new WebviewTabDescriptor({ webviewId: panel.id, title: panel.title }), {
            preserveFocus: true,
            keepMounted: panel.retainContextWhenHidden,
          });
        }
      }
      for (const id of this.webviewViews.keys()) {
        if (this.isViewContainerVisible(id))
          void this.resolveWebviewView(id).catch((error) => this.report(error));
      }
    } else {
      if (this.virtualDocuments.size) this.windowCompat.closeVirtualTextDocuments(this.id);
      if (this.quickInputRequest?.request === this.quickInput.activeRequest.value)
        this.quickInput.cancelActive();
      this.liveQuickPick.hide();
      this.liveInputBox.hide();
      this.emit("__win.syncEditors", { visible: [] });
      const groups = this.windowCompat.tabGroupsSnapshot.value.groups;
      const activeGroup = groups.find((group) => group.isActive) ?? groups[0];
      if (activeGroup) {
        this.emit("__win.syncTabGroups", {
          groups: [{ ...activeGroup, isActive: true, tabs: [] }],
        });
      }
      this.emit("__win.syncState", { active: false, focused: false });
      for (const id of this.webviewPanels.keys()) {
        this.hideWebview(id);
        this.emit(`__webview.state.${id}`, { active: false, visible: false });
      }
    }
  }

  private hideWebview(id: string): void {
    this.webviewStore.panels.delete(id);
    for (const tab of this.tabs.tabs.values())
      if (tab.descriptor instanceof WebviewTabDescriptor && tab.descriptor.webviewId === id)
        this.tabs.close(tab.tabId);
  }

  private async showFileDialog<T>(open: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.fileDialog?.abort();
    const controller = new AbortController();
    this.fileDialog = controller;
    try {
      return await open(controller.signal);
    } finally {
      if (this.fileDialog === controller) this.fileDialog = undefined;
    }
  }

  start(initialState: Record<string, unknown>, languages: Iterable<string>): void {
    void this.listen(initialState, languages);
  }

  private async ready(
    initialState: Record<string, unknown>,
    languages: Iterable<string>,
  ): Promise<void> {
    if (this.closing) return;
    await this.rpc.startSession({
      sessionId: this.id,
      workspaceRoots: this.topLevel.map((root) => this.workspaceCompat.toUri(root).toString()),
      initialState,
    });
    if (this.closing) return;
    this.started = true;
    this.onReady?.();
    for (const [command, payload] of this.pendingEvents.splice(0))
      await this.emit(command, payload);
    await this.emit("__debug.syncBreakpoints", this.sourceBreakpoints());
    this.activate("*");
    this.activate("onStartupFinished");
    for (const language of languages) this.pendingActivations.add(`onLanguage:${language}`);
    for (const event of this.pendingActivations) this.activate(event);
    this.pendingActivations.clear();
  }

  private async listen(
    initialState: Record<string, unknown>,
    languages: Iterable<string>,
  ): Promise<void> {
    try {
      for await (const event of this.stream.events(
        { sessionId: this.id },
        this.controller.signal,
      )) {
        if (this.controller.signal.aborted) break;
        if ("ready" in event) {
          void this.ready(initialState, languages).catch((error) => {
            this.report(error);
            if (!this.closing) this.onStop();
          });
        } else if ("batch" in event) {
          for (const [method, args] of event.batch) {
            void this.handleMainCall(event.sessionId, method, args).catch((error) =>
              this.report(error),
            );
          }
        } else {
          void this.dispatchMainCall(
            event.sessionId,
            event.requestId,
            event.method,
            event.args,
          ).catch((error) => this.report(error));
        }
      }
    } catch (error) {
      this.report(error);
    } finally {
      if (!this.closing) this.onStop();
    }
  }

  private report(error: unknown): void {
    if (!this.closing && this.foreground && !(error instanceof TransportDisconnectedError))
      this.notifications.notify(
        `Extension host: ${error instanceof Error ? error.message : String(error)}`,
        { severity: "error" },
      );
  }

  activate(event: string): void {
    if (this.closing) return;
    if (!this.started) {
      this.pendingActivations.add(event);
      return;
    }
    void this.rpc
      .activateByEvent({ sessionId: this.id, event })
      .catch((error) => this.report(error));
  }

  currentConfigurationSnapshot(): ConfigurationSnapshot {
    return this.configView.snapshot.value;
  }

  configurationSnapshot(
    snapshot = this.configView.snapshot.value,
  ): ConfigurationSnapshot & { revision: number } {
    return { ...snapshot, revision: ++this.configurationRevision };
  }

  emit(command: string, payload: unknown): Promise<unknown> | undefined {
    if (this.closing) return;
    if (!this.started) {
      this.pendingEvents.push([command, payload]);
      return;
    }
    return this.rpc
      .executeCommand({ sessionId: this.id, command, args: [payload] })
      .catch((error) => this.report(error));
  }

  close(stopWorker = true): Promise<void> {
    return (this.shutdown ??= this.disposeHost(stopWorker));
  }

  private async disposeHost(stopWorker: boolean): Promise<void> {
    this.closing = true;
    this.setForeground(false);
    try {
      if (stopWorker && this.started) await this.rpc.stopSession({ sessionId: this.id });
    } finally {
      this.controller.abort();
      await this.handleAuth("auth.unregisterSession", [], this.id);
      for (const scope of this.commandScopes.values()) scope.stop();
      for (const entry of this.statusItems.values()) entry.scope.stop();
      this.progress.dispose();
      this.output.dispose();
      this.editor.dispose();
      this.scm.dispose();
      this.comments.dispose();
      this.liveQuickPick.dispose();
      this.liveInputBox.dispose();
      this.handleLanguages.dispose();
      this.handleDebug.dispose();
      await this.handleTasks.reset();
      this.handleTasks.dispose();
      await this.handleTerminal.reset();
    }
  }

  postWebviewMessage(id: string, message: unknown): void {
    const sessionId = this.id;
    if (!this.foreground || !this.webviewPanels.has(id)) return;
    void this.rpc.executeCommand({
      sessionId,
      command: `__webview.message.${id}`,
      args: [message],
    });
  }

  cancelProgress(entry: ProgressEntry): void {
    if (this.foreground) this.progress.cancel(entry);
  }

  runChatInputAction(key: string, index: number): Promise<void> {
    return this.chatInput.invokeAction(key, index);
  }

  dismissChatInputNotification(key: string, automatic = false): Promise<void> {
    return this.chatInput.dismiss(key, automatic);
  }

  async openChatStatusLink(value: string): Promise<void> {
    const uri = Uri.parse(value);
    if (uri.scheme === "command") {
      const args: unknown = uri.query ? JSON.parse(decodeURIComponent(uri.query)) : [];
      if (!Array.isArray(args)) throw new TypeError("Command link arguments must be an array");
      await this.commands.execute(uri.path, ...args);
      return;
    }
    if (!["https", "http", "mailto"].includes(uri.scheme))
      throw new Error(`Unsupported status link: ${uri.scheme}`);
    await this.envCompat.openExternal(uri);
  }

  async getTreeChildren(viewId: string, elementId?: string): Promise<unknown[] | null> {
    const sessionId = this.id;
    const res = await this.rpc.executeCommand({
      sessionId,
      command: `__tree.getChildren.${viewId}`,
      args: elementId ? [elementId] : [],
    });
    return res === null || Array.isArray(res) ? res : [];
  }

  async setTreeCheckboxState(
    viewId: string,
    elementId: string,
    state: TreeCheckboxChange["state"],
  ): Promise<readonly TreeCheckboxChange[]> {
    const sessionId = this.id;
    const result = await this.rpc.executeCommand({
      sessionId,
      command: `__tree.checkbox.${viewId}`,
      args: [[{ id: elementId, state }]],
    });
    return Array.isArray(result) ? (result as TreeCheckboxChange[]) : [];
  }

  async setTreeSelection(viewId: string, elementIds: readonly string[]): Promise<boolean> {
    const accepted = await this.rpc.executeCommand({
      sessionId: this.id,
      command: `__tree.selection.${viewId}`,
      args: [elementIds],
    });
    return accepted === true;
  }

  async notifyTreeExpansion(
    viewId: string,
    changes: readonly TreeExpansionChange[],
  ): Promise<void> {
    if (!this.foreground || !this.tree.views.has(viewId)) return;
    await this.rpc.executeCommand({
      sessionId: this.id,
      command: `__tree.expansion.${viewId}`,
      args: [changes],
    });
  }

  readFileDecoration(uri: Uri, directory: boolean) {
    if (this.foreground) return this.fileDecorations.readDecoration(uri, directory);
  }

  getFileDecoration(uri: Uri) {
    return this.fileDecorations.getDecoration(uri);
  }

  async handleUri(uri: string): Promise<void> {
    await this.dispatchUri(Uri.parse(uri));
  }

  private async dispatchUri(uri: Uri): Promise<boolean> {
    if (!this.foreground || !this.isReady) return false;
    const signal = this.foregroundLifetime.signal;
    try {
      return (
        (await this.rpc.executeCommand(
          { sessionId: this.id, command: "__uri.dispatch", args: [uri.toJSON()] },
          signal,
        )) === true
      );
    } catch (error) {
      if (signal.aborted) return false;
      throw error;
    }
  }

  async openCustomEditor(
    viewType: string,
    uri: Uri,
    options?: { viewColumn?: number; preserveFocus?: boolean },
  ): Promise<TabInstance | undefined> {
    if (!this.foreground) return undefined;
    this.lastShownWebviewTab = undefined;
    await this.rpc.executeCommand({
      sessionId: this.id,
      command: "__customEditor.open",
      args: [uri.toJSON(), viewType, options],
    });
    return this.lastShownWebviewTab;
  }

  webviewViewContainerId(panelId: string): string | undefined {
    const viewEntry = this.webviewViewByPanelId(panelId);
    if (!viewEntry) return undefined;
    return this.viewContainers.value.find((c) => c.views.some((v) => v.id === viewEntry[0]))?.id;
  }

  private webviewViewByPanelId(panelId: string): [string, WebviewViewRegistration] | undefined {
    return [...this.webviewViews.entries()].find(([, view]) => view.panelId === panelId);
  }

  private viewContainerForView(viewId: string): ContributedViewContainer | undefined {
    return this.viewContainers.value.find((c) => c.views.some((v) => v.id === viewId));
  }

  private openViewContainer(container: ContributedViewContainer): void {
    (container.location === "below" ? this.bottomPanel : this.secondarySidebar).open(
      `ext-view-container:${container.id}`,
    );
  }

  private openViewContainerForView(viewId: string): void {
    const container = this.viewContainerForView(viewId);
    if (container) this.openViewContainer(container);
  }

  private isViewContainerVisible(viewId: string): boolean {
    const container = this.viewContainerForView(viewId);
    if (!container) return false;
    const panelId = `ext-view-container:${container.id}`;
    const region = container.location === "below" ? this.bottomPanel : this.secondarySidebar;
    const views = region.views.value;
    return (
      region.visible.value &&
      views.includes(panelId) &&
      (region.active.value ?? views[0]) === panelId
    );
  }

  closeWebviewFromWorkbench(id: string): void {
    const viewEntry = this.webviewViewByPanelId(id);
    if (viewEntry) {
      const [, registration] = viewEntry;
      registration.state = toRaw(this.webviewStore.panels.get(id)?.state);
      registration.panelId = undefined;
      this.webview.handle("webview.dispose", [id]);
    }
    this.emit(`__webview.dispose.${id}`, undefined);
  }

  async resolveWebviewView(viewId: string, reveal = false): Promise<void> {
    const registration = this.webviewViews.get(viewId);
    if (!this.foreground || !registration) return;
    if (reveal) this.openViewContainerForView(viewId);
    if (registration.panelId && this.webviewPanels.has(registration.panelId)) {
      if (reveal) this.webview.handle("webview.reveal", [registration.panelId]);
      return;
    }
    const panelId = `wv-${viewId}`;
    registration.panelId = panelId;
    this.webview.handle("webview.create", [
      panelId,
      viewId,
      viewId,
      undefined,
      registration.options,
    ]);
    const panel = this.webviewStore.panels.get(panelId);
    if (panel) panel.state = registration.state;
    try {
      await this.rpc.executeCommand({
        sessionId: this.id,
        command: `__webviewView.resolve.${viewId}`,
        args: [panelId, { state: registration.state, visible: this.isViewContainerVisible(viewId) }],
      });
    } catch (error) {
      if (this.webviewViews.get(viewId) === registration && registration.panelId === panelId) {
        registration.panelId = undefined;
        this.webview.handle("webview.dispose", [panelId]);
        throw error;
      }
    }
  }

  private async dispatchMainCall(
    sessionId: string,
    requestId: string,
    method: string,
    args: unknown[],
  ): Promise<void> {
    try {
      const result = await this.handleMainCall(sessionId, method, args);
      await this.rpc.resolveMainCall({ sessionId, requestId, result });
    } catch (error) {
      await this.rpc.resolveMainCall({
        sessionId,
        requestId,
        ...encodeExtHostError(error),
      });
    }
  }

  private async handleMainCall(
    sessionId: string,
    method: string,
    args: unknown[],
  ): Promise<unknown> {
    if (method === "languages.executeImplementationProvider" && !this.foreground) return undefined;
    if (!this.foreground && requiresForeground(method, args)) {
      throw new Error("This extension request requires its workspace to be active");
    }
    if (method.startsWith("chatInput.") && this.chatInput.handle(sessionId, method, args))
      return undefined;
    if (method.startsWith("chatStatus.") && this.chatStatus.handle(sessionId, method, args))
      return undefined;
    if (method.startsWith("comments.") && (await this.comments.handle(sessionId, method, args)))
      return undefined;
    if (method === "commands.execute") {
      const [command, ...rest] = args as [string, ...unknown[]];
      if (command === "vscode.open") {
        const rawUri = rest[0] as { scheme: string; path: string };
        await this.windowCompat.showTextDocument(
          Uri.from(rawUri),
          (rest[1] ?? {}) as Parameters<VscodeWindowCompatService["showTextDocument"]>[1],
        );
        return undefined;
      }
      if (command === "vscode.diff") {
        await this.windowCompat.showDiff(
          Uri.from(rest[0] as Parameters<typeof Uri.from>[0]),
          Uri.from(rest[1] as Parameters<typeof Uri.from>[0]),
          rest[2] as string | undefined,
          rest[3] as Parameters<VscodeWindowCompatService["showDiff"]>[3],
        );
        return undefined;
      }
      return await this.mainCommands.execute(command, rest);
    }
    if (method === "commands.getCommands")
      return this.foreground ? this.pageCommands.commands.value.map(({ id }) => id) : [];
    if (method.startsWith("memento.")) return this.handleMemento(this.workspaceKey, method, args);
    if (method.startsWith("scm.")) {
      return this.scm.handle(method, args);
    }
    if (method.startsWith("auth.")) {
      return await this.handleAuth(method, args, sessionId);
    }
    if (method.startsWith("workspace.")) {
      return await (this.foreground ? this.handleWorkspace : this.handleBackgroundWorkspace)(
        method,
        args,
      );
    }
    if (method === "languages.setTextDocumentLanguage") {
      const [resource, languageId, viewId] = args as [UriComponents, string, string?];
      if (!(await this.languages.getLanguages()).includes(languageId))
        throw new Error(`Unknown language id: ${languageId}`);
      if (requiresForeground(method, args) && !this.foreground)
        throw new Error("This extension request requires its workspace to be active");
      if (isWorkspaceFileScheme(resource.scheme))
        this.workspaceCompat.setTextDocumentLanguage(Uri.from(resource), languageId);
      else if (viewId)
        this.windowCompat.setVirtualTextDocumentLanguage(this.id, viewId, languageId);
      return undefined;
    }
    if (method.startsWith("languages.")) {
      if (method === "languages.executeReferenceProvider" && !this.foreground) return undefined;
      return this.handleLanguages(sessionId, method, args);
    }
    if (method.startsWith("webview.")) {
      return this.webview.handle(method, args);
    }
    if (method === "tree.reveal") {
      if (!this.foreground) return;
      const [viewId, request] = args as [string, TreeRevealRequest];
      return this.tree.reveal(viewId, request, async (index, parentId) => {
        const id = await this.rpc.executeCommand({
          sessionId,
          command: `__tree.locate.${viewId}`,
          args: [request.requestId, index, parentId ?? null],
        });
        return typeof id === "string" ? id : undefined;
      });
    }
    if (method.startsWith("tree.")) {
      return this.tree.handle(method, args, (viewId, visible) =>
        this.emit(`__tree.visibility.${viewId}`, visible),
      );
    }
    if (this.fileDecorations.handle(sessionId, method, args, this.foreground)) {
      return undefined;
    }
    if (method.startsWith("window.progress") && this.progress.handle(method, args))
      return undefined;
    if (method === "window.registerWebviewViewProvider") {
      const [viewId, options] = args as [string, WebviewViewRegistration["options"]];
      this.webviewViews.set(viewId, { options });
      if (this.foreground && this.isViewContainerVisible(viewId)) {
        void this.resolveWebviewView(viewId).catch((error) => this.report(error));
      }
      return undefined;
    }
    if (method === "window.unregisterWebviewViewProvider") {
      const [viewId] = args as [string];
      const panelId = this.webviewViews.get(viewId)?.panelId;
      this.webviewViews.delete(viewId);
      if (panelId) this.webview.handle("webview.dispose", [panelId]);
      return undefined;
    }
    if (method === "window.showWebviewView") {
      await this.resolveWebviewView(String(args[0]), true);
      return undefined;
    }
    if (method === "window.showTextDocument") {
      const [uri, options, preserveFocus] = args as [
        Parameters<typeof Uri.from>[0],
        Parameters<VscodeWindowCompatService["showTextDocument"]>[1],
        boolean?,
      ];
      const editor = await this.windowCompat.showTextDocument(
        Uri.from(uri),
        options ?? {},
        preserveFocus,
      );
      return serializeEditor(editor);
    }
    if (method === "window.showVirtualTextDocument") {
      const [documentId, snapshot, options = {}, preserveFocus = false] = args as [
        string,
        Parameters<VscodeWindowCompatService["showVirtualTextDocument"]>[2],
        Parameters<VscodeWindowCompatService["showVirtualTextDocument"]>[3]?,
        boolean?,
      ];
      this.virtualDocuments.add(documentId);
      try {
        const editor = await this.windowCompat.showVirtualTextDocument(
          this.id,
          documentId,
          snapshot,
          options ?? {},
          preserveFocus,
          () => {
            this.virtualDocuments.delete(documentId);
            if (this.isReady)
              void this.rpc
                .executeCommand({
                  sessionId: this.id,
                  command: "__ws.closeVirtualTextDocument",
                  args: [documentId, snapshot.uri],
                })
                .catch((error: unknown) => this.report(error));
          },
        );
        return serializeEditor(editor);
      } catch (error) {
        this.virtualDocuments.delete(documentId);
        throw error;
      }
    }
    if (method === "window.showVirtualDiff") {
      const [original, modified, title, options = {}] = args as [
        Parameters<VscodeWindowCompatService["showVirtualDiff"]>[1],
        Parameters<VscodeWindowCompatService["showVirtualDiff"]>[2],
        string | undefined,
        Parameters<VscodeWindowCompatService["showVirtualDiff"]>[4]?,
      ];
      const added: string[] = [];
      for (const side of [original, modified]) {
        if (side.kind === "virtual" && !this.virtualDocuments.has(side.documentId)) {
          this.virtualDocuments.add(side.documentId);
          added.push(side.documentId);
        }
      }
      try {
        await this.windowCompat.showVirtualDiff(
          this.id,
          original,
          modified,
          title,
          options ?? {},
          (documentId, uri) => {
            this.virtualDocuments.delete(documentId);
            if (this.isReady)
              void this.rpc
                .executeCommand({
                  sessionId: this.id,
                  command: "__ws.closeVirtualTextDocument",
                  args: [documentId, uri],
                })
                .catch((error: unknown) => this.report(error));
          },
        );
        return undefined;
      } catch (error) {
        for (const documentId of added) this.virtualDocuments.delete(documentId);
        throw error;
      }
    }
    if (method === "window.updateVirtualTextDocument") {
      const [documentId, snapshot] = args as [
        string,
        Parameters<VscodeWindowCompatService["updateVirtualTextDocument"]>[2],
      ];
      if (this.virtualDocuments.has(documentId))
        this.windowCompat.updateVirtualTextDocument(this.id, documentId, snapshot);
      return undefined;
    }
    if (method === "window.closeVirtualTextDocument") {
      const [documentId] = args as [string];
      if (this.virtualDocuments.has(documentId))
        this.windowCompat.closeVirtualTextDocuments(this.id, documentId);
      return undefined;
    }
    if (method === "window.closeTabs" || method === "window.closeTabGroups") {
      const [ids, preserveFocus] = args as [string[], boolean];
      return method === "window.closeTabs"
        ? this.windowCompat.closeTabs(ids, preserveFocus)
        : this.windowCompat.closeTabGroups(ids, preserveFocus);
    }
    if (method === "window.showOpenDialog") {
      return this.showFileDialog(async (signal) => {
        const options = await this.resolveFileDialogOptions(
          (args[0] ?? {}) as WorkerFileDialogOptions,
        );
        const picked = await this.filePicker.pickOpen(options, signal);
        return picked?.map((item) => this.workspaceCompat.toUri(item).toJSON());
      });
    }
    if (method === "window.showSaveDialog") {
      return this.showFileDialog(async (signal) => {
        const options = await this.resolveFileDialogOptions(
          (args[0] ?? {}) as WorkerFileDialogOptions,
        );
        const picked = await this.filePicker.pickSavePath(
          options as FilePickerDialogOptions,
          signal,
        );
        return picked ? this.workspaceCompat.toUri(picked).toJSON() : undefined;
      });
    }
    if (this.liveQuickPick.handle(method, args)) return undefined;
    if (this.liveInputBox.handle(method, args)) return undefined;
    if (method === "window.showQuickPick") {
      const [id, rawItems, options] = args as [
        string,
        readonly QuickPickItem[],
        (QuickPickOptions & { canPickMany?: boolean })?,
      ];
      const items = rawItems.map((item, index) => ({ ...item, index }));
      const displayOptions = { matchOnDescription: false, ...options };
      const selected = await this.trackQuickInput<
        (typeof items)[number][] | (typeof items)[number] | undefined
      >(
        options?.canPickMany
          ? this.quickInput.showQuickPickMany(items, displayOptions)
          : this.quickInput.showQuickPick(items, displayOptions),
        id,
      );
      return Array.isArray(selected) ? selected.map((item) => item.index) : selected?.index;
    }
    if (method === "window.showInputBox") {
      const [id, options, validate] = args as [string, InputBoxOptions, boolean];
      const validateInput = validate
        ? async (value: string) =>
            (await this.rpc.executeCommand({
              sessionId,
              command: `__win.validateInput.${id}`,
              args: [value],
            })) as InputValidation
        : undefined;
      return await this.trackQuickInput(
        this.quickInput.showInputBox({
          ...options,
          validateInput,
          validateOnChange: validate,
        }),
        id,
      );
    }
    if (method === "window.cancelQuickInput") {
      const current = this.quickInputRequest;
      if (
        current &&
        current.id === args[0] &&
        current.request === this.quickInput.activeRequest.value
      )
        this.quickInput.cancelActive();
      return undefined;
    }
    if (method === "commands.register") {
      const [command, target] = args as [string, "editor"?];
      if (!this.commandScopes.has(command)) {
        const scope = effectScope();
        const execute = (...args: unknown[]) => this.rpc.executeCommand({ sessionId, command, args });
        scope.run(() =>
          onScopeDispose(
            this.registrations.use(() => {
              this.pageCommands.useCommand(command, execute);
              if (target === "editor") {
                const registration = monacoEditor.registerCommand(command, (_accessor, ...args) =>
                  execute(...args),
                );
                onScopeDispose(() => registration.dispose());
              }
            }),
          ),
        );
        this.commandScopes.set(command, scope);
      }
      return undefined;
    }
    if (method === "commands.unregister") {
      const [command] = args as [string];
      this.commandScopes.get(command)?.stop();
      this.commandScopes.delete(command);
      return undefined;
    }
    if (method === "window.showMessage") {
      const [severity, message, items, options] = args as ShowMessageArgs;
      const cancelAction = options?.modal
        ? items.findLastIndex((item) => typeof item !== "string" && item.isCloseAffordance)
        : -1;
      return this.notifications.showMessage(
        {
          message,
          severity: severity === "warn" ? "warning" : severity,
          actions: items.map((item) => (typeof item === "string" ? item : item.title)),
          modal: options?.modal,
          detail: options?.modal ? options.detail : undefined,
          cancelAction: cancelAction < 0 ? undefined : cancelAction,
          notificationId: options?.notificationId,
        },
        this.foregroundLifetime.signal,
      );
    }
    if (method === "statusBar.create") {
      const [id, alignment, priority] = args as [string, "left" | "right", number];
      if (!this.statusItems.has(id)) {
        const scope = effectScope();
        const item = reactive<StatusBarItem>({ id, alignment, priority, text: "", visible: false });
        scope.run(() =>
          onScopeDispose(
            this.registrations.use(() => {
              const visibleItem = this.statusBar.useItem({ id, alignment, priority });
              watchEffect(() => Object.assign(visibleItem, item), { flush: "sync" });
            }),
          ),
        );
        this.statusItems.set(id, { item, scope });
      }
      return undefined;
    }
    if (method === "statusBar.update") {
      const [id, patch] = args as [string, StatusBarUpdate];
      const entry = this.statusItems.get(id);
      if (entry) {
        Object.assign(
          entry.item,
          Object.fromEntries(
            Object.entries(patch).map(([key, value]) => [key, value ?? undefined]),
          ),
        );
      }
      return undefined;
    }
    if (method === "statusBar.dispose") {
      const [id] = args as [string];
      this.statusItems.get(id)?.scope.stop();
      this.statusItems.delete(id);
      return undefined;
    }
    if (method.startsWith("output.")) return this.output.handle(method, args);
    if (method === "env.clipboard.readText") {
      return await this.envCompat.clipboard.readText();
    }
    if (method === "env.clipboard.writeText") {
      const [value] = args as [string];
      await this.envCompat.clipboard.writeText(value);
      return undefined;
    }
    if (method === "env.openUri") {
      return this.dispatchUri(Uri.from(args[0] as Parameters<typeof Uri.from>[0]));
    }
    if (method === "env.openExternal") {
      const [target] = args as [string];
      const opened = await this.envCompat.openExternal(target);
      if (opened) return true;
      // Fallback when browser popup blocker rejects async window.open() after RPC.
      if (typeof window !== "undefined" && /^https?:\/\//i.test(target)) {
        const choice = await this.notifications.showMessage({
          message: "Open external link in your browser to continue.",
          detail: target,
          severity: "info",
          actions: ["Open", "Copy Link"],
        });
        if (choice === 0) return await this.envCompat.openExternal(target);
        if (choice === 1) {
          await this.envCompat.clipboard.writeText(target);
          return true;
        }
      }
      return false;
    }
    if (method === "lm.registerMcpProvider" || method === "lm.didChangeMcpProvider") {
      const [id] = args as [string];
      void this.rpc.syncMcpProvider({ sessionId, providerId: id }).catch(() => {});
      return undefined;
    }
    if (method === "lm.unregisterMcpProvider") {
      const [id] = args as [string];
      void this.rpc.dropMcpProvider({ sessionId, providerId: id }).catch(() => {});
      return undefined;
    }
    if (
      method.startsWith("editor.") ||
      method === "window.createDecorationType" ||
      method === "window.disposeDecorationType"
    ) {
      return this.editor.handle(method, args);
    }
    if (await this.handleTerminal(sessionId, method, args)) {
      return undefined;
    }
    if (await this.handleTasks(method, args)) {
      return undefined;
    }
    const debugResult = (await this.handleDebug(sessionId, method, args)) as {
      handled: boolean;
      value: unknown;
    };
    if (debugResult.handled) {
      return debugResult.value;
    }
    return undefined;
  }
}
