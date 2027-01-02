```ts
// @harness/browser-proxy/contract
export interface SsrfPolicy {
  readonly allowLocalHosts?: boolean; // allow localhost/127.0.0.1 targets (E2E only; own ports still blocked)
  readonly blockedPorts?: readonly number[]; // ports always forbidden on local hosts
}

export interface BrowserProxyConfig {
  readonly port?: number; // 0 = OS-assigned ephemeral port
  readonly hostOrigin?: string; // trusted host app origin for postMessage RPC
  readonly https?: boolean; // enable local SNI HTTPS + WSS
  readonly coi?: boolean; // enable COOP: same-origin + COEP: credentialless
  readonly certsDir?: string; // directory for local CA & SNI cert cache
  readonly ssrf?: SsrfPolicy;
}

export interface EvalOptions {
  readonly activity?: string; // Brief activity label without code or input values
  readonly frameId?: string; // optional child frame target (e.g. "f1"); defaults to main frame
  readonly args?: readonly unknown[]; // optional arguments passed to evaluated code
  readonly timeoutMs?: number;
}

export interface EvalResult<T = unknown> {
  readonly ok: boolean;
  readonly value?: T;
  readonly valueType?: string;
  readonly error?: { readonly name: string; readonly message: string; readonly stack?: string };
}

export interface BrowserDialogEvent {
  readonly type: "alert" | "confirm" | "prompt" | "beforeunload";
  readonly message: string;
  readonly defaultValue?: string;
  readonly result?: boolean | string;
  readonly timestamp: number;
}

export interface BrowserDownloadRecord {
  readonly id: string;
  readonly url: string;
  readonly filename: string;
  readonly contentType: string;
  readonly contentLength: number | null;
  readonly timestamp: number;
}

export interface BrowserAgentActivity {
  readonly label: string;
  readonly detail?: string;
}

// Extensible interface: downstream packages (e.g. @harness/browser-ax, @harness/browser-auth) build session-scoped DI services on top of BrowserSession.
export abstract class BrowserSession {
  abstract readonly id: string;
  abstract readonly url: Readonly<Ref<string>>;
  abstract readonly title: Readonly<Ref<string>>;
  abstract readonly loading: Readonly<Ref<boolean>>;
  abstract readonly dialogs: Readonly<Ref<readonly BrowserDialogEvent[]>>;
  abstract readonly pendingDialog: Readonly<Ref<BrowserDialogEvent | null>>;
  abstract readonly lastHttpStatus: Readonly<Ref<number | null>>;
  abstract navigate(url: string): Promise<void>;
  abstract reload(): void;
  abstract goBack(): Promise<void>;
  abstract goForward(): Promise<void>;
  abstract eval<T = unknown>(code: string, options?: EvalOptions): Promise<EvalResult<T>>;
  abstract ensureModule(id: string, code: string): Promise<void>;
  abstract screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>;
  abstract handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null>;
  abstract uploadFiles(
    paths: readonly string[],
    target?: { readonly ref?: string; readonly selector?: string },
  ): Promise<number>;
  abstract getConsoleLogs(options?: {
    readonly level?: "all" | "errors" | "network";
    readonly limit?: number;
  }): Promise<readonly BrowserConsoleEntry[]>;
  abstract consumeOpenedSessions(): readonly string[];
}

export function normalizeBrowserAddress(input: string): string; // Defaults bare hosts to HTTPS and rejects invalid addresses or credentials.
export const BrowserProxyRpcContract: RpcContract; // port, sessionInfo, consumeFrameToken, encodeUrl, decodeUrl, getDownloads, clearDownloads
export const BrowserUiBridgeRpcContract: RpcContract; // registerHostOrigin, registerSession, unregisterSession, updateSessionState, reportCommandResult
export const BrowserUiBridgeStreamContract: StreamContract; // commands (openTab, navigate, reload, eval, ensureModule)

// @harness/browser-proxy
export class BrowserProxyService {
  readonly port: Readonly<Ref<number>>;
  readonly downloads: Readonly<Ref<readonly BrowserDownloadRecord[]>>;
  getSessionNonce(): string; // per-boot 128-bit subdomain capability nonce required on all proxy hosts
  consumeFrameToken(token: string, proxyOrigin: string): boolean; // validates and consumes a one-shot frame registration token bound to proxyOrigin
  registerHostOrigin(origin: string): void; // validates loopback/localhost origin and updates trusted hostOrigin
  toProxyUrl(targetUrl: string): string;
  fromProxyUrl(proxyUrl: string): string;
  clearDownloads(): void;
}

export interface BrowserSessionSetupContext {
  readonly id: string;
  readonly scope: Scope;
}

export interface BrowserSessionManagerHooks {
  readonly setup: HookSlot<BrowserSessionSetupContext>; // runs inside each browser session child Scope
}

export interface CreateBrowserSessionOptions {
  readonly id?: string;
  readonly activate?: boolean; // defaults to true
}

export class BrowserSessionManager {
  readonly hooks: BrowserSessionManagerHooks;
  readonly scopes: ReadonlyMap<string, Scope>;
  readonly activeSessionId: Readonly<Ref<string | null>>;
  readonly activeScope: Readonly<Ref<Scope | null>>;
  createSession(
    session: BrowserSession | ServiceConstructor<BrowserSession> | Descriptor<BrowserSession>,
    options?: CreateBrowserSessionOptions,
  ): Scope;
  useOpener(opener: (id?: string, options?: { readonly mode?: BrowserOpenMode }) => Promise<Scope>): void;
  ensureSession(id?: string, options?: { readonly ownerId?: string; readonly mode?: BrowserOpenMode }): Promise<Scope>;
  getScope(id: string): Scope | undefined;
  listSessions(ownerId?: string): readonly Scope[];
  getSessionOwner(id: string): string | undefined;
  setActive(id: string | null, ownerId?: string): void;
  getActiveSessionId(ownerId?: string): string | null;
  closeSession(id: string): void;
}

export interface RegisterBrowserSessionInput {
  readonly sessionId: string;
  readonly agentGrant: string | null; // fresh grant per authorization, null while the user has control
  readonly clientId?: string;
  readonly url?: string;
  readonly title?: string;
}

export interface UpdateBrowserSessionStateInput {
  readonly sessionId: string;
  readonly agentGrant: string; // Ignore late updates after takeover
  readonly url?: string;
  readonly title?: string;
  readonly loading?: boolean;
  readonly dialog?: BrowserDialogEvent | null; // Latest message only, without a prompt response
}

export interface EnsureActiveSessionOptions {
  readonly standaloneOpener?: (url: string, sessionId: string) => Promise<void> | void;
  readonly token?: string;
}

export interface UpdateBrowserClientStateInput {
  readonly clientId: string;
  readonly canOpenTabs: boolean;
  readonly activeOwnerId?: string | null;
  readonly visible?: boolean;
  readonly focused?: boolean;
}

export class BrowserUiBridgeService {
  readonly hasConnectedClient: boolean;
  connectCommandStream(signal?: AbortSignal, clientId?: string): AsyncIterable<BrowserUiBridgeCommand>;
  registerHostOrigin(origin: string): void;
  updateClientState(input: UpdateBrowserClientStateInput): void;
  registerSession(input: RegisterBrowserSessionInput): Scope;
  unregisterSession(sessionId: string, clientId?: string): void; // Ignore stale clients after a reconnect
  updateSessionState(input: UpdateBrowserSessionStateInput): void;
  reportCommandResult(result: ReportCommandResultInput): void;
  dispatchCommand(cmd: Omit<BrowserUiBridgeCommand, "commandId">, timeoutMs?: number): Promise<ReportCommandResultInput>;
  ensureActiveSession(initialUrl?: string, requestedId?: string, options?: EnsureActiveSessionOptions): Promise<Scope>; // when specified, only use or open this tab
}
export function resolveBrowserHostOrigin(target: Pick<HttpServer, "address"> | number, host?: string): string | undefined; // Resolve host origin URL for postMessage RPC from a listening server or port
export function resolveHostFrameCsp(proxy?: Pick<BrowserProxyService, "getSessionNonce" | "port">): string; // Build frame-src CSP header for the active browser proxy port and nonce

// @harness/browser-proxy/setups
export const useBrowserProxyRpcHandlers: SetupFunction;
export const useBrowserUiBridgeHandlers: SetupFunction;

// @harness/browser-proxy/ui
export class UiBrowserService {
  readonly sessions: Readonly<Ref<readonly BrowserSession[]>>;
  readonly activeSession: Readonly<Ref<BrowserSession | null>>;
  useSession(session: BrowserSession): void; // registers session and auto-unregisters on scope dispose
  setViewport(sessionId: string, el: HTMLElement | null): void; // binds an in-app viewport slot for zero-reload iframe hosting
}
export interface BrowserSessionController extends BrowserSession {
  readonly navigationNotice: Readonly<Ref<string>>; // Empty when the page channel is available
  readonly canGoBack: Readonly<Ref<boolean>>;
  readonly canGoForward: Readonly<Ref<boolean>>;
  readonly agentGrant: Readonly<Ref<string | null | undefined>>; // undefined on manual tabs
  readonly agentActivity: Readonly<Ref<BrowserAgentActivity | null>>;
  attachIframe(el: HTMLIFrameElement | null): void; // binds the host iframe element to this session
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  stop(): void;
  setAgentActivity(activity: BrowserAgentActivity | null): void;
  allowAgentControl(): void;
  takeOverControl(): void;
}
export function useBrowserSession(options?: { readonly id?: string; readonly onOpenUrl?: (url: string) => void }): BrowserSessionController;
export class BrowserTabDescriptor extends TabDescriptor {
  readonly sessionId: BrowserSessionId;
  readonly initialUrl?: string;
}
export const BrowserTabToolbarSlot: UiSlot<BrowserTabSlotProps>;
export const BrowserTabBannerSlot: UiSlot<BrowserTabSlotProps>;
export const BrowserTabInspectorSlot: UiSlot<BrowserTabSlotProps>;
export const InAppBrowser: Component;
export const BrowserIframeHost: Component;
export const StandaloneBrowser: Component;

// @harness/browser-proxy/workbench
export function openBrowserTab(tabs: UiTabsService, options?: { readonly sessionId?: string; readonly initialUrl?: string }, tabOptions?: OpenTabOptions): TabInstance<BrowserTabDescriptor>;
export const useBrowserTabRenderer: SetupFunction;
export const useBrowserUiBridge: SetupFunction;
export const useBrowserSettings: SetupFunction;
export const useBrowserSessionTabs: SetupFunction;
export const useBrowserWorkbench: SetupFunction;
export const useBrowserPanel: SetupFunction;
```
