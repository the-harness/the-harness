import { createDescriptor } from "@harness/di";
import type { RemoteExecutorId, ExecutorRegistration } from "@harness/executor-manager";
import { SshTransportClient, type SshTransportClientOptions } from "@harness/transport-ssh";

export interface SshExecutorOptions extends SshTransportClientOptions {
  readonly executorId: RemoteExecutorId;
}

export function createSshExecutor({
  executorId,
  ...options
}: SshExecutorOptions): ExecutorRegistration {
  return {
    executorId,
    transport: createDescriptor(SshTransportClient, options),
    connect: (transport) => (transport as SshTransportClient).connect(),
    onDisconnect: (transport, listener) =>
      (transport as SshTransportClient).onDisconnect(listener),
  };
}
