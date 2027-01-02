import { createDescriptor, Scope, type ServiceEntries } from "@harness/di";
import type { ExecutorRegistration, RemoteExecutorId } from "@harness/executor-manager";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { RootServerTransport, ServerTransport, type TransportClient } from "@harness/transport";
import { DirectTransportClient } from "@harness/transport-direct";
import { useExecutorModules } from "./modules.ts";
import { ExecutorSessions, useExecutorSessionHandlers } from "./sessions.ts";

export type { ExecutorModule } from "./modules.ts";
export { useExecutorSession } from "./sessions.ts";

export interface ExecutorRuntimeOptions {
  readonly scopeId?: string;
  readonly services?: ServiceEntries;
  readonly setup?: () => void;
}

export interface ExecutorRuntime {
  readonly scope: Scope;
  readonly serverTransport: RootServerTransport;
  readonly transport: TransportClient;
  toRegistration(executorId: RemoteExecutorId): ExecutorRegistration;
  dispose(): void;
}

export async function createExecutorRuntime(
  options: ExecutorRuntimeOptions = {},
): Promise<ExecutorRuntime> {
  const scope = Scope.createRoot({ id: options.scopeId ?? "executor-runtime" });

  try {
    scope.provideAll([
      [ServerTransport, RootServerTransport],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
      ExecutorSessions,
      ...(options.services ?? []),
    ]);
    if (options.setup) scope.setup(options.setup);
    scope.setup(useExecutorSessionHandlers);
    scope.setup(useExecutorModules);
    await scope.ready();
  } catch (error) {
    scope.dispose();
    throw error;
  }

  const serverTransport = scope.get(ServerTransport) as RootServerTransport;
  const transport = new DirectTransportClient(serverTransport);
  const dispose = (): void => {
    scope.dispose();
  };

  return {
    scope,
    serverTransport,
    transport,
    toRegistration(executorId: RemoteExecutorId): ExecutorRegistration {
      return {
        executorId,
        transport: createDescriptor(DirectTransportClient, serverTransport),
        dispose,
      };
    },
    dispose,
  };
}
