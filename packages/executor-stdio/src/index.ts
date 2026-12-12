import * as diModule from "@harness/di";
import { createDescriptor, inject, onServiceInit } from "@harness/di";
import type { RemoteExecutorId, ExecutorRegistration } from "@harness/executor-manager";
import * as executorRuntimeModule from "@harness/executor-runtime";
import {
  createExecutorRuntime,
  ExecutorModuleService,
  useExecutorModules,
  type ExecutorRuntime,
  type ExecutorRuntimeOptions,
} from "@harness/executor-runtime";
import { RemotePackageClient } from "@harness/remote-package/client";
import {
  NodeRemotePackageClient,
  type NodeRemotePackageHostModule,
} from "@harness/remote-package-node";
import * as rpcModule from "@harness/rpc";
import { RpcClientService } from "@harness/rpc";
import * as stateSyncModule from "@harness/state-sync";
import * as streamModule from "@harness/stream";
import {
  RootServerTransport,
  ServerTransport,
  TransportClient,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import {
  StdioTransportClient,
  type StdioTransportClientOptions,
} from "@harness/transport-stdio/client";
import {
  StdioTransportServer,
  type StdioTransportServerOptions,
} from "@harness/transport-stdio/server";
import * as reactivityModule from "reactivity";
import { onScopeDispose } from "reactivity";
import * as zodModule from "zod";

const DEFAULT_HOST_MODULES: Readonly<Record<string, NodeRemotePackageHostModule>> = {
  "@harness/di": { exports: diModule },
  "@harness/executor-runtime": { exports: executorRuntimeModule },
  "@harness/rpc": { exports: rpcModule },
  "@harness/stream": { exports: streamModule },
  "@harness/state-sync": { exports: stateSyncModule },
  reactivity: { exports: reactivityModule },
  zod: { exports: zodModule },
};

export interface StdioExecutorOptions extends StdioTransportClientOptions {
  readonly executorId: RemoteExecutorId;
}

export function createStdioExecutor({
  executorId,
  ...options
}: StdioExecutorOptions): ExecutorRegistration {
  return {
    executorId,
    transport: createDescriptor(StdioTransportClient, options),
    connect: (transport) => (transport as StdioTransportClient).connect(),
    onDisconnect: (transport, listener) =>
      (transport as StdioTransportClient).onDisconnect(listener),
  };
}

export type StdioExecutorServerOptions = Omit<StdioTransportServerOptions, "serverTransport">;

export class StdioExecutorServerService {
  private readonly serverTransport = inject(ServerTransport) as RootServerTransport;
  private readonly options: StdioExecutorServerOptions;
  private server: StdioTransportServer | undefined;

  constructor(options: StdioExecutorServerOptions = {}) {
    this.options = options;
    onServiceInit(() => {
      this.server = new StdioTransportServer({
        ...this.options,
        serverTransport: this.serverTransport,
      });
    });
    onScopeDispose(() => {
      this.server?.dispose();
      this.server = undefined;
    });
  }

  get reverseClient(): TransportClient {
    if (!this.server) {
      throw new Error("StdioExecutorServerService is not initialized");
    }
    return this.server.reverseClient;
  }
}

class StdioReverseTransportClient extends TransportClient {
  private readonly server = inject(StdioExecutorServerService);

  override call(route: string, options?: TransportCallOptions): Promise<TransportPayload | void> {
    return this.server.reverseClient.call(route, options);
  }

  override stream(route: string, options?: TransportCallOptions): AsyncIterable<string | Uint8Array> {
    return this.server.reverseClient.stream(route, options);
  }
}

export type ServeExecutorStdioOptions = ExecutorRuntimeOptions & StdioExecutorServerOptions;

export async function serveExecutorStdio(
  options: ServeExecutorStdioOptions = {},
): Promise<ExecutorRuntime> {
  const { input, output, onClose, services = [], setup, ...runtimeOptions } = options;

  return createExecutorRuntime({
    ...runtimeOptions,
    services: [
      createDescriptor(StdioExecutorServerService, { input, output, onClose }),
      [TransportClient, StdioReverseTransportClient],
      RpcClientService,
      [
        RemotePackageClient,
        createDescriptor(NodeRemotePackageClient, { hostModules: DEFAULT_HOST_MODULES }),
      ],
      ExecutorModuleService,
      ...services,
    ],
    setup() {
      useExecutorModules();
      setup?.();
    },
  });
}
