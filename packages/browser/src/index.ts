import crypto from "node:crypto";
import type { Branded } from "@harness/brand";
import {
  createDescriptor,
  CurrentScope,
  Descriptor,
  inject,
  type Scope,
  type ServiceConstructor,
} from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { computed, onScopeDispose, readonly, ref, shallowReactive, type Ref } from "reactivity";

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
  readonly activity?: string;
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

// Extensible interface: downstream packages (e.g. @harness/browser-ax, @harness/browser-tools)
// build semantic automation and tools on top of these session primitives, independent of backend runtime.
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

export interface BrowserSessionSetupContext {
  readonly id: string;
  readonly scope: Scope;
}

export interface BrowserSessionManagerHooks {
  readonly setup: HookSlot<BrowserSessionSetupContext>;
}

export interface CreateBrowserSessionOptions {
  readonly id?: string;
  readonly activate?: boolean;
  readonly ownerId?: string;
}

class StaticBrowserSession extends BrowserSession {
  constructor(private readonly inner: BrowserSession) {
    super();
  }

  get id(): string {
    return this.inner.id;
  }

  get url(): Readonly<Ref<string>> {
    return this.inner.url;
  }

  get title(): Readonly<Ref<string>> {
    return this.inner.title;
  }

  get loading(): Readonly<Ref<boolean>> {
    return this.inner.loading;
  }

  get dialogs(): Readonly<Ref<readonly BrowserDialogEvent[]>> {
    return this.inner.dialogs;
  }

  get pendingDialog(): Readonly<Ref<BrowserDialogEvent | null>> {
    return this.inner.pendingDialog;
  }

  get lastHttpStatus(): Readonly<Ref<number | null>> {
    return this.inner.lastHttpStatus;
  }

  navigate(url: string): Promise<void> {
    return this.inner.navigate(url);
  }

  reload(): void {
    this.inner.reload();
  }

  goBack(): Promise<void> {
    return this.inner.goBack();
  }

  goForward(): Promise<void> {
    return this.inner.goForward();
  }

  eval<T = unknown>(code: string, options?: EvalOptions): Promise<EvalResult<T>> {
    return this.inner.eval<T>(code, options);
  }

  ensureModule(id: string, code: string): Promise<void> {
    return this.inner.ensureModule(id, code);
  }

  screenshot(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult> {
    return this.inner.screenshot(options);
  }

  handleDialog(accept: boolean, promptText?: string): Promise<BrowserDialogEvent | null> {
    return this.inner.handleDialog(accept, promptText);
  }

  uploadFiles(
    paths: readonly string[],
    target?: { readonly ref?: string; readonly selector?: string },
  ): Promise<number> {
    return this.inner.uploadFiles(paths, target);
  }

  getConsoleLogs(options?: {
    readonly level?: "all" | "errors" | "network";
    readonly limit?: number;
  }): Promise<readonly BrowserConsoleEntry[]> {
    return this.inner.getConsoleLogs(options);
  }

  consumeOpenedSessions(): readonly string[] {
    return this.inner.consumeOpenedSessions();
  }
}

export class BrowserSessionManager {
  readonly hooks: BrowserSessionManagerHooks = {
    setup: new HookSlot(),
  };

  private readonly currentScope = inject(CurrentScope);
  private readonly _scopes = shallowReactive(new Map<string, Scope>());
  private readonly _owners = new Map<string, string>();
  private readonly _ownerActiveTab = new Map<string, string>();
  private readonly _activeSessionId = ref<string | null>(null);
  private opener:
    | ((id?: string, options?: { readonly mode?: BrowserOpenMode }) => Promise<Scope>)
    | null = null;

  readonly scopes: ReadonlyMap<string, Scope> = this._scopes;
  readonly activeSessionId: Readonly<Ref<string | null>> = readonly(this._activeSessionId);
  readonly activeScope: Readonly<Ref<Scope | null>> = computed(() => {
    const id = this._activeSessionId.value;
    return id ? (this._scopes.get(id) ?? null) : null;
  });

  constructor() {
    onScopeDispose(() => {
      this.opener = null;
      const children = [...this._scopes.values()];
      this._scopes.clear();
      this._owners.clear();
      this._ownerActiveTab.clear();
      this._activeSessionId.value = null;
      for (const child of children) {
        if (!child.isDisposed) {
          child.dispose();
        }
      }
    });
  }

  private isOwnedBy(id: string, ownerId: string): boolean {
    return this._owners.get(id) === ownerId || (!this._owners.has(id) && id === ownerId);
  }

  private cleanupOwnership(id: string): void {
    const ownerId = this._owners.get(id);
    this._owners.delete(id);
    const affectedOwner = ownerId ?? (this._ownerActiveTab.get(id) === id ? id : undefined);
    if (affectedOwner && this._ownerActiveTab.get(affectedOwner) === id) {
      const next = this.findFirstOwnedTabId(affectedOwner);
      if (next) this._ownerActiveTab.set(affectedOwner, next);
      else this._ownerActiveTab.delete(affectedOwner);
    }
  }

