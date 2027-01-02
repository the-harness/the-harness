```ts
// @harness/browser-cdp/contract
export interface BrowserCdpTabState {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export interface BrowserCdpScreencastFrame {
  readonly sessionId: string;
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly timestamp: number;
}

export const BrowserCdpRpcContract: RpcContract; // listTabs, openTab, closeTab, navigate, goBack, goForward, reload, sendInput
export const BrowserCdpStreamContract: StreamContract; // frames, tabs

// @harness/browser-cdp
export interface BrowserCdpConfig {
  readonly headless?: boolean;
  readonly executablePath?: string;
  readonly userDataDir?: string;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly deviceScaleFactor?: number;
}

export class CdpBrowserSession extends BrowserSession {
  readonly id: string;
  readonly url: Readonly<Ref<string>>;
  readonly title: Readonly<Ref<string>>;
  readonly loading: Readonly<Ref<boolean>>;
  readonly dialogs: Readonly<Ref<readonly BrowserDialogEvent[]>>;
  readonly pendingDialog: Readonly<Ref<BrowserDialogEvent | null>>;
  readonly lastHttpStatus: Readonly<Ref<number | null>>;
  readonly canGoBack: Readonly<Ref<boolean>>;
  readonly canGoForward: Readonly<Ref<boolean>>;
  navigate(url: string): Promise<void>;
  goBack(): Promise<void>;
  goForward(): Promise<void>;
  reload(): void;
  eval<T = unknown>(code: string, options?: EvalOptions): Promise<EvalResult<T>>;
  ensureModule(id: string, code: string): Promise<void>;
  screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>;
  handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null>;
  uploadFiles(
    paths: readonly string[],
    target?: { readonly ref?: string; readonly selector?: string },
  ): Promise<number>;
  getConsoleLogs(options?: {
    readonly level?: "all" | "errors" | "network";
    readonly limit?: number;
  }): Promise<readonly BrowserConsoleEntry[]>;
  consumeOpenedSessions(): readonly string[];
  dispatchInput(event: BrowserCdpInputEvent): Promise<void>;
  subscribeFrames(signal?: AbortSignal): AsyncIterable<BrowserCdpScreencastFrame>;
}

export class BrowserCdpService {
  readonly sessions: ReadonlyMap<string, CdpBrowserSession>;
  listTabs(): BrowserCdpTabState[];
  openTab(url?: string, id?: string): Promise<CdpBrowserSession>;
  closeTab(sessionId: string): Promise<void>;
  ensureSession(id?: string): Promise<Scope>;
  getSession(sessionId: string): CdpBrowserSession | undefined;
  subscribeTabs(signal?: AbortSignal): AsyncIterable<readonly BrowserCdpTabState[]>;
}

// @harness/browser-cdp/setups
export const useBrowserCdpHandlers: SetupFunction;

// @harness/browser-cdp/ui
export class CdpBrowserTabDescriptor extends TabDescriptor {
  readonly sessionId: BrowserSessionId;
  readonly initialUrl?: string;
}
export class UiCdpBrowserService {
  readonly tabs: Readonly<Ref<readonly BrowserCdpTabState[]>>;
  openTab(url?: string): Promise<BrowserCdpTabState>;
  closeTab(sessionId: string): Promise<void>;
  navigate(sessionId: string, url: string): Promise<void>;
  goBack(sessionId: string): Promise<void>;
  goForward(sessionId: string): Promise<void>;
  reload(sessionId: string): Promise<void>;
  sendInput(sessionId: string, event: BrowserCdpInputEvent): Promise<void>;
  subscribeFrames(sessionId: string, signal?: AbortSignal): AsyncIterable<BrowserCdpScreencastFrame>;
}

// @harness/browser-cdp/workbench
export function openCdpBrowserTab(tabs: UiTabsService, options?: { readonly sessionId?: string; readonly initialUrl?: string }): TabInstance;
export const useCdpBrowserSessionTabs: SetupFunction;
export const useBrowserCdpWorkbench: SetupFunction;
```
