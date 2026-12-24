import { Readable, Writable } from "node:stream";
import {
  ndJsonStream,
  type AgentConnection,
  type Stream,
} from "@agentclientprotocol/sdk";
import type { Scope } from "@harness/di";
import { AcpServer, createAcpApp, type AcpServerOptions } from "./server.ts";

export { AcpServer, createAcpApp, type AcpServerOptions } from "./server.ts";

export interface ServeAcpOptions extends AcpServerOptions {
  readonly input?: Readable;
  readonly output?: Writable;
}

export interface RunningAcpConnection {
  readonly server: AcpServer;
  readonly connection: AgentConnection;
  close(): void;
}

export function serveAcpStream(
  rootScope: Scope,
  stream: Stream,
  options: AcpServerOptions = {},
): RunningAcpConnection {
  const { app, server } = createAcpApp(rootScope, options);
  const connection = app.connect(stream);
  return {
    server,
    connection,
    close() {
      server.dispose();
      connection.close();
    },
  };
}

export function serveAcpStdio(
  rootScope: Scope,
  options: ServeAcpOptions = {},
): RunningAcpConnection {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const stream = ndJsonStream(
    Writable.toWeb(output) as WritableStream<Uint8Array>,
    Readable.toWeb(input) as ReadableStream<Uint8Array>,
  );
  return serveAcpStream(rootScope, stream, options);
}
