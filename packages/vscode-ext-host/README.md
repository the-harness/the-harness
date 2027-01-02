```ts
interface ContributedCommand {
  readonly command: string;
  readonly title: string;
  readonly category?: string;
  readonly icon: string;
  readonly enablement?: string; // Context condition controlling whether command palette, contributed view title, and tree actions are enabled
}

interface ContributedMenuAction {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly group?: string;
  readonly order?: number;
  readonly enabled?: boolean; // Disables contributed view or tree action when false
  readonly run: () => void;
}

interface ExtensionMenuContributions {
  readonly editorContent: readonly ContributedMenuItem[]; // editor/content actions shown conditionally in generic editor toolbar by document
}

interface ExtensionTreeMenuContext {
  readonly viewId: string;
  readonly node?: {
    readonly id: string;
    readonly label: string;
    readonly collapsibleState: number;
    readonly command?: { readonly command: string };
    readonly resourceUri?: { readonly path: string };
  };
  readonly expanded: boolean;
  readonly canCollapse: boolean;
  readonly open: () => Promise<void>;
  readonly toggle: () => void;
  readonly refresh: () => Promise<void>;
  readonly collapseAll: () => void;
}

interface CommentMenuContext {
  readonly thread: CommentThreadState;
  readonly comment?: CommentThreadState["comments"][number];
  readonly actions: readonly CommentAction[];
  readonly invoke: (command: string) => Promise<void>;
  readonly reveal: () => Promise<void>;
  readonly toggle: () => Promise<void>;
}

class ExtensionHostClientService {
  readonly activeContributions: ExtensionContributions | undefined; // Active extension contributions for current workspace
  readFileDecoration(resource: { uri: string; owner?: string }, directory: boolean): FileDecoration | undefined; // Reactive resource decoration in the owning workspace
  readonly scmProviders: ReadonlyMap<string, ScmProviderState>; // Extension SCM state for current workspace
  readonly treeMenu: Menu<ExtensionTreeMenuContext, "contributedNode" | "node" | "contributedView" | "view">; // Scoped extension-tree menu contributions.
  readonly commentMenu: Menu<CommentMenuContext, "commands" | "thread">; // Scoped comment menu contributions.
  readonly viewContainers: readonly ContributedViewContainer[]; // Primary bar view containers contributed by extensions in active workspace
  readonly viewsWelcome: readonly ContributedViewWelcome[]; // Empty-view welcomes contributed by extensions in active workspace
  readonly menuContributions: ExtensionMenuContributions; // Commands and menus contributed by extensions in active workspace
  formatResourceLabel(uri: { readonly scheme: string; readonly authority?: string; readonly path: string }): string; // Format virtual URI display path per contributes.resourceLabelFormatters
  getContext(key: string, overrides?: Record<string, unknown>): unknown; // Read extension and workbench context; debugType / inDebugMode come from active debug session in current workspace
  evaluateWhen(when: string | undefined, overrides?: Record<string, unknown>): boolean; // Evaluate VS Code when expression
  executeCommand(command: string, ...args: unknown[]): Promise<unknown>; // Trigger onCommand activation on demand and execute command
  activateView(viewId: string): void; // Fire onView activation event for the given view
  resolveWebviewView(viewId: string): Promise<void>; // Resolve and create panel for the given WebviewView
}

interface ScmProviderState {
  readonly rootPath?: string; // Filesystem path of SCM root URI
  readonly rootUri?: UriComponents; // Original SCM root URI preserving scheme, authority, and query
}

interface ExtensionManifest {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  readonly version: string;
  readonly extensionPath: string;
  readonly main?: string;
  readonly packageJSON?: Record<string, unknown>;
  readonly notebookDisplayNames?: Readonly<Record<string, string>>; // Resolved Notebook display-name placeholders.
  readonly extensionDependencies?: readonly string[];
  readonly activationEvents: readonly string[];
  readonly treeViewTitles?: Readonly<Record<string, string>>; // Localized names keyed by contributed tree view ID.
  readonly contributes?: {
    readonly commands?: readonly { readonly command: string; readonly title: string }[];
  };
}

// Extensible interface: register extension host lifecycle hooks
interface ExtensionHostHooks {
  readonly sessionStopped: HookSlot<string>; // Worker exited; does not mean Chat session is disposed
}

class ExtensionHostService {
  readonly hooks: ExtensionHostHooks;
  readonly uriScheme: string; // Default URI scheme synced into worker env.uriScheme and URI callbacks
  constructor(options?: { readonly workerPath?: string; readonly extensionsDir?: string; readonly storageRoot?: string; readonly uriScheme?: string }); // Worker defaults to package source entry; directories fall back through extensionsDir, HARNESS_VSCODE_EXTENSIONS_DIR, HARNESS_VSCODE_BUILTINS_DIR; uriScheme defaults to "harness"
  readonly dataChannels: { getDataChannel<T>(sessionId: string, channelId: string): { sendData(data: T): Promise<void> } }; // Send real host data to the given worker's data channel
  readonly contributionsVersion: SyncedValueHost<string>; // Contributions version in current DI scope updated by scan or install
  installVsix(vsixPath: string, extensionsDir: string): Promise<ExtensionManifest>; // Sync running workers and notify connected UIs to refresh contributions
  scanExtensions(extensionsDir: string): Promise<ExtensionManifest[]>; // Add or replace discovered extensions and refresh UI; missing directories do not uninstall imported entries
  registerExtension(manifest: ExtensionManifest): Promise<void>; // Add or replace a single extension manifest and sync workers/UI
  unregisterExtension(extensionId: string): Promise<boolean>; // Unregister an extension by ID regardless of dependents and sync workers/UI
  hasExtension(extensionId: string): boolean; // Case-insensitive check for whether an extension ID is currently registered
  removeContentExtension(extensionId: string): Promise<boolean>; // Unregister content-only extension and refresh contributions; disk assets may re-register on next scan
  removeExtension(extensionId: string): Promise<boolean>; // Deactivate extension and dispose its subscriptions; returns false if other registered extensions depend on it
  getContributionRevision(): string; // Current contribution revision token for HTTP caching
  getExtensionPath(extensionId: string): Promise<string | undefined>; // Resolve installed extension root directory on disk
  getContributions(options?: { readonly lazyAssets?: boolean }): Promise<ExtensionContributionSnapshot[]>; // Shares single directory init with startup/scan/install; omits inlined icon/font assets when lazyAssets is true
  startSession(sessionId: string, workspaceRoots: readonly string[], initialState?: Record<string, unknown>, signal?: AbortSignal): Promise<void>; // Start given host (roots may be paths or serialized URIs); page retains multiple hosts per active workspace
  stopSession(sessionId: string): Promise<void>; // Wait for deactivate and subscription disposal, killing process on timeout
  activateByEvent(sessionId: string, event: string): Promise<void>;
  syncMcpProvider(sessionId: string, providerId: string): Promise<void>; // Update extension MCP definition on server
  dropMcpProvider(sessionId: string, providerId: string): void; // Release server registration for provider
  executeCommand<T = unknown>(sessionId: string, command: string, ...args: unknown[]): Promise<T>;
  executeCommandWithSignal<T = unknown>(sessionId: string, command: string, args: readonly unknown[], signal?: AbortSignal): Promise<T>; // Propagates cancellation to the worker request.
  registerMainThreadRouter(router: (sessionId: string, method: string, args: unknown[]) => Promise<{ handled: boolean; value?: unknown }>): () => void; // Server consumes matching requests; others forward to UI
  onMainThreadCall(
    handler: (sessionId: string, method: string, args: unknown[], requestId: string) => Promise<unknown>,
  ): () => void;
  resolveMainCall(requestId: string, result?: unknown, error?: string | Error): void; // Completes a worker-to-main call with a result or a bridge error.
}

const useExtHostStateSyncHandlers: () => void; // Register ExtHost StateSync handlers
const useExtHostLanguageModels: () => void; // Register main-thread language model router and session cleanup hook
const useExtHostRpcHandlers: () => void; // Register ExtHost RPC handlers
const useExtHostStreamHandlers: () => void; // Register ExtHost event stream handlers
const useExtHostBreakpointLanguages: () => void; // Sync extension-contributed breakpoint languages
const useExtHostLegacySecretMigration: () => void; // Register legacy extension secret migration command
const useExtHostAppearanceSettingsSlot: () => void; // Register appearance settings slot
const useExtHostProgressOverlaySlot: () => void; // Register status bar progress slot
const useExtHostViewProgressSlot: () => void; // Register view progress slot
const useExtHostChatInputNotificationsSlot: () => void; // Register chat input notifications slot
const useExtHostChatStatusItemsSlot: () => void; // Register chat status items slot
const useExtHostWebviewTabRenderer: () => void; // Register Webview tab renderer
const useExtHostCustomEditors: () => void; // Open matching files with extension custom editors and add Open With menu
const useExtHostCommentsPanel: () => void; // Register Comments panel
const useExtHostQuickAccess: () => void; // Register QuickAccess extension commands and Walkthroughs
const useExtHostViewContainers: () => void; // Sync extension-contributed view container panels
const useExtHostFileDecorations: () => void; // Contributes Explorer and editor tab file decorations
const useExtHostKeybindings: () => void; // Sync extension keybindings
const useExtHostExplorerContextMenu: () => void; // Contribute explorer context menu
const useExtHostScmContextMenu: () => void; // Contribute SCM context and title menus
const useExtHostEditorTitleContextMenu: () => void; // Contribute editor tab title context menu
const useExtHostEditorTitleActions: () => void; // Contribute editor title navigation buttons
const useExtHostStatusBarItems: () => void; // Sync extension static status bar items
const useExtHostEditorContextMenus: () => void; // Mount Monaco editor context menus
const useExtHostContributions: () => void; // Bind contributed file icons, language resolvers, and theme updates
function handleWebviewResourceRequest(path: string, request: IncomingMessage, response: ServerResponse, access: HttpAccessControlService, serveResource: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Promise<boolean>; // Route and validate /api/vscode-webview-resource/ HTTP requests
function handleUriCallbackRequest(path: string, request: IncomingMessage, response: ServerResponse, access: HttpAccessControlService, serveCallback: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Promise<boolean>; // Route and authorize /api/vscode-uri-callback/ HTTP requests
function copyFileSearchExecutable(directory: URL): Promise<void>; // Copies the platform's ripgrep binary into the web distribution.

const ExtHostStateSyncContract: StateSyncContract<{
  contributionsVersion: StateSyncValueEndpoint<z.ZodString, true>;
}>;

interface ExtHostMainCallEvent {
  sessionId: string;
  requestId: string;
  method: string;
  args: unknown[];
}

type ExtHostEvent = ExtHostMainCallEvent | { readonly ready: true };
function events(input: { sessionId: string }, signal?: AbortSignal): AsyncIterable<ExtHostEvent>; // Call startSession after ready; closing stream disposes host

interface AuthenticationSession {
  readonly id: string;
  readonly accessToken: string;
  readonly idToken?: string;
  readonly account: AuthenticationSessionAccountInformation;
  readonly scopes: readonly string[];
  readonly authorizationServer?: Uri;
}
interface AuthenticationProvider { // Extension-implemented auth provider
  readonly onDidChangeSessions: Event<{
    added?: readonly AuthenticationSession[];
    removed?: readonly AuthenticationSession[];
    changed?: readonly AuthenticationSession[];
  }>;
  getSessions(scopes: readonly string[] | undefined, options: AuthenticationProviderSessionOptions): PromiseLike<readonly AuthenticationSession[]>;
  createSession(scopes: readonly string[], options: AuthenticationProviderSessionOptions): PromiseLike<AuthenticationSession>;
  removeSession(sessionId: string): PromiseLike<void>;
}

interface AuthenticationProviderSessionOptions {
  account?: { readonly id: string; readonly label: string };
}

interface AuthenticationGetSessionOptions extends AuthenticationProviderSessionOptions {
  createIfNone?: boolean | { detail?: string };
  forceNewSession?: boolean | { detail?: string };
  silent?: boolean;
  clearSessionPreference?: boolean;
}

namespace authentication {
  const onDidChangeSessions: Event<{ provider: { id: string; label: string } }>;
  function registerAuthenticationProvider(id: string, label: string, provider: AuthenticationProvider, options?: { supportsMultipleAccounts?: boolean }): Disposable;
  function getSession(providerId: string, scopes: readonly string[], options: AuthenticationGetSessionOptions & { createIfNone: true | { detail?: string } }): Promise<AuthenticationSession>;
  function getSession(providerId: string, scopes: readonly string[], options: AuthenticationGetSessionOptions & { forceNewSession: true | { detail?: string } }): Promise<AuthenticationSession>;
  function getSession(providerId: string, scopes: readonly string[], options?: AuthenticationGetSessionOptions): Promise<AuthenticationSession | undefined>;
  function getAccounts(providerId: string): Promise<readonly { id: string; label: string }[]>;
}

type McpServerDefinition = McpStdioServerDefinition | McpHttpServerDefinition;
type ProviderResult<T> = T | null | undefined | PromiseLike<T | null | undefined>;

interface McpServerDefinitionProvider<T extends McpServerDefinition = McpServerDefinition> { // Extension-implemented MCP provider
  readonly onDidChangeMcpServerDefinitions?: Event<void>;
  provideMcpServerDefinitions(token: CancellationToken): ProviderResult<readonly T[]>;
  resolveMcpServerDefinition?(server: T, token: CancellationToken): ProviderResult<T>;
}

namespace lm {
  const onDidChangeChatModels: Event<void>;
  function selectChatModels(selector?: { id?: string; vendor?: string; family?: string; version?: string }): Promise<readonly LanguageModelChat[]>;
  function registerLanguageModelChatProvider(vendor: string, provider: LanguageModelChatProvider): Disposable;
  function registerMcpServerDefinitionProvider<T extends McpServerDefinition>(id: string, provider: McpServerDefinitionProvider<T>): Disposable;
  const tools: readonly { name: string; description: string; inputSchema?: object; tags: readonly string[] }[];
  function registerTool<T>(name: string, tool: LanguageModelTool<T>): Disposable;
  function invokeTool(name: string, options: { input: unknown; toolInvocationToken?: unknown }, token?: CancellationToken): Promise<LanguageModelToolResult>;
}

interface LanguageModelChat {
  readonly id: string;
  readonly vendor: string;
  readonly name: string;
  readonly family: string;
  readonly version: string;
  readonly maxInputTokens: number;
  sendRequest(messages: LanguageModelChatMessage[], options?: LanguageModelChatRequestOptions, token?: CancellationToken): Promise<{ stream: AsyncIterable<LanguageModelResponsePart>; text: AsyncIterable<string> }>;
  countTokens(text: string | LanguageModelChatMessage, token?: CancellationToken): Promise<number>;
}
interface LanguageModelChatProvider<T = LanguageModelChatInformation> { // Extension implements model enumeration, streaming responses, and real tokenizer
  readonly onDidChangeLanguageModelChatInformation?: Event<void>;
  provideLanguageModelChatInformation(options: { silent: boolean }, token: CancellationToken): ProviderResult<T[]>;
  provideLanguageModelChatResponse(model: T, messages: readonly LanguageModelChatMessage[], options: LanguageModelChatRequestOptions, progress: { report(part: LanguageModelResponsePart): void }, token: CancellationToken): PromiseLike<void>;
  provideTokenCount(model: T, text: string | LanguageModelChatMessage, token: CancellationToken): PromiseLike<number>;
}

interface LanguageModelTool<T> { // Extension-implemented tool callback; calls requiring confirmation must go through confirmation UI
  invoke(options: { input: T; toolInvocationToken?: unknown }, token: CancellationToken): ProviderResult<LanguageModelToolResult>;
  prepareInvocation?(options: { input: T }, token: CancellationToken): ProviderResult<{ confirmationMessages?: unknown }>;
}

interface SecretStorage {
  keys(): Promise<string[]>; // Lists the extension’s stored secret keys.
  readonly onDidChange: Event<{ readonly key: string }>; // Reports committed changes to workers of the same profile and extension.
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

interface ExtensionContext {
  readonly secrets: SecretStorage; // Encrypted server-side storage shared by the extension's workspaces.
  readonly globalStorageUri: Uri;
  readonly storageUri: Uri | undefined; // Undefined when no workspace is open
  readonly logUri: Uri;
  readonly environmentVariableCollection: EnvironmentVariableCollection;
}

interface EnvironmentVariableCollection extends Iterable<[string, EnvironmentVariableMutator]> {
  persistent: boolean;
  description: string | MarkdownString | undefined;
  replace(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void;
  append(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void;
  prepend(variable: string, value: string, options?: EnvironmentVariableMutatorOptions): void;
  get(variable: string): EnvironmentVariableMutator | undefined;
  delete(variable: string): void;
  clear(): void;
  forEach(callback: (variable: string, mutator: EnvironmentVariableMutator, collection: EnvironmentVariableCollection) => void, thisArg?: unknown): void;
  getScoped(scope: { workspaceFolder?: WorkspaceFolder }): EnvironmentVariableCollection;
}

interface TelemetrySender { // Extension-implemented telemetry sender
  sendEventData(eventName: string, data?: Record<string, unknown>): void;
  sendErrorData(error: Error, data?: Record<string, unknown>): void;
  flush?(): void | PromiseLike<void>;
}

namespace env {
  const uriScheme: string;
  function getDataChannel<T>(channelId: string): { readonly onDidReceiveData: Event<{ data: T }> };
  const power: Power; // Web uses VS Code BrowserPowerService defaults; does not fake native power events
  const isTelemetryEnabled: boolean;
  const logLevel: LogLevel;
  const onDidChangeTelemetryEnabled: Event<boolean>;
  const onDidChangeLogLevel: Event<LogLevel>;
  const isMeteredConnection: boolean;
  const onDidChangeMeteredConnection: Event<boolean>;
  function createTelemetryLogger(sender: TelemetrySender, options?: { additionalCommonProperties?: Record<string, unknown>; ignoreBuiltInCommonProperties?: boolean; ignoreUnhandledErrors?: boolean }): TelemetryLogger;
  function asExternalUri(target: Uri): Promise<Uri>; // HTTP(S) returned verbatim; current browser host returns unsupported URI for Harness callbacks.
  function openExternal(target: Uri, options?: { allowContributedOpeners?: boolean | string }): Promise<boolean>; // Harness URIs are dispatched by the active extension host.
}

interface Power {
  readonly onDidSuspend: Event<void>;
  readonly onDidResume: Event<void>;
  readonly onDidChangeOnBatteryPower: Event<boolean>;
  readonly onDidChangeThermalState: Event<"unknown" | "nominal" | "fair" | "serious" | "critical">;
  readonly onDidChangeSpeedLimit: Event<number>;
  readonly onWillShutdown: Event<void>;
  readonly onDidLockScreen: Event<void>;
  readonly onDidUnlockScreen: Event<void>;
  getSystemIdleState(idleThresholdSeconds: number): Promise<"active" | "idle" | "locked" | "unknown">;
  getSystemIdleTime(): Promise<number>;
  getCurrentThermalState(): Promise<"unknown" | "nominal" | "fair" | "serious" | "critical">;
  isOnBatteryPower(): Promise<boolean>;
  startPowerSaveBlocker(type: "prevent-app-suspension" | "prevent-display-sleep"): Promise<{ readonly id: number; readonly isStarted: boolean; dispose(): void }>;
}

namespace window {
  function createChatStatusItem(id: string): ChatStatusItem;
  function createInputBox(): InputBox; // Mutable text input; acceptance leaves visibility under caller control.
  function createQuickPick<T extends QuickPickItem>(): QuickPick<T>; // Mutable picker; acceptance keeps it open until hide or dispose.
  function showQuickPick<T extends string | QuickPickItem>(items: readonly T[] | PromiseLike<readonly T[]>, options: QuickPickOptions & { canPickMany: true }, token?: CancellationToken): Promise<T[] | undefined>;
  function showQuickPick<T extends string | QuickPickItem>(items: readonly T[] | PromiseLike<readonly T[]>, options?: QuickPickOptions, token?: CancellationToken): Promise<T | undefined>;
  function showWorkspaceFolderPick(options?: WorkspaceFolderPickOptions): Promise<WorkspaceFolder | undefined>;
  function showInputBox(options?: InputBoxOptions, token?: CancellationToken): Promise<string | undefined>; // The worker validates input as it changes.
  function createOutputChannel(name: string, languageId?: string): OutputChannel;
  function createOutputChannel(name: string, options: { log: true }): LogOutputChannel;
  function createWebviewPanel(viewType: string, title: string, showOptions?: number | { viewColumn?: number; preserveFocus?: boolean }, options?: WebviewOptions & { retainContextWhenHidden?: boolean; enableFindWidget?: boolean }): WebviewPanel;
  function registerWebviewPanelSerializer(viewType: string, serializer: WebviewPanelSerializer): Disposable;
  function registerWebviewViewProvider(viewId: string, provider: WebviewViewProvider, options?: { webviewOptions?: { retainContextWhenHidden?: boolean } }): Disposable;
  function registerProfileContentHandler(id: string, handler: ProfileContentHandler): Disposable;
  function registerExternalUriOpener(id: string, opener: ExternalUriOpener, metadata: { schemes: readonly string[]; label: string }): Disposable;
  function registerCustomEditorProvider(viewType: string, provider: CustomEditorProvider, options?: { webviewOptions?: { retainContextWhenHidden?: boolean; enableFindWidget?: boolean }; supportsMultipleEditorsPerDocument?: boolean }): Disposable;
  function showOpenDialog(options?: OpenDialogOptions): Promise<Uri[] | undefined>; // Selects resources on the host file system.
  function showSaveDialog(options?: SaveDialogOptions): Promise<Uri | undefined>; // Selects a host file path for saving.
  const linkPresentationRules: readonly { id: string; kind: string; uriPattern: RegExp }[];
  const onDidChangeLinkPresentationRules: Event<void>;
  function registerLinkPresentationProvider(id: string, provider: LinkPresentationProvider): Disposable;
  function createLinkPresentationWatcher(id: string, resource: Uri): LinkPresentationWatcher;
}

namespace commands {
  function executeCommand(command: "revealInExplorer", uri: Uri): Promise<boolean>; // Reveals in native Files tree without opening editor; returns false if not locatable.
  function executeCommand(command: "editor.action.sourceAction", args?: unknown): Promise<void>; // Delegates to native source action of current editor
  function executeCommand(command: "editor.action.triggerSuggest"): Promise<void>; // Triggers suggest only when current editor text input has focus
  function executeCommand(command: "vscode.openWith", uri: Uri, notebookType: string): Promise<void>; // Opens registered notebook in read-only cell/saved-output view using message-channel-free renderer.
  function executeCommand(command: "harness.notebook.preview"): Promise<void>; // Previews saved outputs of current .ipynb from command palette; no editing or execution.
}

interface WorkspaceFolderPickOptions {
  placeHolder?: string;
  ignoreFocusOut?: boolean;
}

interface OpenDialogOptions {
  readonly defaultUri?: Uri;
  readonly openLabel?: string;
  readonly canSelectFiles?: boolean;
  readonly canSelectFolders?: boolean;
  readonly canSelectMany?: boolean;
  readonly filters?: Readonly<Record<string, readonly string[]>>;
  readonly title?: string;
}
interface SaveDialogOptions {
  readonly defaultUri?: Uri;
  readonly saveLabel?: string;
  readonly filters?: Readonly<Record<string, readonly string[]>>;
  readonly title?: string;
}

interface WebviewView {
  readonly viewType: string;
  readonly webview: Webview;
  title?: string;
  readonly visible: boolean;
  readonly onDidChangeVisibility: Event<void>;
  readonly onDidDispose: Event<void>;
  show(preserveFocus?: boolean): void;
}

// Extensible interface: extension initializes view and cancels work when view closes.
interface WebviewViewProvider {
  resolveWebviewView(view: WebviewView, context: { readonly state: unknown }, token: CancellationToken): PromiseLike<void> | void;
}

interface WebviewOptions { enableScripts?: boolean; localResourceRoots?: readonly Uri[] }
interface WebviewPanelSerializer { // Extension-implemented panel restore callback
  deserializeWebviewPanel(panel: WebviewPanel, state: unknown): void | PromiseLike<void>;
}
namespace commands {
  function executeCommand(command: "vscode.openWith", resource: Uri, viewType: string, options?: ViewColumn | TextDocumentShowOptions): Promise<void>;
}
interface CustomEditorProvider { // Extension-implemented text editor or readonly custom document renderer
  resolveCustomTextEditor?(document: TextDocument, panel: WebviewPanel, token: CancellationToken): void | PromiseLike<void>;
  openCustomDocument?(uri: Uri, context: { backupId?: string; untitledDocumentData?: Uint8Array }, token: CancellationToken): CustomDocument | PromiseLike<CustomDocument>;
  resolveCustomEditor?(document: CustomDocument, panel: WebviewPanel, token: CancellationToken): void | PromiseLike<void>;
}
interface LinkPresentationProvider { // Extension-implemented declarative URI presentation provider
  provideLinkPresentationWatcher(resource: Uri, token: CancellationToken): LinkPresentationWatcher;
}
interface LinkPresentationWatcher {
  readonly presentation: unknown;
  readonly onDidChangePresentation: Event<void>;
  dispose(): void;
}
interface ProfileContentHandler { // Extension-implemented profile import/export storage
  readonly name: string;
  readonly description?: string;
  readProfile(idOrUri: string | Uri, token: CancellationToken): PromiseLike<string | null>;
  saveProfile(name: string, content: string, token: CancellationToken): PromiseLike<{ id: string; link: Uri } | null>;
}
interface UriHandler {
  // Extension receives only Harness URIs whose authority matches its own extension ID.
  handleUri(uri: Uri): ProviderResult<void>;
}
namespace window {
  function registerUriHandler(handler: UriHandler): Disposable;
}

interface ExternalUriOpener { // Extension-implemented HTTP resource opener
  canOpenExternalUri(uri: Uri, token: CancellationToken): number | PromiseLike<number>;
  openExternalUri(uri: Uri, context: { sourceUri: Uri }, token: CancellationToken): void | PromiseLike<void>;
}
interface ChatOutputRenderer { // Extension-implemented output renderer; host invokes by viewType
  renderChatOutput(data: { mime: string; value: Uint8Array }, view: Pick<WebviewPanel, "webview" | "onDidDispose">, context: unknown, token: CancellationToken): PromiseLike<void>;
}
namespace chat {
  const onDidDisposeChatSession: Event<string>; // Inert while ChatParticipant support is disabled.
  function createInputNotification(id: string): ChatInputNotification;
  function createChatParticipant(id: string, handler: ChatRequestHandler): ChatParticipant; // Warns and returns an inert participant.
  function registerChatOutputRenderer(viewType: string, renderer: ChatOutputRenderer): Disposable;
}

interface ChatInputNotification {
  readonly id: string;
  severity: ChatInputNotificationSeverity;
  message: string;
  description?: string;
  actions: readonly { label: string; commandId: string; commandArgs?: unknown[] }[];
  dismissible: boolean;
  autoDismissOnMessage: boolean;
  sessionTypes?: readonly string[];
  show(): void;
  hide(): void;
  dispose(): void;
}

interface ChatStatusItem {
  readonly id: string;
  title: string | { label: string; link: string; helpText?: string };
  description: string;
  detail?: string;
  tooltip?: string;
  show(): void;
  hide(): void;
  dispose(): void;
}

namespace comments {
  function createCommentController(id: string, label: string): CommentController;
}

interface CommentController {
  readonly id: string;
  readonly label: string;
  readonly activeCommentThread: CommentThread | undefined;
  readonly activeComment: Comment | undefined;
  options?: { prompt?: string; placeHolder?: string };
  createCommentThread(uri: Uri, range: Range | undefined, comments: readonly Comment[]): CommentThread;
  dispose(): void;
}

interface CommentThread {
  readonly uri: Uri;
  range: Range | undefined;
  comments: readonly Comment[];
  collapsibleState: CommentThreadCollapsibleState;
  canReply: boolean | { name: string };
  contextValue?: string;
  label?: string;
  state?: CommentThreadState;
  reveal(comment?: Comment, options?: { focus?: CommentThreadFocus }): Promise<void>;
  hide(): Promise<void>;
  dispose(): void;
}

interface ChatParticipant {
  requestHandler: ChatRequestHandler;
  followupProvider?: ChatFollowupProvider;
  titleProvider?: ChatTitleProvider;
  summarizer?: ChatSummarizer;
  readonly onDidReceiveFeedback: Event<ChatResultFeedback>;
  readonly onDidPerformAction: Event<ChatUserActionEvent>;
  dispose(): void;
}
interface ChatResponseStream {
  push(part: ChatResponsePart): ChatResponseStream;
  markdown(value: string | MarkdownString): ChatResponseStream;
  thinkingProgress(delta: { text?: string | string[]; id?: string; metadata?: Record<string, unknown> }): ChatResponseStream;
}

namespace commands {
  function executeCommand(command: "vscode.executeSelectionRangeProvider", uri: Uri, positions: readonly Position[]): Promise<SelectionRange[]>;
  function executeCommand(
    command: "vscode.executeCodeActionProvider",
    uri: Uri,
    range: Range | Selection,
    kind?: string,
    itemResolveCount?: number,
  ): Promise<(CodeAction | Command)[]>;
  function executeCommand(command: "vscode.open", resource: Uri | string, columnOrOptions?: ViewColumn | TextDocumentShowOptions, label?: string): Promise<void>;
  function executeCommand(command: "vscode.executeImplementationProvider", uri: Uri, position: Position): Promise<(Location | LocationLink)[]>;
  function executeCommand(command: "vscode.prepareTypeHierarchy", uri: Uri, position: Position): Promise<TypeHierarchyItem[]>;
  function executeCommand(command: "vscode.provideSupertypes" | "vscode.provideSubtypes", item: TypeHierarchyItem): Promise<TypeHierarchyItem[]>;
  function executeCommand(command: "vscode.executeReferenceProvider", uri: Uri, position: Position): Promise<Location[]>;
}

namespace commands {
  function executeCommand(command: "vscode.executeFormatDocumentProvider", uri: Uri, options?: FormattingOptions): Promise<TextEdit[] | undefined>;
  function executeCommand(command: "vscode.executeFormatRangeProvider", uri: Uri, range: Range, options?: FormattingOptions): Promise<TextEdit[] | undefined>;
  function executeCommand(command: "vscode.executeFormatOnTypeProvider", uri: Uri, position: Position, character: string, options?: FormattingOptions): Promise<TextEdit[] | undefined>;
}

namespace l10n {
  const bundle: Record<string, string> | undefined; // Loaded from the calling extension's manifest-declared bundle directory.
  const uri: Uri | undefined; // URI of the loaded bundle.
  function t(message: string, ...args: (string | number | boolean)[]): string;
  function t(message: string, args: Record<string, string | number | boolean>): string;
  function t(options: { message: string; args?: readonly (string | number | boolean)[] | Record<string, string | number | boolean>; comment: string | readonly string[] }): string;
}
namespace window {
  const activeColorTheme: ColorTheme;
  const onDidChangeActiveColorTheme: Event<ColorTheme>;
  const state: WindowState;
  const onDidChangeWindowState: Event<WindowState>;
  const tabGroups: TabGroupsData;
  const onDidChangeTextEditorDiffInformation: Event<{ textEditor: HostTextEditor; diffInformation: HostTextEditor["diffInformation"] }>;
  const onDidChangeTextEditorVisibleRanges: Event<{ textEditor: HostTextEditor; visibleRanges: readonly Range[] }>;
  const onDidChangeTextEditorViewColumn: Event<{ textEditor: HostTextEditor; viewColumn: number | undefined }>;
  const onDidChangeTextEditorOptions: Event<{ textEditor: HostTextEditor; options: TextEditorOptions }>;
}

class HostTextEditor {
  options: TextEditorOptions;
  readonly diffInformation: readonly TextEditorDiffInformation[] | undefined; // Present only for a supplied diff snapshot.
  insertSnippet(snippet: SnippetString, location?: Position | Range | readonly Position[] | readonly Range[], options?: { undoStopBefore?: boolean; undoStopAfter?: boolean }): Promise<boolean>;
}

function readExtensionContributions(manifests: readonly ExtensionManifest[]): Promise<ExtensionContributionSnapshot[]>; // Reads declared resources within each extension directory.
```

