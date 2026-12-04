import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import http2, { type ClientHttp2Session } from "node:http2";
import type { HarnessMetadata, HarnessRegistration } from "@harness/gateway";
import { RootServerTransport, type TransportPayload } from "@harness/transport";
import { attachHttp2Shims, createStdioDuplex } from "./duplex.ts";
import { attachHttp2Server, createHttp2Client } from "./http2.ts";

export { serveStdioRuntime, type StdioRuntimeOptions } from "./server.ts";

export interface StdioHarnessOptions {
  readonly meta: HarnessMetadata;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reverseServerTransport?: RootServerTransport;
}

type StdioCall = (
  scope: readonly string[],
  path: string,
  body: TransportPayload | undefined,
  signal: AbortSignal,
) => Promise<TransportPayload | void>;

type StdioStream = (
  scope: readonly string[],
  path: string,
  body: TransportPayload | undefined,
  signal: AbortSignal,
) => AsyncIterable<string | Uint8Array>;

class StdioRootServerTransport extends RootServerTransport {
  readonly #call: StdioCall;
  readonly #stream: StdioStream;

  constructor(call: StdioCall, stream: StdioStream) {
    super();
    this.#call = call;
    this.#stream = stream;
  }

  override handleCall(
    scope: readonly string[],
    route: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ) {
    return this.#call(scope, route, body, signal);
  }

  override handleStream(
    scope: readonly string[],
    path: string,
    body: TransportPayload | undefined,
    signal: AbortSignal,
  ) {
    return this.#stream(scope, path, body, signal);
  }
}

export class StdioHarnessService {
  readonly meta: HarnessMetadata;
  private readonly options: StdioHarnessOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private session: ClientHttp2Session | null = null;
  private stopReverseServer: (() => void) | null = null;
  private disposed = false;
  private readonly serverTransport: RootServerTransport;
  private readonly client: ReturnType<typeof createHttp2Client>;

  constructor(options: StdioHarnessOptions) {
    this.options = options;
    this.meta = options.meta;
    this.client = createHttp2Client(
      () => this.ensureSession(),
      () => this.disposed,
    );

    this.serverTransport = new StdioRootServerTransport(
      (scope, route, body, signal) => this.client.handleCall(route, scope, body, signal),
      (scope, path, body, signal) => this.client.handleStream(path, scope, body, signal),
    );
  }

  async resolveRuntime(): Promise<RootServerTransport> {
    this.ensureSession();
    return this.serverTransport;
  }

  toRegistration(): HarnessRegistration {
    return {
      meta: this.meta,
      resolveRuntime: () => this.resolveRuntime(),
      dispose: () => this.dispose(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopReverseServer?.();
    this.stopReverseServer = null;
    if (this.session) {
      this.session.destroy();
      this.session = null;
    }
    if (this.child) {
      const proc = this.child;
      this.child = null;
      proc.stdin.end();
      proc.kill();
    }
  }

  private ensureSession(): ClientHttp2Session {
    if (this.disposed) {
      throw new Error("Stdio harness disposed");
    }
    if (
      this.session &&
      !this.session.closed &&
      !this.session.destroyed &&
      this.child &&
      !this.child.killed &&
      this.child.exitCode === null
    ) {
      return this.session;
    }

    const proc = spawn(this.options.command, [...(this.options.args ?? [])], {
      cwd: this.options.cwd,
      env: this.options.env ? { ...process.env, ...this.options.env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    proc.stderr.resume();
    this.child = proc;

    const duplex = createStdioDuplex(proc.stdout, proc.stdin);
    const session = http2.connect("http://localhost", {
      createConnection: () => duplex,
    });
    this.session = session;

    if (this.options.reverseServerTransport) {
      const reverseReq = session.request({ ":method": "POST", ":path": "/reverse" });
      reverseReq.once("error", () => {});
      this.stopReverseServer = attachHttp2Server(
        this.options.reverseServerTransport,
        attachHttp2Shims(reverseReq),
      );
    }

    const retire = () => {
      if (this.session === session) this.session = null;
      if (this.child === proc) this.child = null;
      this.stopReverseServer?.();
      this.stopReverseServer = null;
      if (!session.destroyed) session.destroy();
    };

    session.once("error", retire);
    session.once("close", retire);
    proc.stdin.on("error", () => {
      retire();
      proc.kill();
    });
    proc.once("exit", retire);
    proc.once("error", retire);

    return session;
  }
}
