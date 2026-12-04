import { CurrentScope, inject, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SessionCatalog } from "@harness/session-catalog";
import { onScopeDispose } from "reactivity";

export interface SessionSetupInput {
  readonly id: string;
  readonly scope: Scope;
}

export interface SessionManagerHooks {
  readonly setup: HookSlot<SessionSetupInput>;
}

// One scope per session in the catalog, drafts included.
export class SessionManager {
  readonly hooks: SessionManagerHooks = { setup: new HookSlot<SessionSetupInput>() };

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = new Map<string, Scope>();

  constructor() {
    const catalog = inject(SessionCatalog);
    onScopeDispose(catalog.onCreate((id) => this.open(id)));
    onScopeDispose(catalog.onRemove((id) => this.close(id)));
    for (const { id } of catalog.items) this.open(id);
    onScopeDispose(() => {
      for (const scope of this.sessions.values()) scope.dispose();
      this.sessions.clear();
    });
  }

  // Shorthand for hooks.setup that always continues the chain.
  useSessionSetup(setup: (input: SessionSetupInput) => void): void {
    this.hooks.setup.use((input, next) => {
      setup(input);
      next();
    });
  }

  get(id: string): Scope | undefined {
    return this.sessions.get(id);
  }

  private open(id: string): void {
    if (this.sessions.has(id)) return;
    const scope = this.currentScope.createChild({ id: `session:${id}` });
    this.sessions.set(id, scope);
    try {
      scope.setup(() => this.hooks.setup.run({ id, scope }));
    } catch (error) {
      this.close(id);
      throw error;
    }
  }

  private close(id: string): void {
    const scope = this.sessions.get(id);
    if (!scope) return;
    this.sessions.delete(id);
    scope.dispose();
  }
}