```ts
namespace commands {
  function executeCommand(
    command: "vscode.executeCompletionItemProvider",
    uri: Uri,
    position: Position,
    triggerCharacter?: string,
    itemResolveCount?: number,
  ): Promise<CompletionList>;
  function executeCommand(
    command: "vscode.executeDefinitionProvider" | "vscode.executeTypeDefinitionProvider",
    uri: Uri,
    position: Position,
  ): Promise<(Location | LocationLink)[]>;
  function executeCommand(command: "vscode.executeInlineValueProvider", uri: Uri, range: Range, context: InlineValueContext): Promise<InlineValue[]>;
  function executeCommand(command: "vscode.executeDocumentSymbolProvider", uri: Uri): Promise<(SymbolInformation & DocumentSymbol)[] | undefined>;
  function executeCommand(command: "vscode.executeDocumentHighlights", uri: Uri, position: Position): Promise<DocumentHighlight[] | undefined>;
  function executeCommand(command: "vscode.executeHoverProvider", uri: Uri, position: Position): Promise<Hover[]>;
  function executeCommand(command: "vscode.executeCodeLensProvider", uri: Uri, itemResolveCount?: number): Promise<CodeLens[]>;
  function executeCommand(command: "vscode.executeDocumentColorProvider", uri: Uri): Promise<ColorInformation[]>;
  function executeCommand(command: "vscode.executeDeclarationProvider", uri: Uri, position: Position): Promise<(Location | LocationLink)[]>;
  function executeCommand(command: "vscode.executeSignatureHelpProvider", uri: Uri, position: Position, triggerCharacter?: string): Promise<SignatureHelp | undefined>;
  function executeCommand(command: "vscode.prepareRename", uri: Uri, position: Position): Promise<{ range: Range; placeholder: string } | undefined>;
  function executeCommand(command: "vscode.executeDocumentRenameProvider", uri: Uri, position: Position, newName: string): Promise<WorkspaceEdit>;
  function executeCommand(command: "vscode.executeColorPresentationProvider", color: Color, context: { uri: Uri; range: Range }): Promise<ColorPresentation[]>;
  function executeCommand(command: "vscode.executeInlayHintProvider", uri: Uri, range: Range): Promise<InlayHint[]>;
  function executeCommand(command: "vscode.executeLinkProvider", uri: Uri, linkResolveCount?: number): Promise<DocumentLink[]>;
  function executeCommand(command: "vscode.executeFoldingRangeProvider", uri: Uri): Promise<FoldingRange[]>;
}

// Extensible interface: extension provides workspace symbols and on-demand location resolution.
interface WorkspaceSymbolProvider<T extends SymbolInformation = SymbolInformation> {
  provideWorkspaceSymbols(query: string, token: CancellationToken): ProviderResult<T[]>;
  resolveWorkspaceSymbol?(symbol: T, token: CancellationToken): ProviderResult<T>;
}

namespace languages {
  function setTextDocumentLanguage(document: TextDocument, languageId: string): Promise<TextDocument>;
  function getLanguages(): Promise<string[]>; // Language IDs currently registered in Monaco.
  function match(selector: DocumentSelector, document: TextDocument): number; // Supports document matching for actual notebook cells.
  function setLanguageConfiguration(language: string, configuration: LanguageConfiguration): Disposable;
  function createDiagnosticCollection(name?: string): DiagnosticCollection;
  function getDiagnostics(uri: Uri): Diagnostic[]; // Includes diagnostics from the editor and extension collections.
  function getDiagnostics(): [Uri, Diagnostic[]][];
  const onDidChangeDiagnostics: Event<{ uris: readonly Uri[] }>;
  function createLanguageStatusItem(id: string, selector: DocumentSelector): LanguageStatusItem; // Displays status of matching documents in status bar.
  function registerCompletionItemProvider(selector: DocumentSelector, provider: CompletionItemProvider, ...triggerCharacters: string[]): Disposable;
  function registerHoverProvider(selector: DocumentSelector, provider: HoverProvider): Disposable;
  function registerDefinitionProvider(selector: DocumentSelector, provider: DefinitionProvider): Disposable;
  function registerDeclarationProvider(selector: DocumentSelector, provider: DeclarationProvider): Disposable;
  function registerReferenceProvider(selector: DocumentSelector, provider: ReferenceProvider): Disposable;
  function registerImplementationProvider(selector: DocumentSelector, provider: ImplementationProvider): Disposable;
  function registerTypeDefinitionProvider(selector: DocumentSelector, provider: TypeDefinitionProvider): Disposable;
  function registerSelectionRangeProvider(selector: DocumentSelector, provider: SelectionRangeProvider): Disposable;
  function registerLinkedEditingRangeProvider(selector: DocumentSelector, provider: LinkedEditingRangeProvider): Disposable;
  function registerOnTypeFormattingEditProvider(selector: DocumentSelector, provider: OnTypeFormattingEditProvider, firstTriggerCharacter: string, ...moreTriggerCharacters: string[]): Disposable;
  function registerDocumentSemanticTokensProvider(selector: DocumentSelector, provider: DocumentSemanticTokensProvider, legend: SemanticTokensLegend): Disposable;
  function registerDocumentRangeSemanticTokensProvider(selector: DocumentSelector, provider: DocumentRangeSemanticTokensProvider, legend: SemanticTokensLegend): Disposable;
  function registerCodeLensProvider(selector: DocumentSelector, provider: CodeLensProvider): Disposable; // Preserves original objects for resolve and command args; clears cache on list disposal.
  function registerWorkspaceSymbolProvider<T extends SymbolInformation>(provider: WorkspaceSymbolProvider<T>): Disposable; // Queried and deduplicated by vscode.executeWorkspaceSymbolProvider without resolving deferred locations.
  function registerCallHierarchyProvider(selector: DocumentSelector, provider: CallHierarchyProvider): Disposable;
  function registerInlineValuesProvider(selector: DocumentSelector, provider: InlineValuesProvider): Disposable;
  function registerTypeHierarchyProvider(selector: DocumentSelector, provider: TypeHierarchyProvider): Disposable;
  function registerMultiDocumentHighlightProvider(selector: DocumentSelector, provider: MultiDocumentHighlightProvider): Disposable; // Internal call entry exists; editor multi-document highlight UI not yet wired.
  function registerDocumentPasteEditProvider(selector: DocumentSelector, provider: DocumentPasteEditProvider, metadata: DocumentPasteEditProviderMetadata): Disposable; // Internal call entry supports text; clipboard UI not yet wired.
  function registerDocumentDropEditProvider(selector: DocumentSelector, provider: DocumentDropEditProvider, metadata?: DocumentDropEditProviderMetadata): Disposable; // Internal call entry supports text; drag-and-drop UI not yet wired.
}

// Extensible interface: extension provides inline values for the current debug frame.
interface InlineValuesProvider {
  onDidChangeInlineValues?: Event<void>;
  provideInlineValues(document: TextDocument, viewPort: Range, context: InlineValueContext, token: CancellationToken): ProviderResult<InlineValue[]>;
}
// Extensible interface: extension provides type hierarchy root, supertypes, and subtypes.
interface TypeHierarchyProvider {
  prepareTypeHierarchy(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<TypeHierarchyItem | TypeHierarchyItem[]>;
  provideTypeHierarchySupertypes(item: TypeHierarchyItem, token: CancellationToken): ProviderResult<TypeHierarchyItem[]>;
  provideTypeHierarchySubtypes(item: TypeHierarchyItem, token: CancellationToken): ProviderResult<TypeHierarchyItem[]>;
}

// Extensible interface: extension provides call hierarchy nodes, callers, and callees.
interface CallHierarchyProvider {
  prepareCallHierarchy(document: TextDocument, position: Position, token: CancellationToken): ProviderResult<CallHierarchyItem | CallHierarchyItem[]>;
  provideCallHierarchyIncomingCalls(item: CallHierarchyItem, token: CancellationToken): ProviderResult<CallHierarchyIncomingCall[]>;
  provideCallHierarchyOutgoingCalls(item: CallHierarchyItem, token: CancellationToken): ProviderResult<CallHierarchyOutgoingCall[]>;
}

namespace commands {
  function executeCommand(command: "vscode.prepareCallHierarchy", uri: Uri, position: Position): Promise<CallHierarchyItem[]>;
  function executeCommand(command: "vscode.provideIncomingCalls", item: CallHierarchyItem): Promise<CallHierarchyIncomingCall[]>;
  function executeCommand(command: "vscode.provideOutgoingCalls", item: CallHierarchyItem): Promise<CallHierarchyOutgoingCall[]>;
}

interface TreeDataProvider<T> {
  // Extension-implemented tree node provider.
  readonly onDidChangeTreeData?: Event<T | undefined | null | void>;
  getTreeItem(element: T): ProviderResult<TreeItem>;
  getChildren(element?: T): ProviderResult<T[]>;
  getParent?(element: T): ProviderResult<T>; // Required by reveal().
}

interface TreeView<T> {
  title?: string;
  description?: string;
  message?: string;
  readonly selection: readonly T[];
  readonly visible: boolean;
  readonly onDidChangeSelection: Event<{ readonly selection: readonly T[] }>;
  readonly onDidChangeVisibility: Event<{ readonly visible: boolean }>;
  readonly onDidChangeCheckboxState: Event<{ readonly items: readonly [T, TreeItemCheckboxState][] }>;
  reveal(element: T, options?: TreeRevealOptions): Promise<void>;
  dispose(): void;
  readonly onDidExpandElement: Event<{ readonly element: T }>;
  readonly onDidCollapseElement: Event<{ readonly element: T }>;
}

interface TreeRevealOptions {
  readonly select?: boolean; // Defaults to true.
  readonly focus?: boolean; // Defaults to false.
  readonly expand?: boolean | number; // Expands at most three levels.
}

namespace window {
  function registerTreeDataProvider<T>(viewId: string, provider: TreeDataProvider<T>): Disposable;
  function createTreeView<T>(viewId: string, options: {
    treeDataProvider: TreeDataProvider<T>;
    canSelectMany?: boolean;
    manageCheckboxStateManually?: boolean; // When true, the extension controls parent and child checkbox updates.
  }): TreeView<T>;
}

interface TreeViewState {
  readonly viewId: string;
  setVisible(visible: boolean): void;
  readonly canSelectMany?: boolean;
  title?: string;
  description?: string;
  message?: string;
  selection?: string[];
  revision: number;
  focusRevision: number; // Focus request consumed by the tree panel.
  reveal?(request: TreeRevealRequest, locate: (index: number, parentId?: string) => Promise<string | undefined>): Promise<void>;
}

interface TreeRevealRequest {
  readonly requestId: string;
  readonly length: number;
  readonly revision: number;
  readonly select: boolean;
  readonly focus: boolean;
  readonly expand: number;
}

function createMainThreadTree(onOpen?: (viewId: string) => void): {
  reveal(viewId: string, request: TreeRevealRequest, locate: (index: number, parentId?: string) => Promise<string | undefined>): Promise<void>;
  readonly views: Map<string, TreeViewState>;
  handle(method: string, args: unknown[], onVisibility?: (viewId: string, visible: boolean) => void): boolean;
};
```

