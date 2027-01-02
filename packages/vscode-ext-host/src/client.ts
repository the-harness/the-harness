import type { ExplorerFileOperationEvent } from "@harness/ui-explorer";
import { emitExplorerFileOperation } from "./client-file-operations.ts";
import { AllAccessCapabilities } from "@harness/access";
import { UiAccessService } from "@harness/access/ui";
import { inject, InstantiationService, optionalInject } from "@harness/di";
import type { OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient, TransportDisconnectedError } from "@harness/transport";
import type { ExtensionContributionSnapshot } from "@harness/vscode-contributions";
import type { ConfigurationSnapshot } from "@harness/config/configuration";
import { VscodeConfigService } from "@harness/vscode-config";
import { UiCommandsService } from "@harness/ui-commands";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiScmService } from "@harness/ui-scm";
import { UiWebviewService, WebviewTabDescriptor } from "@harness/ui-webview";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { UiTabsService, type TabInstance } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { VscodeEnvCompatService } from "@harness/vscode-env-compat";
import { VscodeLanguagesCompatService } from "@harness/vscode-languages-compat";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri, VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import type { ContributedColorTheme, ExtensionContributions } from "@harness/vscode-contributions";
import { ColorThemeKind, type TextDocumentSnapshot } from "@harness/vscode-types";
import { computed, effectScope, onScopeDispose, shallowRef, watch, watchEffect, type EffectScope } from "vue";
import { ClientContributions } from "./client-contributions.ts";
import type { CustomEditorContribution } from "./custom-editor-contributions.ts";
import type { ExtensionMenuContributions } from "./menu-contributions.ts";
import { formatResourceLabel } from "./resource-labels.ts";
import type { ContributedViewContainer, ContributedViewWelcome } from "./view-contributions.ts";
import { evaluateWhen } from "./when-clause.ts";
import { WorkspaceExtensionHostClient } from "./client-session.ts";
import type { TreeCheckboxChange } from "./tree-checkbox.ts";
import { serializeEditor } from "./main-thread/editor.ts";
import { runTextDocumentSaveParticipants } from "./main-thread/text-document-save.ts";
import { createExtensionTreeMenu, createCommentMenu } from "./menus.ts";
import type { ProgressEntry } from "./main-thread/progress.ts";
import type { TreeExpansionChange } from "./main-thread/tree.ts";
import { serializeDocumentChange } from "./main-thread/workspace.ts";
import { ExtHostRpcContract, ExtHostStateSyncContract } from "./rpc.ts";
import type { EditorDiagnosticsSnapshot } from "./vscode/editor-diagnostics.ts";
import type { ColorThemeSnapshot } from "./vscode/window.ts";
import { isWorkspaceFileScheme } from "./workspace-uri.ts";

const contributedThemeKinds: Record<ContributedColorTheme["uiTheme"], ColorThemeKind> = {
  vs: ColorThemeKind.Light,
  "vs-dark": ColorThemeKind.Dark,
  "hc-black": ColorThemeKind.HighContrast,
  "hc-light": ColorThemeKind.HighContrastLight,
};

type NetworkInformation = EventTarget & {
  saveData?: boolean;
  metered?: boolean;
  effectiveType?: string;
};

type Host = {
  readonly key: string;
  readonly client: WorkspaceExtensionHostClient;
  readonly scope: EffectScope;
};

const IDLE_HOST_TTL_MS = 3 * 60_000;
const INITIAL_RESTART_DELAY_MS = 500;
const MAX_RESTART_DELAY_MS = 10_000;
const emptyMap = new Map<never, never>();

export type { ExtensionTreeMenuContext, CommentMenuContext } from "./menus.ts";

