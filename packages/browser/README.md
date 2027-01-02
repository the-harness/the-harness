```ts
// @harness/browser
export type BrowserSessionId = Branded<"BrowserSessionId">;
export const BROWSER_OPEN_MODES = ["in-app", "standalone", "playwright"] as const;
export type BrowserOpenMode = (typeof BROWSER_OPEN_MODES)[number];

export interface EvalError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
}

export interface EvalResult<T = unknown> {
  readonly ok: boolean;
  readonly value?: T;
  readonly valueType?: string;
  readonly error?: EvalError;
}

export interface EvalOptions {
  readonly activity?: string; // Brief activity label without code or input values
  readonly frameId?: string;
  readonly args?: readonly unknown[];
  readonly timeoutMs?: number;
}

export interface BrowserScreenshotOptions {
  readonly format?: "png" | "jpeg";
  readonly quality?: number;
  readonly fullPage?: boolean;
  readonly ref?: string;
  readonly maxWidth?: number;
}

export interface BrowserScreenshotResult {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly title: string;
  readonly fullImagePath?: string;
}

export interface BrowserDialogEvent {
  readonly type: "alert" | "confirm" | "prompt" | "beforeunload";
  readonly message: string;
  readonly defaultValue?: string;
  readonly result?: boolean | string;
  readonly timestamp: number;
}

export interface BrowserConsoleEntry {
  readonly level: string;
  readonly text: string;
  readonly timestamp: number;
}

// Extensible interface: browser backends implement BrowserSession; downstream packages build capabilities on top.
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

export class BrowserSessionManager {
  readonly hooks: BrowserSessionManagerHooks;
  readonly scopes: ReadonlyMap<string, Scope>;
  readonly activeSessionId: Readonly<Ref<string | null>>;
  readonly activeScope: Readonly<Ref<Scope | null>>;
  createSession(
    session: BrowserSession | ServiceConstructor<BrowserSession> | Descriptor<BrowserSession>,
    options?: CreateBrowserSessionOptions,
  ): Scope;
  useOpener(opener: (id?: string, options?: { readonly mode?: BrowserOpenMode }) => Promise<Scope>): void; // registers backend tab opener within active EffectScope
  ensureSession(id?: string, options?: { readonly ownerId?: string; readonly mode?: BrowserOpenMode }): Promise<Scope>;
  getScope(id: string): Scope | undefined;
  listSessions(ownerId?: string): readonly Scope[];
  getSessionOwner(id: string): string | undefined;
  setActive(id: string | null, ownerId?: string): void;
  getActiveSessionId(ownerId?: string): string | null;
  closeSession(id: string): void;
}

// @harness/browser/config
export type BrowserBackend = "cdp" | "proxy";
export const BrowserBackendField: FieldKey<Config, BrowserBackend>; // defaults to "proxy"
export type BrowserProxyMode = "in-app" | "standalone";
export const BrowserProxyModeField: FieldKey<Config, BrowserProxyMode>; // defaults to "in-app"

// @harness/browser/setups
export function openUrlInSystemBrowser(url: string): void; // Opens a URL in the OS default browser
export function useBrowserSessionOpener(
  createOpeners: () => Record<BrowserProxyMode | "cdp", (id?: string) => Promise<Scope>>,
): void; // Resolve the current user settings for each new browser session.

// @harness/browser/workbench
export interface SessionBrowserTabPersistenceOptions<
  T extends TabDescriptor & { readonly sessionId: string; validate?(): void },
> {
  readonly type: abstract new (...args: never[]) => T;
  readonly storageKey: string;
  readonly sync: StorageSync;
  readonly waitForPrimaryGroup?: boolean;
  readonly openTab?: (tabs: UiTabsService, descriptor: T, options: OpenTabOptions) => TabInstance;
}
export const useBrowserStatusBar: SetupFunction; // Registers the harness.browser.open status bar item
export function useSessionBrowserTabPersistence<
  T extends TabDescriptor & { readonly sessionId: string; validate?(): void },
>(options: SessionBrowserTabPersistenceOptions<T>): void; // Binds browser tabs to owning sessions and persists them in UiStorageService
```