  private findFirstOwnedTabId(ownerId: string): string | undefined {
    for (const [id, scope] of this._scopes) {
      if (!scope.isDisposed && this.isOwnedBy(id, ownerId)) {
        return id;
      }
    }
    return undefined;
  }

  private findSessionIdByScope(scope: Scope): string | undefined {
    for (const [id, candidate] of this._scopes) {
      if (candidate === scope) return id;
    }
    return undefined;
  }

  useOpener(
    opener: (id?: string, options?: { readonly mode?: BrowserOpenMode }) => Promise<Scope>,
  ): void {
    this.opener = opener;
    onScopeDispose(() => {
      if (this.opener === opener) {
        this.opener = null;
      }
    });
  }

  async ensureSession(
    id?: string,
    options?: { readonly ownerId?: string; readonly mode?: BrowserOpenMode },
  ): Promise<Scope> {
    const ownerId = options?.ownerId;
    if (id) {
      const existing = this._scopes.get(id);
      if (existing && !existing.isDisposed) {
        if (ownerId) {
          this._owners.set(id, ownerId);
          if (!this._ownerActiveTab.has(ownerId)) {
            this._ownerActiveTab.set(ownerId, id);
          }
        }
        return existing;
      }
    }
    if (!this.opener) {
      throw new Error("No browser session opener is registered.");
    }
    const scope = await this.opener(id, options?.mode ? { mode: options.mode } : undefined);
    if (ownerId) {
      const resolvedId = id ?? this.findSessionIdByScope(scope);
      if (resolvedId) {
        this._owners.set(resolvedId, ownerId);
        this._ownerActiveTab.set(ownerId, resolvedId);
      }
    }
    return scope;
  }

  createSession(
    session: BrowserSession | ServiceConstructor<BrowserSession> | Descriptor<BrowserSession>,
    options: CreateBrowserSessionOptions = {},
  ): Scope {
    const isCtorOrDesc = typeof session === "function" || session instanceof Descriptor;
    const id = options.id ?? (isCtorOrDesc ? crypto.randomUUID() : session.id);

    const existing = this._scopes.get(id);
    if (existing) {
      this._scopes.delete(id);
      this.cleanupOwnership(id);
      if (!existing.isDisposed) {
        existing.dispose();
      }
    }

    const child = this.currentScope.createChild({ id: `browser-session:${id}` });
    if (session instanceof Descriptor || typeof session === "function") {
      child.provide(BrowserSession, session);
    } else {
      child.provide(BrowserSession, createDescriptor(StaticBrowserSession, session));
    }

    this._scopes.set(id, child);
    if (options.ownerId) {
      this._owners.set(id, options.ownerId);
      if (options.activate !== false) {
        this._ownerActiveTab.set(options.ownerId, id);
      }
    }
    child.onDispose(() => {
      if (this._scopes.get(id) === child) {
        this._scopes.delete(id);
        this.cleanupOwnership(id);
        if (this._activeSessionId.value === id) {
          this._activeSessionId.value = this._scopes.keys().next().value ?? null;
        }
      }
    });

    try {
      child.setup(() => {
        this.hooks.setup.run({ id, scope: child });
      });
    } catch (error) {
      this._scopes.delete(id);
      this.cleanupOwnership(id);
      if (!child.isDisposed) {
        child.dispose();
      }
      throw error;
    }

    if (options.activate !== false) {
      this._activeSessionId.value = id;
    }

    return child;
  }

  getScope(id: string): Scope | undefined {
    return this._scopes.get(id);
  }

  listSessions(ownerId?: string): readonly Scope[] {
    const result: Scope[] = [];
    for (const [id, scope] of this._scopes) {
      if (scope.isDisposed) continue;
      if (ownerId && !this.isOwnedBy(id, ownerId)) continue;
      result.push(scope);
    }
    return result;
  }

  getSessionOwner(id: string): string | undefined {
    return this._owners.get(id);
  }

  setActive(id: string | null, ownerId?: string): void {
    if (ownerId) {
      if (id === null) {
        this._ownerActiveTab.delete(ownerId);
        return;
      }
      const scope = this._scopes.get(id);
      if (scope && !scope.isDisposed && this.isOwnedBy(id, ownerId)) {
        this._ownerActiveTab.set(ownerId, id);
        this._activeSessionId.value = id;
      }
      return;
    }
    if (id === null) {
      this._activeSessionId.value = null;
      return;
    }
    if (this._scopes.has(id)) {
      this._activeSessionId.value = id;
    }
  }

  getActiveSessionId(ownerId?: string): string | null {
    if (!ownerId) {
      return this._activeSessionId.value;
    }
    const current = this._ownerActiveTab.get(ownerId);
    if (current) {
      const scope = this._scopes.get(current);
      if (scope && !scope.isDisposed && this.isOwnedBy(current, ownerId)) {
        return current;
      }
    }
    return this.findFirstOwnedTabId(ownerId) ?? null;
  }

  closeSession(id: string): void {
    const child = this._scopes.get(id);
    if (!child) return;
    this._scopes.delete(id);
    this.cleanupOwnership(id);
    if (this._activeSessionId.value === id) {
      this._activeSessionId.value = this._scopes.keys().next().value ?? null;
    }
    if (!child.isDisposed) {
      child.dispose();
    }
  }
}