export class ExtensionHostClientService {
  readonly treeMenu = createExtensionTreeMenu();
  readonly commentMenu = createCommentMenu();
  private readonly rpc = inject(RpcClientService).use(ExtHostRpcContract);
  private readonly contributionState = inject(StateSyncClientService).use(ExtHostStateSyncContract);
  private readonly transport = inject(TransportClient);
  private readonly instantiation = inject(InstantiationService);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly workspace = inject(UiWorkspaceManagerService);
  private readonly access = optionalInject(UiAccessService);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly tabs = inject(UiTabsService);
  private readonly theme = inject(UiThemeService);
  private readonly secondarySidebar = inject(UiSecondarySidebarService);
  private readonly config = inject(VscodeConfigService);
  private readonly notifications = inject(UiNotificationService);
  private readonly commands = inject(UiCommandsService);
  private readonly webviewStore = inject(UiWebviewService);
  private readonly windowCompat = inject(VscodeWindowCompatService);
  private readonly languages = inject(VscodeLanguagesCompatService);
  private readonly workspaceCompat = inject(VscodeWorkspaceCompatService);
  private readonly envCompat = inject(VscodeEnvCompatService);
  private readonly hosts = new Map<string, Host>();
  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private restartTimer?: ReturnType<typeof setTimeout>;
  private restartKey?: string;
  private restartDelayMs = INITIAL_RESTART_DELAY_MS;
  private readonly lastConfigJson = new WeakMap<WorkspaceExtensionHostClient, string>();
  private readonly lastEnvJson = new WeakMap<WorkspaceExtensionHostClient, string>();
  private readonly active = shallowRef<Host>();
  private disposed = false;
  private readonly contributions = new ClientContributions(
    this.config,
    this.theme,
    this.notifications,
    async () => {
      const version = this.contributionState.contributionsVersion.value;
      if (this.transport.resourceUrl("extHost.asset")) {
        try {
          const res = await this.transport.resource("extHost.contributions", {
            input: version || undefined,
          });
          if (res && typeof res.body === "string") {
            const snapshots = JSON.parse(res.body) as ExtensionContributionSnapshot[];
            return snapshots.map((snapshot) => ({
              ...snapshot,
              resolveResourceUrl: (normalizedPath: string) =>
                this.transport.resourceUrl("extHost.asset", {
                  input: JSON.stringify({ ext: snapshot.id, path: normalizedPath, rev: version }),
                }),
            }));
          }
        } catch {
          // Fall back to RPC when resource route is unavailable.
        }
      }
      return this.rpc.getContributions({});
    },
  );

  private readonly colorTheme = computed<ColorThemeSnapshot>(() => {
    const theme = this.contributions.active.value?.colorTheme;
    if (theme)
      return { id: theme.id, kind: contributedThemeKinds[theme.uiTheme] ?? ColorThemeKind.Dark };
    return {
      kind: this.theme.theme.value === "light" ? ColorThemeKind.Light : ColorThemeKind.Dark,
    };
  });

  get activeContributions(): ExtensionContributions | undefined {
    return this.contributions.active.value;
  }

  get commandContexts(): WorkspaceExtensionHostClient["commandContexts"] {
    return this.active.value?.client.commandContexts ?? emptyMap;
  }
  get comments() {
    return this.active.value?.client.comments;
  }
  get chatInputNotifications(): WorkspaceExtensionHostClient["chatInputNotifications"] {
    return this.active.value?.client.chatInputNotifications ?? emptyMap;
  }
  get chatStatusItems(): WorkspaceExtensionHostClient["chatStatusItems"] {
    return this.active.value?.client.chatStatusItems ?? emptyMap;
  }
  get scmProviders(): WorkspaceExtensionHostClient["scmProviders"] {
    return this.active.value?.client.scmProviders ?? emptyMap;
  }
  get treeViews(): WorkspaceExtensionHostClient["treeViews"] {
    return this.active.value?.client.treeViews ?? emptyMap;
  }
  get progressEntries(): ReadonlyMap<string, ProgressEntry> {
    return this.active.value?.client.progressEntries ?? emptyMap;
  }

  cancelProgress(entry: ProgressEntry): void {
    this.active.value?.client.cancelProgress(entry);
  }

  get webviewPanels(): WorkspaceExtensionHostClient["webviewPanels"] {
    return this.active.value?.client.webviewPanels ?? emptyMap;
  }

  get viewContainers(): readonly ContributedViewContainer[] {
    return this.contributions.viewContainers.value;
  }

  get viewsWelcome(): readonly ContributedViewWelcome[] {
    return this.contributions.viewsWelcome.value;
  }

  get menuContributions(): ExtensionMenuContributions {
    return this.contributions.menuContributions.value;
  }

  formatResourceLabel(uri: { readonly scheme: string; readonly authority?: string; readonly path: string }): string {
    return formatResourceLabel(uri, this.contributions.resourceLabelFormatters.value);
  }

