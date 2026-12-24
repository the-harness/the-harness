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

export interface EvalError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
}

export interface EvalResult<T = unknown> {
  readonly ok: boolean;
  readonly value?: T;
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
}

export interface BrowserScreenshotResult {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly title: string;
}

export interface BrowserDialogEvent {
  readonly type: "alert" | "confirm" | "prompt";
  readonly message: string;
  readonly defaultValue?: string;
  readonly result?: boolean | string;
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
  abstract navigate(url: string): Promise<void>;
  abstract reload(): void;
  abstract eval<T = unknown>(code: string, options?: EvalOptions): Promise<EvalResult<T>>;
  abstract ensureModule(id: string, code: string): Promise<void>;
  screenshot?(options?: BrowserScreenshotOptions): Promise<BrowserScreenshotResult>;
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
}

class StaticBrowserSession extends BrowserSession {
  readonly screenshot?: (options?: BrowserScreenshotOptions) => Promise<BrowserScreenshotResult>;

  constructor(private readonly inner: BrowserSession) {
    super();
    if (inner.screenshot) {
      const capture = inner.screenshot.bind(inner);
      this.screenshot = (options) => capture(options);
    }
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

  navigate(url: string): Promise<void> {
    return this.inner.navigate(url);
  }

  reload(): void {
    this.inner.reload();
  }

  eval<T = unknown>(code: string, options?: EvalOptions): Promise<EvalResult<T>> {
    return this.inner.eval<T>(code, options);
  }

  ensureModule(id: string, code: string): Promise<void> {
    return this.inner.ensureModule(id, code);
  }
}

export class BrowserSessionManager {
  readonly hooks: BrowserSessionManagerHooks = {
    setup: new HookSlot(),
  };

  private readonly currentScope = inject(CurrentScope);
  private readonly _scopes = shallowReactive(new Map<string, Scope>());
  private readonly _activeSessionId = ref<string | null>(null);
  private opener: ((id?: string) => Promise<Scope>) | null = null;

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
      this._activeSessionId.value = null;
      for (const child of children) {
        if (!child.isDisposed) {
          child.dispose();
        }
      }
    });
  }

  useOpener(opener: (id?: string) => Promise<Scope>): void {
    this.opener = opener;
    onScopeDispose(() => {
      if (this.opener === opener) {
        this.opener = null;
      }
    });
  }

  async ensureSession(id?: string): Promise<Scope> {
    if (id) {
      const existing = this._scopes.get(id);
      if (existing && !existing.isDisposed) {
        return existing;
      }
    }
    if (!this.opener) {
      throw new Error("No browser session opener is registered.");
    }
    return await this.opener(id);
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
    child.onDispose(() => {
      if (this._scopes.get(id) === child) {
        this._scopes.delete(id);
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

  setActive(id: string | null): void {
    if (id === null) {
      this._activeSessionId.value = null;
      return;
    }
    if (this._scopes.has(id)) {
      this._activeSessionId.value = id;
    }
  }

  closeSession(id: string): void {
    const child = this._scopes.get(id);
    if (!child) return;
    this._scopes.delete(id);
    if (this._activeSessionId.value === id) {
      this._activeSessionId.value = this._scopes.keys().next().value ?? null;
    }
    if (!child.isDisposed) {
      child.dispose();
    }
  }
}
