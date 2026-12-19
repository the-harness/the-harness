import { createDescriptor } from "@harness/di";
import type { RemoteExecutorId, ExecutorRegistration } from "@harness/executor-manager";
import { SshTransportClient, type SshTransportClientOptions } from "@harness/transport-ssh";
import { resolveExecutorBoot } from "./boot.ts";

export { resolveExecutorBoot } from "./boot.ts";
export { listSshConfigHosts, type SshConfigHost } from "./ssh-config.ts";

export interface SshExecutorOptions extends Omit<SshTransportClientOptions, "resolveBoot"> {
  readonly executorId: RemoteExecutorId;
  readonly resolveBoot?: SshTransportClientOptions["resolveBoot"];
}

export function createSshExecutor({
  executorId,
  resolveBoot = resolveExecutorBoot,
  ...options
}: SshExecutorOptions): ExecutorRegistration {
  return {
    executorId,
    transport: createDescriptor(SshTransportClient, { ...options, resolveBoot }),
    connect: (transport) => (transport as SshTransportClient).connect(),
    onDisconnect: (transport, listener) =>
      (transport as SshTransportClient).onDisconnect(listener),
  };
}