  getContext(key: string, overrides?: Record<string, unknown>): unknown {
    if (overrides && key in overrides) return overrides[key];
    if (key === "debugType") return this.active.value?.client.debugType;
    if (key === "inDebugMode") return this.active.value?.client.debugType !== undefined;
    if (this.commandContexts.has(key)) return this.commandContexts.get(key);
    if (key === "activeWebviewPanelId") {
      const group = this.tabs.groups.value.find((group) => group.isActive);
      const descriptor = group?.activeTabId ? this.tabs.get(group.activeTabId)?.descriptor : undefined;
      return descriptor instanceof WebviewTabDescriptor
        ? this.webviewPanels.get(descriptor.webviewId)?.viewType : undefined;
    }
    if (key === "activeEditorIsReadonly")
      return this.windowCompat.activeTextEditor.value?.isReadonly ?? false;
    if (key === "activeEditor") {
      const editor = this.windowCompat.activeTextEditor.value;
      if (!editor) return undefined;
      return isWorkspaceFileScheme(editor.document.uri.scheme)
        ? "workbench.editors.files.textFileEditor"
        : "workbench.editors.textResourceEditor";
    }
    if (key === "supportedCodeAction") {
      const document = this.windowCompat.activeTextEditor.value?.document;
      return document ? this.languages.supportedCodeActionKinds(document.uri).join(" ") : "";
    }
    if (key === "editorLangId") return this.windowCompat.activeTextEditor.value?.document.languageId;
    if (key.startsWith("config.")) return this.config.get(key.slice(7));
    if (key === "workspaceFolderCount") return this.workspace.activeRoots.value.length;
    if (key === "isMac") return /Mac|iPhone|iPad|iPod/.test(navigator.platform);
    if (key === "isLinux") return /Linux/.test(navigator.platform);
    if (key === "isWindows") return /Win/.test(navigator.platform);
    if (key === "isWeb") return true;
    return undefined;
  }

  evaluateWhen(when: string | undefined, overrides?: Record<string, unknown>): boolean {
    return evaluateWhen(when, (key) => this.getContext(key, overrides));
  }

