import { randomUUID } from "node:crypto";
import { CurrentScope, inject, onServiceInit } from "@harness/di";
import type { HarnessRegistration, HarnessRegistry } from "@harness/gateway";
import { SqliteService } from "@harness/sqlite";
import type { RootServerTransport } from "@harness/transport";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import type { AddSshHarnessInput, SshPrompt } from "./contract.ts";
import {
  SshHarnessService,
  type SshAutoBootConfig,
  type SshPromptRequest,
} from "./index.ts";

export interface UseSshHarnessesOptions {
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly createReverseTransport?: (harnessId: string) => RootServerTransport | undefined;
}

interface StoredSshHarnessRow {
  readonly harness_id: string;
  readonly config: string;
}

function createSshRegistration(
  harnessId: string,
  input: AddSshHarnessInput,
  options?: UseSshHarnessesOptions,
  onPrompt?: (request: SshPromptRequest) => Promise<string | undefined>,
  reverseServerTransport?: RootServerTransport,
): HarnessRegistration {
  return new SshHarnessService({
    meta: {
      harnessId,
      name: input.name,
      kind: "ssh",
      location: input.host,
    },
    host: input.host,
    port: input.port,
    identityFile: input.identityFile,
    remoteCommand: input.remoteCommand,
    resolveBoot: options?.resolveBoot,
    onPrompt,
    reverseServerTransport,
  }).toRegistration();
}

export class SshHarnessesService {
  private readonly parentScope = inject(CurrentScope);
  private readonly database = inject(SqliteService);
  private readonly scopes = new Map<string, EffectScope>();
  private readonly pendingPrompts = new Map<string, (value: string | undefined) => void>();
  private readonly promptListeners = new Set<(prompt: SshPrompt) => void>();
  private registry: HarnessRegistry | undefined;
  private options: UseSshHarnessesOptions | undefined;
  private disposed = false;

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      for (const resolve of this.pendingPrompts.values()) {
        resolve(undefined);
      }
      this.pendingPrompts.clear();
      this.promptListeners.clear();
      for (const scope of this.scopes.values()) {
        scope.stop();
      }
      this.scopes.clear();
    });

    onServiceInit(async () => {
      await this.database.createTable(
        "ssh_harnesses",
        `
    harness_id TEXT PRIMARY KEY,
    config TEXT NOT NULL
  `,
      );
    });
  }

  private readonly onPrompt = (request: SshPromptRequest): Promise<string | undefined> => {
    if (this.promptListeners.size === 0) return Promise.resolve(undefined);
    const id = randomUUID();
    const payload: SshPrompt = { id, ...request };
    return new Promise<string | undefined>((resolve) => {
      this.pendingPrompts.set(id, resolve);
      for (const listener of this.promptListeners) {
        listener(payload);
      }
    });
  };

  private mountEntry(harnessId: string, input: AddSshHarnessInput): void {
    if (!this.registry) return;
    const registry = this.registry;
    const options = this.options;
    const scope = effectScope(true);
    const harnessScope = this.parentScope.createChild({ id: `ssh:${harnessId}` });
    scope.run(() => {
      onScopeDispose(() => void harnessScope.dispose());
      const reverseServerTransport = harnessScope.run(() =>
        options?.createReverseTransport?.(harnessId),
      );
      registry.use(
        createSshRegistration(
          harnessId,
          input,
          options,
          this.onPrompt,
          reverseServerTransport,
        ),
      );
    });
    this.scopes.set(harnessId, scope);
  }

  mount(registry: HarnessRegistry, options?: UseSshHarnessesOptions): void {
    this.registry = registry;
    this.options = options;
    void (async () => {
      await this.database.createTable(
        "ssh_harnesses",
        `
    harness_id TEXT PRIMARY KEY,
    config TEXT NOT NULL
  `,
      );
      const rows = await this.database.read<StoredSshHarnessRow>(
        "SELECT harness_id, config FROM ssh_harnesses ORDER BY rowid ASC",
      );
      if (this.disposed) return;
      for (const row of rows) {
        if (!this.scopes.has(row.harness_id)) {
          this.mountEntry(row.harness_id, JSON.parse(row.config) as AddSshHarnessInput);
        }
      }
    })().catch(console.error);
  }

  add(input: AddSshHarnessInput): { harnessId: string } {
    const harnessId = `ssh-${randomUUID()}`;
    this.database.write(
      "INSERT INTO ssh_harnesses (harness_id, config) VALUES (?, ?)",
      harnessId,
      JSON.stringify(input),
    );
    this.mountEntry(harnessId, input);
    return { harnessId };
  }

  remove(harnessId: string): void {
    const scope = this.scopes.get(harnessId);
    if (scope) {
      this.scopes.delete(harnessId);
      scope.stop();
    }
    this.database.write("DELETE FROM ssh_harnesses WHERE harness_id = ?", harnessId);
  }

  respondPrompt(id: string, value: string | undefined): void {
    const resolve = this.pendingPrompts.get(id);
    if (!resolve) return;
    this.pendingPrompts.delete(id);
    resolve(value);
  }

  addPromptListener(listener: (prompt: SshPrompt) => void): () => void {
    this.promptListeners.add(listener);
    return () => {
      this.promptListeners.delete(listener);
    };
  }

  async *streamPrompts(signal?: AbortSignal): AsyncGenerator<SshPrompt> {
    const queue: SshPrompt[] = [];
    let wake: (() => void) | undefined;
    const removeListener = this.addPromptListener((prompt) => {
      queue.push(prompt);
      wake?.();
      wake = undefined;
    });
    const onAbort = () => {
      wake?.();
      wake = undefined;
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (!signal?.aborted) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      removeListener();
    }
  }
}
