import type { HarnessMetadata, HarnessRegistration } from "@harness/gateway";
import type { RootServerTransport, TransportClient } from "@harness/transport";
import { StdioTransportClient, type StdioTransportClientOptions } from "@harness/transport-stdio/client";
import {
  StdioTransportServer,
  type StdioTransportServerOptions,
} from "@harness/transport-stdio/server";

export type StdioRuntimeOptions = Omit<StdioTransportServerOptions, "serverTransport">;

export function serveStdioRuntime(
  serverTransport: RootServerTransport,
  options?: StdioRuntimeOptions,
): () => void {
  const server = new StdioTransportServer({ ...options, serverTransport });
  return () => server.dispose();
}

export interface StdioHarnessOptions extends StdioTransportClientOptions {
  readonly meta: HarnessMetadata;
}

export class StdioHarnessService {
  readonly meta: HarnessMetadata;
  private readonly transport: StdioTransportClient;

  constructor({ meta, ...options }: StdioHarnessOptions) {
    this.meta = meta;
    this.transport = new StdioTransportClient(options);
  }

  async resolveRuntime(): Promise<TransportClient> {
    await this.transport.connect();
    return this.transport;
  }

  onDisconnect(listener: (error?: string) => void): () => void {
    return this.transport.onDisconnect(listener);
  }

  toRegistration(): HarnessRegistration {
    return {
      meta: this.meta,
      resolveRuntime: () => this.resolveRuntime(),
      onDisconnect: (listener) => this.onDisconnect(listener),
      dispose: () => this.dispose(),
    };
  }

  dispose(): void {
    this.transport.dispose();
  }
}