```ts
type ConfigurationScope = Uri | TextDocument | WorkspaceFolder | { readonly uri?: Uri; readonly languageId: string } | null;

interface ConfigurationChangeEvent {
  affectsConfiguration(section: string, scope?: ConfigurationScope): boolean;
}

interface WorkspaceConfiguration {
  get<T = unknown>(section: string, defaultValue?: T): T | undefined;
  has(section: string): boolean;
  inspect<T = unknown>(section: string): {
    key: string;
    defaultValue?: T;
    globalValue?: T;
    workspaceValue?: T;
    defaultLanguageValue?: T;
    globalLanguageValue?: T;
    workspaceLanguageValue?: T;
    languageIds?: string[];
  } | undefined;
  update(section: string, value: unknown, target?: ConfigurationTarget | boolean | null, overrideInLanguage?: boolean): Promise<void>; // Supports user and workspace language overrides.
  readonly [key: string]: unknown;
}

interface FileSystemWatcher extends Disposable {
  readonly ignoreCreateEvents: boolean;
  readonly ignoreChangeEvents: boolean;
  readonly ignoreDeleteEvents: boolean;
  readonly onDidCreate: Event<Uri>;
  readonly onDidChange: Event<Uri>;
  readonly onDidDelete: Event<Uri>;
}

interface TextSearchQuery {
  pattern: string;
  isMultiline?: boolean;
  isRegExp?: boolean;
  isCaseSensitive?: boolean;
  isWordMatch?: boolean;
}
interface FindTextInFilesOptions {
  include?: GlobPattern;
  exclude?: GlobPattern;
  useDefaultExcludes?: boolean;
  maxResults?: number;
  useIgnoreFiles?: boolean;
  useGlobalIgnoreFiles?: boolean;
  useParentIgnoreFiles?: boolean;
  followSymlinks?: boolean;
  encoding?: string;
  previewOptions?: { matchLines: number; charsPerLine: number };
  beforeContext?: number;
  afterContext?: number;
}
type TextSearchResult =
  | { uri: Uri; ranges: Range | Range[]; preview: { text: string; matches: Range | Range[] } }
  | { uri: Uri; text: string; lineNumber: number };

namespace workspace {
  function findTextInFiles(query: TextSearchQuery, callback: (result: TextSearchResult) => void, token?: CancellationToken): Promise<{ limitHit: boolean }>;
  function findTextInFiles(query: TextSearchQuery, options: FindTextInFilesOptions, callback: (result: TextSearchResult) => void, token?: CancellationToken): Promise<{ limitHit: boolean }>;
  function getConfiguration(section?: string, scope?: ConfigurationScope): WorkspaceConfiguration;
  const onDidChangeConfiguration: Event<ConfigurationChangeEvent>;
  const isTrusted: boolean;
  const onDidGrantWorkspaceTrust: Event<void>;
  const onDidChangeWorkspaceTrustedFolders: Event<void>;
  function isResourceTrusted(uri: Uri): Promise<boolean>;
  function registerFileSystemProvider(scheme: string, provider: FileSystemProvider, options?: { isCaseSensitive?: boolean; isReadonly?: boolean | MarkdownString }): Disposable;
  function registerFileSearchProvider(scheme: string, provider: FileSearchProvider): Disposable;
  function registerTextSearchProvider(scheme: string, provider: TextSearchProvider): Disposable;
  function registerTextDocumentContentProvider(scheme: string, provider: TextDocumentContentProvider): Disposable;
  function createFileSystemWatcher(
    globPattern: GlobPattern,
    ignoreCreateEvents?: boolean,
    ignoreChangeEvents?: boolean,
    ignoreDeleteEvents?: boolean,
  ): FileSystemWatcher; // Workspace watchers and local recursive RelativePattern watchers honor files.watcherExclude.
  const fs: FileSystem; // file scheme uses disk; harness-fs routes through host FsService; other schemes route to extension providers. Binary data passes verbatim; supports cross-provider copy/move. Writing files and creating dirs create missing parent dirs.
  const onWillCreateFiles: Event<FileWillCreateEvent>;
  const onDidCreateFiles: Event<FileCreateEvent>;
  const onWillRenameFiles: Event<FileWillRenameEvent>;
  const onDidRenameFiles: Event<FileRenameEvent>;
  const onWillDeleteFiles: Event<FileWillDeleteEvent>;
  const onDidDeleteFiles: Event<FileDeleteEvent>;
  function save(uri: Uri): Promise<Uri | undefined>; // Saves a file open in a Workbench editor.
  function saveAll(includeUntitled?: boolean): Promise<boolean>; // Saves dirty file editors in the active workspace.
  function applyEdit(edit: WorkspaceEdit): Promise<boolean>; // Executes text, file, and notebook edits in order; snippet-only batches support a single visible document, mixed or multi-resource batches are rejected as a whole; raw fs ops do not emit workspace file events.
  const onWillSaveTextDocument: Event<TextDocumentWillSaveEvent>;
  const notebookDocuments: readonly NotebookDocument[];
  const onDidOpenNotebookDocument: Event<NotebookDocument>;
  const onDidCloseNotebookDocument: Event<NotebookDocument>;
  const onDidChangeNotebookDocument: Event<NotebookDocumentChangeEvent>;
  const onWillSaveNotebookDocument: Event<NotebookDocumentWillSaveEvent>;
  const onDidSaveNotebookDocument: Event<NotebookDocument>;
  function registerNotebookSerializer(notebookType: string, serializer: NotebookSerializer, options?: NotebookDocumentContentOptions): Disposable;
  function openNotebookDocument(uri: Uri): Promise<NotebookDocument>;
  function openNotebookDocument(notebookType: string, content?: NotebookData): Promise<NotebookDocument>;
  function registerTimelineProvider(id: string, label: string, schemes: string | readonly string[], provider: TimelineProvider): Disposable; // Actual provider entry point; no timeline UI yet.
  function registerEditSessionIdentityProvider(scheme: string, provider: EditSessionIdentityProvider): Disposable;
  function registerTunnelProvider(provider: TunnelProvider, information?: TunnelInformation): Promise<Disposable>;
  function openTunnel(options: TunnelOptions): Promise<Tunnel>; // Calls real provider; login and remote forwarding require corresponding external service.
  const tunnels: Promise<readonly TunnelDescription[]>;
  const onDidChangeTunnels: Event<void>;
  function encode(content: string, options?: { readonly uri?: Uri; readonly encoding?: string }): Promise<Uint8Array>;
  function decode(content: Uint8Array, options?: { readonly uri?: Uri; readonly encoding?: string }): Promise<string>;
}

interface TextDocumentWillSaveEvent {
  readonly document: TextDocument;
  readonly reason: TextDocumentSaveReason;
  waitUntil(thenable: PromiseLike<unknown>): void; // Accepts text edits or a delay during dispatch.
}

interface FileSystemProvider {
  // Extension-implemented filesystem ops; unimplemented ops return FileSystemError.
  readonly onDidChangeFile: Event<readonly FileChangeEvent[]>;
  watch(uri: Uri, options: { recursive: boolean; excludes: string[] }): Disposable;
  stat(uri: Uri): ProviderResult<FileStat>;
  readDirectory(uri: Uri): ProviderResult<[string, FileType][]>;
  readFile(uri: Uri): ProviderResult<Uint8Array>;
  writeFile(uri: Uri, content: Uint8Array, options: { create: boolean; overwrite: boolean }): ProviderResult<void>;
  createDirectory(uri: Uri): ProviderResult<void>;
  delete(uri: Uri, options: { recursive: boolean }): ProviderResult<void>;
  rename(oldUri: Uri, newUri: Uri, options: { overwrite: boolean }): ProviderResult<void>;
  copy?(source: Uri, destination: Uri, options: { overwrite: boolean }): ProviderResult<void>;
}

interface ProgressOptions {
  location: ProgressLocation | { viewId: string };
  title?: string;
  cancellable?: boolean;
}

namespace window {
  function withProgress<R>(
    options: ProgressOptions,
    task: (progress: { report(value: { message?: string; increment?: number }): void }, token: CancellationToken) => PromiseLike<R>,
  ): Promise<R>;
}

interface NotebookSerializer {
  // Extension defines binary serialization format for notebooks.
  deserializeNotebook(content: Uint8Array, token: CancellationToken): ProviderResult<NotebookData>;
  serializeNotebook(data: NotebookData, token: CancellationToken): ProviderResult<Uint8Array>;
}

interface NotebookDocumentContentOptions {
  transientOutputs?: boolean;
  transientCellMetadata?: Record<string, boolean>;
  transientDocumentMetadata?: Record<string, boolean>;
}

interface NotebookContentProviderInfo {
  viewType: string;
  displayName: string;
  filenamePattern: { include: string; exclude: string }[];
  options: Required<NotebookDocumentContentOptions>;
}

namespace commands {
  function executeCommand(command: "vscode.resolveNotebookContentProviders"): Promise<NotebookContentProviderInfo[]>;
}

interface TaskProvider {
  // Extensible interface: extension provides tasks and on-demand task resolution.
  provideTasks(token: CancellationToken): ProviderResult<Task[]>;
  resolveTask?(task: Task, token: CancellationToken): ProviderResult<Task>;
}

namespace tasks {
  const taskExecutions: readonly TaskExecution[];
  const onDidStartTask: Event<TaskStartEvent>;
  const onDidEndTask: Event<TaskEndEvent>;
  const onDidStartTaskProcess: Event<TaskProcessStartEvent>;
  const onDidEndTaskProcess: Event<TaskProcessEndEvent>;
  function registerTaskProvider(type: string, provider: TaskProvider): Disposable; // Multiple providers can be registered independently for the same type.
  function fetchTasks(filter?: { type?: string }): Promise<Task[]>;
  function executeTask(task: Task): Promise<TaskExecution>; // Real PTY process; supports named problem pattern/matcher diagnostics.
}

namespace commands {
  function executeCommand(command: "workbench.action.terminal.newWithProfile"): Promise<void>;
}

interface TerminalProfileProvider {
  // Extension provides process launch options when user selects a contributed profile.
  provideTerminalProfile(token: CancellationToken): ProviderResult<TerminalProfile | TerminalOptions>;
}

namespace window {
  const terminals: readonly Terminal[];
  const activeTerminal: Terminal | undefined;
  const onDidOpenTerminal: Event<Terminal>;
  const onDidCloseTerminal: Event<Terminal>;
  const onDidChangeActiveTerminal: Event<Terminal | undefined>;
  const onDidChangeTerminalState: Event<Terminal>;
  const onDidChangeTerminalShellIntegration: Event<never>; // Native PTY has no shell integration yet; subscribable without firing.
  function createTerminal(options: TerminalOptions): Terminal;
  function registerTerminalLinkProvider<T extends TerminalLink>(provider: TerminalLinkProvider<T>): Disposable;
  function registerTerminalProfileProvider(id: string, provider: TerminalProfileProvider): Disposable; // Select extension-contributed process terminal profiles via command palette.
  function registerTerminalCompletionProvider(provider: TerminalCompletionProvider, ...triggerCharacters: string[]): Disposable; // Real provider call; terminal completion UI not yet wired.
}

interface TerminalLinkProvider<T extends TerminalLink = TerminalLink> { // Extension-defined links for an unwrapped output line.
  provideTerminalLinks(context: { line: string; terminal: Terminal }, token: CancellationToken): ProviderResult<T[]>;
  handleTerminalLink(link: T): ProviderResult<void>;
}

interface TerminalOptions {
  name?: string;
  cwd?: string | Uri;
  env?: Record<string, string | null>;
  strictEnv?: boolean; // Skip inherited environment variables and environment variable collections.
  shellPath?: string;
  shellArgs?: string[];
}
interface StatusBarItem {
  readonly id: string;
  readonly alignment: StatusBarAlignment;
  readonly priority: number | undefined;
  name: string | undefined;
  text: string;
  tooltip: string | MarkdownString | undefined;
  color: string | ThemeColor | undefined;
  backgroundColor: ThemeColor | undefined;
  command: string | Command | undefined;
  accessibilityInformation: { label: string; role?: string } | undefined;
  show(): void;
  hide(): void;
  dispose(): void;
}

namespace window {
  function createStatusBarItem(alignment?: StatusBarAlignment, priority?: number): StatusBarItem;
  function createStatusBarItem(id: string, alignment?: StatusBarAlignment, priority?: number): StatusBarItem;
  function setStatusBarMessage(text: string, hideWhen?: number | PromiseLike<unknown>): Disposable;
}

interface DebugConfiguration {
  // Extensions may add configuration fields per debugger type.
  type: string;
  name: string;
  request: string;
  [key: string]: unknown;
}

namespace debug {
  const activeDebugSession: DebugSession | undefined;
  const onDidStartDebugSession: Event<DebugSession>;
  const onDidTerminateDebugSession: Event<DebugSession>;
  const onDidReceiveDebugSessionCustomEvent: Event<DebugSessionCustomEvent>;
  const breakpoints: readonly Breakpoint[];
  const onDidChangeBreakpoints: Event<{ added: readonly Breakpoint[]; removed: readonly Breakpoint[]; changed: readonly Breakpoint[] }>; // Synced with native file breakpoints and DAP in the owning workspace.
  function addBreakpoints(breakpoints: readonly Breakpoint[]): void;
  function removeBreakpoints(breakpoints: readonly Breakpoint[]): void;
  function registerDebugConfigurationProvider(type: string, provider: DebugConfigurationProvider, triggerKind?: DebugConfigurationProviderTriggerKind): Disposable;
  function registerDebugAdapterDescriptorFactory(type: string, factory: DebugAdapterDescriptorFactory): Disposable;
  function registerDebugAdapterTrackerFactory(type: string, factory: DebugAdapterTrackerFactory): Disposable;
  function startDebugging(folder: WorkspaceFolder | undefined, configuration: string | DebugConfiguration, options?: DebugSession | DebugSessionOptions): Promise<boolean>; // Standard DAP transport; file breakpoints wired to native gutter, no call-stack/stepping UI yet.
  function stopDebugging(session?: DebugSession): Promise<void>;
}

namespace commands {
  function executeCommand(command: "vscode.provideDocumentSemanticTokens", uri: Uri): Promise<SemanticTokens | undefined>;
  function executeCommand(command: "vscode.provideDocumentSemanticTokensLegend", uri: Uri): Promise<SemanticTokensLegend | undefined>;
  function executeCommand(command: "vscode.provideDocumentRangeSemanticTokens", uri: Uri, range: Range): Promise<SemanticTokens | undefined>;
  function executeCommand(command: "vscode.provideDocumentRangeSemanticTokensLegend", uri: Uri, range?: Range | null): Promise<SemanticTokensLegend | undefined>;
}

interface QuickPick<T extends QuickPickItem> {
  value: string;
  items: readonly T[];
  activeItems: readonly T[];
  selectedItems: readonly T[];
  title: string | undefined;
  placeHolder: string | undefined;
  busy: boolean;
  enabled: boolean;
  canSelectMany: boolean;
  ignoreFocusOut: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  buttons: readonly QuickInputButton[];
  readonly onDidChangeValue: Event<string>;
  readonly onDidChangeActive: Event<readonly T[]>;
  readonly onDidChangeSelection: Event<readonly T[]>;
  readonly onDidAccept: Event<void>;
  readonly onDidHide: Event<void>;
  readonly onDidTriggerButton: Event<QuickInputButton>;
  readonly onDidTriggerItemButton: Event<{ item: T; button: QuickInputButton }>;
  show(): void;
  hide(): void;
  dispose(): void;
}

interface InputBox {
  value: string;
  title: string | undefined;
  placeholder: string | undefined;
  prompt: string | undefined;
  valueSelection: readonly [number, number] | undefined; // Programmatic selection, independent of later user selection.
  validationMessage: string | { readonly message: string; readonly severity: InputBoxValidationSeverity } | undefined;
  buttons: readonly QuickInputButton[]; // ThemeIcon renders; URI-backed icons use a generic glyph.
  ignoreFocusOut: boolean;
  enabled: boolean;
  busy: boolean;
  password: boolean;
  readonly onDidChangeValue: Event<string>;
  readonly onDidAccept: Event<void>;
  readonly onDidHide: Event<void>;
  readonly onDidTriggerButton: Event<QuickInputButton>;
  show(): void;
  hide(): void;
  dispose(): void;
}

enum QuickInputButtonLocation { Title = 1, Inline = 2, Input = 3 }
interface QuickInputButton { readonly iconPath: ThemeIcon | Uri | { light: Uri; dark: Uri }; readonly tooltip?: string; readonly location?: QuickInputButtonLocation }
const QuickInputButtons: { readonly Back: QuickInputButton };

interface MessageItem { title: string; isCloseAffordance?: boolean }
interface MessageOptions { modal?: boolean; detail?: string; notificationId?: string }

namespace window {
  function showInformationMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  function showInformationMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
  function showInformationMessage<T extends MessageItem>(message: string, ...items: T[]): Promise<T | undefined>;
  function showInformationMessage<T extends MessageItem>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
  function showWarningMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  function showWarningMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
  function showWarningMessage<T extends MessageItem>(message: string, ...items: T[]): Promise<T | undefined>;
  function showWarningMessage<T extends MessageItem>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
  function showErrorMessage<T extends string>(message: string, ...items: T[]): Promise<T | undefined>;
  function showErrorMessage<T extends string>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
  function showErrorMessage<T extends MessageItem>(message: string, ...items: T[]): Promise<T | undefined>;
  function showErrorMessage<T extends MessageItem>(message: string, options: MessageOptions, ...items: T[]): Promise<T | undefined>;
}
```
