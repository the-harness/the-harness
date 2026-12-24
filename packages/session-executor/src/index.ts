import { CurrentScope, inject, type Scope } from "@harness/di";
import { ExecutorManager, type RemoteExecutorId } from "@harness/executor-manager";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { StreamClientService } from "@harness/stream";
import { TransportClient } from "@harness/transport";
import { onScopeDispose, shallowReactive } from "reactivity";

interface Binding {
  readonly scope: Scope;
  readonly ready: Promise<Scope>;
}

export class SessionExecutorService {
  private readonly owner = inject(CurrentScope);
  private readonly executors = inject(ExecutorManager);
  private readonly bindings = new Map<RemoteExecutorId, Binding>();
  private readonly attached = shallowReactive(new Map<RemoteExecutorId, Scope>());

  constructor() {
    onScopeDispose(() => {
      for (const { scope } of this.bindings.values()) scope.dispose();
    });
  }

  get localOnly(): boolean {
    return this.attached.size === 0;
  }

  get(executorId: RemoteExecutorId): Scope | undefined {
    return this.attached.get(executorId);
  }

  attach(executorId: RemoteExecutorId): Promise<Scope> {
    const existing = this.bindings.get(executorId);
    if (existing) return existing.ready;

    const scope = this.owner.createChild({ id: `executor-client:${executorId}` });
    const controller = new AbortController();
    const { promise, resolve, reject } = Promise.withResolvers<Scope>();
    this.bindings.set(executorId, { scope, ready: promise });
    scope.onDispose(() => {
      this.bindings.delete(executorId);
      this.attached.delete(executorId);
      controller.abort();
      reject(controller.signal.reason);
    });

    // The stream stays open for the lifetime of the W session.
    const session = this.executors.openSession(executorId, controller.signal);
    void (async () => {
      try {
        for await (const transport of session) {
          scope.provideAll([
            [TransportClient, transport],
            RpcClientService,
            StreamClientService,
            StateSyncClientService,
          ]);
          await scope.ready();
          controller.signal.throwIfAborted();
          this.attached.set(executorId, scope);
          resolve(scope);
        }
      } catch (error) {
        reject(error);
      } finally {
        scope.dispose();
      }
    })();
    return promise;
  }

  detach(executorId: RemoteExecutorId): void {
    this.bindings.get(executorId)?.scope.dispose();
  }
}