  async executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
    const active = this.active.value;
    if (!this.commands.has(command) && active) {
      return this.rpc.executeCommand({
        sessionId: active.client.id,
        command,
        args,
      });
    }
    return this.commands.execute(command, ...args);
  }

  activateView(viewId: string): void {
    this.active.value?.client.activate(`onView:${viewId}`);
  }

  getScmProviders(): readonly ScmProvider[] {
    return Array.from(this.scmProviders.values());
  }

  emitFileOperation(event: ExplorerFileOperationEvent): void {
    emitExplorerFileOperation(event, this.hosts, this.gateway?.defaultHarnessId.value);
  }

  constructor() {
    const commands = inject(UiCommandsService);
    commands.useCommand("workbench.action.closeActiveEditor", () => {
      const group = this.windowCompat.tabGroupsSnapshot.value.groups.find((group) => group.isActive);
      const tab = group?.tabs.find((tab) => tab.isActive);
      return tab ? this.windowCompat.closeTabs([tab.id]) : true;
    });
    watch(
      () => this.contributions.terminalProfiles.length > 0,
      (available, _previous, onCleanup) => {
        if (!available) return;
        const scope = effectScope(true);
        onCleanup(() => scope.stop());
        scope.run(() =>
          commands.useCommand(
            "workbench.action.terminal.newWithProfile",
            () => this.showTerminalProfilePicker(),
            { category: "Terminal", title: "Create New Terminal (With Profile)" },
          ),
        );
      },
      { immediate: true },
    );
    watch(
      () => this.contributionState.contributionsVersion.value,
      (version) => {
        if (version === undefined) return;
        void this.refreshContributions().catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (!this.disposed && !(error instanceof TransportDisconnectedError)) {
            this.notifications.notify(`Extension contributions: ${message}`, { severity: "error" });
          }
        });
      },
      { immediate: true },
    );
    const stopWatch = watch(
      [() => this.workspaceHostId(), () => this.gateway?.connected.value ?? true] as const,
      ([hostId, connected]) => {
        if (!connected) {
          this.cancelRestart();
          return;
        }
        if (hostId !== this.restartKey) {
          this.cancelRestart();
          this.restartDelayMs = INITIAL_RESTART_DELAY_MS;
        }
        this.selectWorkspace(hostId, this.workspace.activeRoots.value);
      },
      { immediate: true },
    );

    const emitWs = (command: string, payload: unknown) => {
      const active = this.active.value;
      if (active && active.key === this.workspaceHostId())
        return active.client.emit(command, payload);
    };
    const subOpen = this.workspaceCompat.onDidOpenTextDocument(async (doc) => {
      const active = this.active.value;
      if (!active || active.key !== this.workspaceHostId()) return;
      await active.client.emit("__ws.onDidOpenTextDocument", doc.toJSON());
      active.client.activate(`onLanguage:${doc.languageId}`);
    });
    const subClose = this.workspaceCompat.onDidCloseTextDocument((doc) =>
      emitWs("__ws.onDidCloseTextDocument", doc.toJSON()),
    );
    const stopSaveParticipation = this.workspaceCompat.registerSaveParticipant((document) => {
      const active = this.active.value;
      if (!active || !active.client.ownsUri(document.uri)) return;
      const isCurrent = () =>
        this.active.value === active && active.key === this.workspaceHostId() && active.client.isReady;
      if (!isCurrent()) return;
      return runTextDocumentSaveParticipants(
        this.workspaceCompat,
        document,
        (command, args, signal) =>
          this.rpc.executeCommand({ sessionId: active.client.id, command, args }, signal),
        isCurrent,
      );
    });
    const subSave = this.workspaceCompat.onDidSaveTextDocument((doc) =>
      emitWs("__ws.onDidSaveTextDocument", doc.toJSON()),
    );
    const subChange = this.workspaceCompat.onDidChangeTextDocument((e) =>
      emitWs("__ws.onDidChangeTextDocument", serializeDocumentChange(e)),
    );
    const subActiveEditor = this.windowCompat.onDidChangeActiveTextEditor((ed) =>
      emitWs("__win.onDidChangeActiveTextEditor", ed ? serializeEditor(ed) : undefined),
    );
    const subVisibleEditors = this.windowCompat.onDidChangeVisibleTextEditors((eds) => {
      const active = this.active.value;
      emitWs("__win.onDidChangeVisibleTextEditors", eds.map(serializeEditor));
      if (active)
        emitWs("__languages.syncEditorDiagnostics", this.editorDiagnostics(active.client));
    });
    const subEditorDiagnostics = this.languages.onDidChangeEditorDiagnostics((resources) => {
      const active = this.active.value;
      if (!active) return;
      const changes = this.editorDiagnostics(active.client, resources);
      if (changes.length) emitWs("__languages.updateEditorDiagnostics", changes);
    });
    const subSelection = this.windowCompat.onDidChangeTextEditorSelection((e) =>
      emitWs("__win.onDidChangeTextEditorSelection", {
        textEditor: serializeEditor(e.textEditor),
        kind: e.kind,
        selections: e.selections,
      }),
    );
    const subViewColumn = this.windowCompat.onDidChangeTextEditorViewColumn(({ textEditor }) =>
      emitWs("__win.onDidChangeTextEditorViewColumn", { textEditor: serializeEditor(textEditor) }),
    );
    const subOptions = this.windowCompat.onDidChangeTextEditorOptions(({ textEditor }) => {
      const uri = textEditor.document.uri;
      if (isWorkspaceFileScheme(uri.scheme) && !this.active.value?.client.ownsUri(uri)) return;
      return emitWs("__win.onDidChangeTextEditorOptions", {
        textEditor: serializeEditor(textEditor),
      });
    });
    const subVisibleRanges = this.windowCompat.onDidChangeTextEditorVisibleRanges((event) =>
      emitWs("__win.onDidChangeTextEditorVisibleRanges", {
        textEditor: serializeEditor(event.textEditor),
      }),
    );
    const subDiffInformation = this.windowCompat.onDidChangeTextEditorDiffInformation((event) =>
      emitWs("__win.onDidChangeTextEditorDiffInformation", {
        textEditor: serializeEditor(event.textEditor),
      }),
    );
    const unregisterVirtualResolver = this.windowCompat.registerVirtualDocumentResolver(
      async (uri) => {
        const active = this.active.value;
        if (!active || active.key !== this.workspaceHostId()) return undefined;
        const result = (await this.rpc.executeCommand({
          sessionId: active.client.id,
          command: "__ws.openVirtualTextDocument",
          args: [uri.toJSON()],
        })) as { documentId: string; snapshot: TextDocumentSnapshot } | undefined;
        if (!result) return undefined;
        return { owner: active.client.id, ...result };
      },
    );
    const stopFileChanges = watchEffect((onCleanup) => {
      const stops = this.workspace.activeRoots.value.map((root) =>
        this.workspace.getRoot(root).onFileChange((event) => {
          if (event.type === "reset" || event.type === "overflow") return;
          const uri = this.workspaceCompat.toUri(event.path).toString();
          for (const { client } of this.hosts.values()) {
            if (client.ownsOsPath(event.path)) {
              client.emit("__ws.fileChanged", {
                type: event.type,
                uri,
              });
            }
          }
        }),
      );
      onCleanup(() => {
        for (const stop of stops) stop();
      });
    });
    const subFolders = this.workspaceCompat.onDidChangeWorkspaceFolders((event) =>
      emitWs("__ws.onDidChangeWorkspaceFolders", {
        ...event,
        folders: this.workspaceCompat.workspaceFolders.value,
      }),
    );
    watch(
      () => this.active.value?.client.currentConfigurationSnapshot(),
      (snapshot) => {
        const active = this.active.value;
        if (active && snapshot && active.key === this.workspaceHostId()) {
          this.emitConfigIfChanged(active.client, snapshot);
          this.emitEnvIfChanged(active.client);
        }
      },
    );
    watch(this.windowCompat.tabGroupsSnapshot, (snapshot) => {
      const active = this.active.value;
      if (!active || active.key !== this.workspaceHostId()) return;
      active.client.emit("__win.syncEditors", this.windowSnapshot(active.client).editors);
      active.client.emit("__win.syncTabGroups", snapshot);
    });
    watch(this.windowCompat.windowState, (state) => emitWs("__win.syncState", state));
    watch([() => this.colorTheme.value.id, () => this.colorTheme.value.kind], () => {
      for (const { client } of this.hosts.values())
        client.emit("__win.syncColorTheme", this.colorTheme.value);
    });
    const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
    const connectionChanged = () => emitWs("__env.sync", this.environmentSnapshot());
    const stopWebviewMessages = this.webviewStore.onMessage((id, message) =>
      this.postWebviewMessage(id, message),
    );
    const webviewSnapshots = new Map<string, string>();
    watch(
      () => ({
        host: this.active.value,
        groups: this.tabs.groups.value,
        tabs: [...this.tabs.tabs.values()],
        panels: [...this.webviewPanels.keys()],
        rightViews: this.secondarySidebar.views.value,
        rightVisible: this.secondarySidebar.visible.value,
        rightActive: this.secondarySidebar.active.value,
        containers: this.viewContainers,
      }),
      ({ host, groups, tabs, panels, rightViews, rightVisible, rightActive }, previous) => {
        if (host !== previous?.host) webviewSnapshots.clear();
        for (const id of panels) {
          const viewContainerId = host?.client.webviewViewContainerId(id);
          if (viewContainerId !== undefined) {
            const containerPanelId = `ext-view-container:${viewContainerId}`;
            if (!rightViews.includes(containerPanelId)) {
              if (webviewSnapshots.delete(id) && host && host.key === this.workspaceHostId())
                host.client.closeWebviewFromWorkbench(id);
              continue;
            }
            const visible =
              rightVisible &&
              (rightActive ?? rightViews[0]) === containerPanelId;
            const state = { viewColumn: 1, visible, active: visible };
            const snapshot = JSON.stringify(state);
            if (webviewSnapshots.get(id) !== snapshot) {
              webviewSnapshots.set(id, snapshot);
              emitWs(`__webview.state.${id}`, state);
            }
            continue;
          }
          const tab = tabs.find(
            (tab) =>
              tab.descriptor instanceof WebviewTabDescriptor && tab.descriptor.webviewId === id,
          );
          if (!tab) {
            if (webviewSnapshots.delete(id) && host && host.key === this.workspaceHostId())
              host.client.closeWebviewFromWorkbench(id);
            continue;
          }
          const groupIndex = groups.findIndex((group) => group.tabIds.includes(tab.tabId));
          const group = groups[groupIndex];
          const state = {
            viewColumn: groupIndex + 1,
            visible: group?.activeTabId === tab.tabId,
            active: !!group?.isActive && group.activeTabId === tab.tabId,
          };
          const snapshot = JSON.stringify(state);
          if (webviewSnapshots.get(id) !== snapshot) {
            webviewSnapshots.set(id, snapshot);
            emitWs(`__webview.state.${id}`, state);
          }
        }
        for (const id of webviewSnapshots.keys())
          if (!panels.includes(id)) webviewSnapshots.delete(id);
      },
    );
    connection?.addEventListener("change", connectionChanged);

    onScopeDispose(() => {
      subOpen.dispose();
      subClose.dispose();
      stopSaveParticipation();
      subSave.dispose();
      subChange.dispose();
      subActiveEditor.dispose();
      subVisibleEditors.dispose();
      subEditorDiagnostics.dispose();
      subSelection.dispose();
      subVisibleRanges.dispose();
      subDiffInformation.dispose();
      unregisterVirtualResolver();
      subOptions.dispose();
      subViewColumn.dispose();
      subFolders.dispose();
      stopFileChanges();
      stopWatch();
      this.disposed = true;
      this.cancelRestart();
      for (const timer of this.idleTimers.values()) clearTimeout(timer);
      this.idleTimers.clear();
      for (const key of this.hosts.keys()) this.releaseHost(key, true);
      stopWebviewMessages();
      connection?.removeEventListener("change", connectionChanged);
      this.contributions.dispose();
    });
  }

  postWebviewMessage(id: string, message: unknown): void {
    this.active.value?.client.postWebviewMessage(id, message);
  }

  async runChatInputAction(key: string, index: number): Promise<void> {
    await this.active.value?.client.runChatInputAction(key, index);
  }

  async dismissChatInputNotification(key: string, automatic = false): Promise<void> {
    await this.active.value?.client.dismissChatInputNotification(key, automatic);
  }

  async openChatStatusLink(value: string): Promise<void> {
    await this.active.value?.client.openChatStatusLink(value);
  }

  async getTreeChildren(viewId: string, elementId?: string): Promise<unknown[] | null> {
    const client = this.active.value?.client;
    return client ? await client.getTreeChildren(viewId, elementId) : [];
  }

  async setTreeCheckboxState(
    viewId: string,
    elementId: string,
    state: TreeCheckboxChange["state"],
  ): Promise<readonly TreeCheckboxChange[]> {
    const client = this.active.value?.client;
    const changes = await client?.setTreeCheckboxState(viewId, elementId, state);
    return client === this.active.value?.client ? (changes ?? []) : [];
  }

  async setTreeSelection(viewId: string, elementIds: readonly string[]): Promise<boolean> {
    return (await this.active.value?.client.setTreeSelection(viewId, elementIds)) ?? false;
  }

  async notifyTreeExpansion(
    viewId: string,
    changes: readonly TreeExpansionChange[],
  ): Promise<void> {
    await this.active.value?.client.notifyTreeExpansion(viewId, changes);
  }

  readFileDecoration(resource: { uri: string; owner?: string }, directory: boolean) {
    const host = this.active.value;
    if (!host || host.key !== this.workspaceHostId() || (resource.owner && resource.owner !== host.client.id)) return;
    const uri = Uri.parse(resource.uri);
    if (isWorkspaceFileScheme(uri.scheme) && !host.client.ownsUri(uri)) return;
    return host.client.readFileDecoration(uri, directory);
  }

  getFileDecoration(uri: Uri) {
    return this.active.value?.client.getFileDecoration(uri) ?? Promise.resolve(undefined);
  }

  async handleUri(uri: string): Promise<void> {
    const host = this.active.value;
    if (host && host.key === this.workspaceHostId()) await host.client.handleUri(uri);
  }

  get customEditors(): readonly CustomEditorContribution[] {
    return this.contributions.customEditors.value;
  }

  async openCustomEditor(
    viewType: string,
    uri: Uri,
    options?: { viewColumn?: number; preserveFocus?: boolean },
  ): Promise<TabInstance | undefined> {
    return await this.active.value?.client.openCustomEditor(viewType, uri, options);
  }

  async resolveWebviewView(viewId: string): Promise<void> {
    await this.active.value?.client.resolveWebviewView(viewId);
  }

  private async showTerminalProfilePicker(): Promise<void> {
    const host = this.active.value;
    const profiles = this.contributions.terminalProfiles;
    if (!host || host.key !== this.workspaceHostId() || !profiles.length) return;
    try {
      await host.client.pickTerminalProfile(profiles);
    } catch (error) {
      this.report(error);
    }
  }

  refreshContributions(): Promise<void> {
    return this.contributions.refresh();
  }

  private environmentSnapshot() {
    const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
    const detected = !!(
      connection?.saveData ||
      connection?.metered ||
      connection?.effectiveType === "2g" ||
      connection?.effectiveType === "slow-2g"
    );
    const setting = this.config.get<"on" | "off" | "auto">("network.meteredConnection", "auto");
    return {
      language: this.envCompat.language,
      isMeteredConnection: setting === "on" || (setting !== "off" && detected),
    };
  }

  private workspaceId(): string | undefined {
    const currentId = this.sessions.activeId.value;
    return (
      (currentId ? this.digests.workspaceId(currentId) : undefined) ??
      this.workspace.currentWorkspace.value?.id
    );
  }

  private workspaceHostId(): string | undefined {
    if (this.access !== undefined && !this.access.can(AllAccessCapabilities.create())) {
      return undefined;
    }
    const workspaceId = this.workspaceId();
    const roots = this.workspace.activeRoots.value.map((root) => root.key);
    // Workspaces always have folders; no roots means the workspace catalog has not synced yet.
    if (workspaceId === undefined || roots.length === 0) return undefined;
    return `workspace:${JSON.stringify([workspaceId, roots])}`;
  }

  private selectWorkspace(key: string | undefined, roots: readonly OsFsPath[]): void {
    const previous = this.active.value;
    if (previous?.key === key) return;
    if (previous) {
      previous.client.setForeground(false);
      this.scheduleIdleRelease(previous.key);
    }
    this.active.value = undefined;
    if (key === undefined) return;

    this.cancelRestart();
    this.cancelIdleRelease(key);
    const existing = this.hosts.get(key);
    if (existing) {
      this.active.value = existing;
      existing.client.setForeground(true);
      this.updateWindow(existing.client);
      return;
    }

    const scope = effectScope(true);
    let client!: WorkspaceExtensionHostClient;
    client = scope.run(() =>
      this.instantiation.createInstance(
        WorkspaceExtensionHostClient,
        Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
          part.toString(16).padStart(8, "0"),
        ).join(""),
        key,
        this.workspaceId() ?? "",
        [...roots],
        this.contributions.viewContainers,
        () => this.handleHostStopped(key, client),
        (settingKey, target) =>
          target === "user" && this.contributions.machineScopedKeys.value.has(settingKey)
            ? "harness"
            : target,
        () => {
          if (this.hosts.get(key)?.client === client) {
            this.restartDelayMs = INITIAL_RESTART_DELAY_MS;
          }
        },
      ),
    )!;
    const host = { key, client, scope };
    this.hosts.set(key, host);
    this.active.value = host;
    client.setForeground(true);

    const window = this.windowSnapshot(client);
    const currentSnapshot = client.currentConfigurationSnapshot();
    const configuration = client.configurationSnapshot(currentSnapshot);
    const environment = this.environmentSnapshot();
    this.lastConfigJson.set(client, JSON.stringify(currentSnapshot));
    this.lastEnvJson.set(client, JSON.stringify(environment));
    client.start(
      {
        ...window,
        configuration,
        colorTheme: this.colorTheme.value,
        environment,
        webviewResourceBase: new URL(
          `/api/vscode-webview-resource/${encodeURIComponent(client.id)}/`,
          location.href,
        ).toString(),
        uriCallbackBase: new URL(
          `/api/vscode-uri-callback/${encodeURIComponent(client.id)}/`,
          location.href,
        ).toString(),
      },
      new Set(window.documents.map((document) => document.languageId)),
    );
  }

  private emitConfigIfChanged(
    client: WorkspaceExtensionHostClient,
    snapshot?: ConfigurationSnapshot,
  ): void {
    const resolved = snapshot ?? client.currentConfigurationSnapshot();
    const json = JSON.stringify(resolved);
    if (this.lastConfigJson.get(client) === json) return;
    this.lastConfigJson.set(client, json);
    client.emit("__config.sync", client.configurationSnapshot(resolved));
  }

  private emitEnvIfChanged(client: WorkspaceExtensionHostClient): void {
    const env = this.environmentSnapshot();
    const json = JSON.stringify(env);
    if (this.lastEnvJson.get(client) === json) return;
    this.lastEnvJson.set(client, json);
    client.emit("__env.sync", env);
  }

  private scheduleIdleRelease(key: string): void {
    this.cancelIdleRelease(key);
    const timer = setTimeout(() => {
      this.idleTimers.delete(key);
      if (this.active.value?.key !== key) {
        this.releaseHost(key, true);
      }
    }, IDLE_HOST_TTL_MS);
    this.idleTimers.set(key, timer);
  }

  private cancelIdleRelease(key: string): void {
    const timer = this.idleTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.idleTimers.delete(key);
    }
  }

  private handleHostStopped(key: string, client: WorkspaceExtensionHostClient): void {
    const current = this.hosts.get(key);
    if (!current || current.client !== client) return;
    this.releaseHost(key, false);
    this.scheduleRestart(key);
  }

  private scheduleRestart(key: string): void {
    if (this.disposed) return;
    if (!(this.gateway?.connected.value ?? true)) return;
    if (this.workspaceHostId() !== key) return;
    this.cancelRestart();
    const delayMs = this.restartDelayMs;
    this.restartDelayMs = Math.min(this.restartDelayMs * 2, MAX_RESTART_DELAY_MS);
    this.restartKey = key;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      this.restartKey = undefined;
      if (this.disposed) return;
      if (!(this.gateway?.connected.value ?? true)) return;
      if (this.workspaceHostId() !== key) return;
      this.selectWorkspace(key, this.workspace.activeRoots.value);
    }, delayMs);
  }

  private cancelRestart(): void {
    if (this.restartTimer !== undefined) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
    this.restartKey = undefined;
  }

  private releaseHost(key: string, stopWorker: boolean): void {
    this.cancelIdleRelease(key);
    const host = this.hosts.get(key);
    if (!host) return;
    this.hosts.delete(key);
    if (this.active.value === host) this.active.value = undefined;
    void host.client
      .close(stopWorker)
      .catch((error) => this.report(error))
      .finally(() => host.scope.stop());
  }

  private windowSnapshot(client: WorkspaceExtensionHostClient) {
    const matches = (document: { uri: Uri }) =>
      !isWorkspaceFileScheme(document.uri.scheme) || client.ownsUri(document.uri);
    const active = this.windowCompat.activeTextEditor.value;
    return {
      documents: this.workspaceCompat.textDocuments.value
        .filter(matches)
        .map((doc) => doc.toJSON()),
      windowState: this.windowCompat.windowState.value,
      editorDiagnostics: this.editorDiagnostics(client),
      tabGroups: this.windowCompat.tabGroupsSnapshot.value,
      editors: {
        active: active && matches(active.document) ? serializeEditor(active) : undefined,
        visible: this.windowCompat.visibleTextEditors.value
          .filter((editor) => matches(editor.document))
          .map(serializeEditor),
      },
    };
  }

  private updateWindow(client: WorkspaceExtensionHostClient): void {
    const snapshot = this.windowSnapshot(client);
    client.emit("__ws.syncDocuments", snapshot.documents);
    client.emit("__win.syncEditors", snapshot.editors);
    client.emit("__languages.syncEditorDiagnostics", snapshot.editorDiagnostics);
    client.emit("__win.syncState", snapshot.windowState);
    client.emit("__win.syncTabGroups", snapshot.tabGroups);
    this.emitConfigIfChanged(client);
    this.emitEnvIfChanged(client);
    for (const document of snapshot.documents) client.activate(`onLanguage:${document.languageId}`);
  }

  private editorDiagnostics(
    client: WorkspaceExtensionHostClient,
    resources?: readonly Uri[],
  ): EditorDiagnosticsSnapshot {
    const visible = new Set(
      this.windowCompat.visibleTextEditors.value.map((editor) => editor.document.uri.toString()),
    );
    const isOwned = (uri: Uri) =>
      isWorkspaceFileScheme(uri.scheme) ? client.ownsUri(uri) : visible.has(uri.toString());
    return this.languages
      .getEditorDiagnostics(resources?.filter(isOwned))
      .filter(([uri]) => isOwned(uri))
      .map<EditorDiagnosticsSnapshot[number]>(([uri, diagnostics]) => [
        uri.toJSON(),
        diagnostics.map((diagnostic) => ({
          ...diagnostic,
          code:
            typeof diagnostic.code === "object"
              ? { ...diagnostic.code, target: diagnostic.code.target.toJSON() }
              : diagnostic.code,
          relatedInformation: diagnostic.relatedInformation?.map(({ location, message }) => ({
            location: { uri: location.uri.toJSON(), range: location.range },
            message,
          })),
        })),
      ]);
  }

  private report(error: unknown): void {
    if (!this.disposed && !(error instanceof TransportDisconnectedError))
      this.notifications.notify(
        `Extension host: ${error instanceof Error ? error.message : String(error)}`,
        { severity: "error" },
      );
  }
}
