import { randomUUID } from "node:crypto";
import { brand } from "@harness/brand";
import { CurrentScope, inject, onServiceInit } from "@harness/di";
import type { HarnessRegistration, HarnessRegistry } from "@harness/gateway";
import { HarnessIdentityRpcContract } from "@harness/harness-identity/contract";
import type { HarnessId } from "@harness/harness-identity/types";
import { SqliteService } from "@harness/sqlite";
import type { RootServerTransport, TransportClient } from "@harness/transport";
import { deserializeValue } from "@harness/variants";
import { effectScope, onScopeDispose, type EffectScope } from "reactivity";
import type { AddSshHarnessInput, SshPrompt } from "./contract.ts";
import {
  SshHarnessService,
  type SshAutoBootConfig,
  type SshPromptRequest,
} from "./index.ts";
import { sshHarnessesTable } from "./schema.ts";

export const HARNESS_IDENTITY_MISMATCH = "HARNESS_IDENTITY_MISMATCH";

export class DuplicateHarnessIdentityError extends Error {
  readonly harnessId: string;

  constructor(harnessId: string) {
    super(`Harness '${harnessId}' is already registered`);
    this.name = "DuplicateHarnessIdentityError";
    this.harnessId = harnessId;
  }
}

export interface UseSshHarnessesOptions {
  readonly resolveBoot?: () => Promise<SshAutoBootConfig>;
  readonly createReverseTransport?: (harnessId: string) => RootServerTransport | undefined;
}

interface StoredSshHarnessRow {
  readonly config_id: string;
  readonly harness_id: string | null;
  readonly config: string;
}

async function queryRemoteHarnessId(client: TransportClient): Promise<HarnessId> {
  const route = `rpc:${HarnessIdentityRpcContract.namespace}.get`;
  const result = await client.call(route);
  if (typeof result !== "string") {
    throw new Error(`Expected JSON string response for ${route}`);
  }
  const parsed = HarnessIdentityRpcContract.endpoints.get.output.parse(
    deserializeValue(JSON.parse(result)),
  );
  if (!parsed.harnessId) {
    throw new Error("Remote harness returned an empty harnessId");
  }
  return brand<HarnessId>(parsed.harnessId);
}

function verifyRemoteHarnessId(
  expectedHarnessId: string,
): (client: TransportClient) => Promise<void> {
  return async (client) => {
    const remoteId = await queryRemoteHarnessId(client);
    if (remoteId !== expectedHarnessId) {
      throw new Error(
        `${HARNESS_IDENTITY_MISMATCH}: expected '${expectedHarnessId}', got '${remoteId}'`,
      );
    }
  };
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
    verifyConnection: verifyRemoteHarnessId(harnessId),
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
  private persistedRows: StoredSshHarnessRow[] = [];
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
      await this.database.ensureTable(sshHarnessesTable);
      this.persistedRows = await this.database.read<StoredSshHarnessRow>(
        "SELECT config_id, harness_id, config FROM ssh_harnesses ORDER BY rowid ASC",
      );
      if (this.registry && !this.disposed) {
        for (const row of this.persistedRows) {
          if (row.harness_id && !this.scopes.has(row.harness_id)) {
            this.mountEntry(row.harness_id, JSON.parse(row.config) as AddSshHarnessInput);
          }
        }
      }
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
      onScopeDispose(() => {
        harnessScope.dispose();
      });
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
    if (this.disposed) return;
    for (const row of this.persistedRows) {
      if (row.harness_id && !this.scopes.has(row.harness_id)) {
        this.mountEntry(row.harness_id, JSON.parse(row.config) as AddSshHarnessInput);
      }
    }
  }

  async add(input: AddSshHarnessInput): Promise<{ harnessId: string }> {
    if (this.disposed) {
      throw new Error("SSH harnesses service is disposed");
    }
    const configId = randomUUID();
    let probedId: HarnessId | undefined;
    const probe = new SshHarnessService({
      meta: {
        harnessId: configId,
        name: input.name,
        kind: "ssh",
        location: input.host,
      },
      host: input.host,
      port: input.port,
      identityFile: input.identityFile,
      remoteCommand: input.remoteCommand,
      resolveBoot: this.options?.resolveBoot,
      onPrompt: this.onPrompt,
      verifyConnection: async (client) => {
        probedId = await queryRemoteHarnessId(client);
      },
    });
    try {
      await probe.resolveRuntime();
    } finally {
      probe.dispose();
    }
    if (this.disposed) {
      throw new Error("SSH harnesses service is disposed");
    }
    if (!probedId) {
      throw new Error("Failed to determine remote harness identity");
    }
    if (
      this.scopes.has(probedId) ||
      this.registry?.list().some((item) => item.harnessId === probedId) ||
      this.persistedRows.some((row) => row.harness_id === probedId)
    ) {
      throw new DuplicateHarnessIdentityError(probedId);
    }

    const serializedConfig = JSON.stringify(input);
    this.mountEntry(probedId, input);
    try {
      this.database.write(
        "INSERT INTO ssh_harnesses (config_id, harness_id, config) VALUES (?, ?, ?)",
        configId,
        probedId,
        serializedConfig,
      );
    } catch (error) {
      const scope = this.scopes.get(probedId);
      if (scope) {
        this.scopes.delete(probedId);
        scope.stop();
      }
      throw error;
    }
    this.persistedRows.push({
      config_id: configId,
      harness_id: probedId,
      config: serializedConfig,
    });
    return { harnessId: probedId };
  }

  remove(harnessId: string): void {
    const scope = this.scopes.get(harnessId);
    if (scope) {
      this.scopes.delete(harnessId);
      scope.stop();
    }
    this.persistedRows = this.persistedRows.filter((row) => row.harness_id !== harnessId);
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
