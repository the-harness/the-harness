import { spawn } from "node:child_process";
import http2, { type ClientHttp2Session } from "node:http2";
import {
  TransportClient,
  type RootServerTransport,
  type TransportCallOptions,
  type TransportPayload,
} from "@harness/transport";
import type { Duplex } from "node:stream";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { attachHttp2Shims, createStdioDuplex, isDuplexClosed } from "./duplex.ts";
import { attachHttp2Server, createHttp2Client } from "./http2.ts";

export interface StdioTransportClientOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: RootServerTransport;
  readonly verifyConnection?: (client: TransportClient) => Promise<void>;
}

interface Connection {
  readonly session: ClientHttp2Session;
  readonly duplex: Duplex;
  readonly ready: Promise<void>;
  retire(error?: string): void;
}

export class StdioTransportClient extends TransportClient {
  private connection: Connection | undefined;
  private disposed = false;
  private readonly listeners = new Set<(error?: string) => void>();
  private readonly client = createHttp2Client(
    () => {
      if (this.disposed) throw new Error("Stdio transport disposed");
      if (!this.connection) throw new Error("Stdio transport disconnected");
      return this.connection.session;
    },
    () => this.disposed,
    (session) => !this.connection || this.connection.session !== session || isDuplexClosed(this.connection.duplex),
  );

  constructor(private readonly options: StdioTransportClientOptions) {
    super();
    if (getCurrentScope()) {
      onScopeDispose(() => this.dispose());
    }
  }

  async connect(): Promise<void> {
    if (this.disposed) throw new Error("Stdio transport disposed");
    if (this.connection) return this.connection.ready;

    const child = spawn(this.options.command, [...(this.options.args ?? [])], {
      cwd: this.options.cwd,
      env: this.options.env ? { ...process.env, ...this.options.env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4096);
    });
    const duplex = createStdioDuplex(child.stdout, child.stdin);
    const session = http2.connect("http://localhost", { createConnection: () => duplex });
    const { promise: ready, resolve, reject } = Promise.withResolvers<void>();
    let retired = false;
    let stopReverse: (() => void) | undefined;
    const timer = setTimeout(() => retire("Timed out waiting for stdio HTTP/2 settings"), 30_000);
    let verifyTimer: ReturnType<typeof setTimeout> | undefined;
    const retire = (error?: string) => {
      if (retired) return;
      retired = true;
      clearTimeout(timer);
      if (verifyTimer) {
        clearTimeout(verifyTimer);
        verifyTimer = undefined;
      }
      const message = error && `${error}${stderr.trim() ? `\n${stderr.trim()}` : ""}`;
      reject(new Error(message ?? "Stdio transport disconnected"));
      // Closing the pipe also closes the HTTP/2 session without writing to a dead child.
      duplex.destroy();
      stopReverse?.();
      if (child.exitCode === null && child.signalCode === null) child.kill();
      if (this.connection === connection) this.connection = undefined;
      for (const listener of this.listeners) listener(message);
    };
    const connection: Connection = { session, duplex, ready, retire };
    this.connection = connection;
    const sessionClient = createHttp2Client(
      () => {
        if (retired || this.disposed) {
          throw new Error(this.disposed ? "Stdio transport disposed" : "Stdio transport disconnected");
        }
        return session;
      },
      () => this.disposed,
      () => retired || isDuplexClosed(duplex),
    );
    const verificationClient = new (class extends TransportClient {
      override async call(
        route: string,
        options?: TransportCallOptions,
      ): Promise<TransportPayload | void> {
        options?.signal?.throwIfAborted();
        return sessionClient.handleCall(route, options);
      }

      override async *stream(
        route: string,
        options?: TransportCallOptions,
      ): AsyncIterable<string | Uint8Array> {
        if (options?.signal?.aborted) return;
        yield* sessionClient.handleStream(route, options);
      }
    })();
    session.once("remoteSettings", () => {
      if (retired) return;
      clearTimeout(timer);
      void (async () => {
        try {
          if (this.options.verifyConnection) {
            verifyTimer = setTimeout(() => retire("Timed out verifying stdio connection"), 30_000);
            await this.options.verifyConnection(verificationClient);
            if (verifyTimer) {
              clearTimeout(verifyTimer);
              verifyTimer = undefined;
            }
            if (retired) return;
          }
          if (this.options.reverseServerTransport) {
            const reverse = session.request({ ":method": "POST", ":path": "/reverse" });
            reverse.on("error", () => {});
            stopReverse = attachHttp2Server(
              this.options.reverseServerTransport,
              attachHttp2Shims(reverse),
            );
          }
          resolve();
        } catch (error) {
          if (verifyTimer) {
            clearTimeout(verifyTimer);
            verifyTimer = undefined;
          }
          retire(error instanceof Error ? error.message : String(error));
        }
      })();
    });
    session.on("error", (error) => retire(error.message));
    session.once("close", () => retire("Stdio HTTP/2 session closed"));
    child.stdin.on("error", (error) => retire(error.message));
    child.once("error", (error) => retire(`Failed to start ${this.options.command}: ${error.message}`));
    child.once("exit", (code, signal) => retire(`Stdio process exited (${signal ?? code})`));
    return ready;
  }

  onDisconnect(listener: (error?: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  override async call(
    route: string,
    options?: TransportCallOptions,
  ): Promise<TransportPayload | void> {
    options?.signal?.throwIfAborted();
    await this.connect();
    return this.client.handleCall(route, options);
  }

  override async *stream(
    route: string,
    options?: TransportCallOptions,
  ): AsyncIterable<string | Uint8Array> {
    if (options?.signal?.aborted) return;
    await this.connect();
    yield* this.client.handleStream(route, options);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.connection?.retire();
    this.listeners.clear();
  }
}
