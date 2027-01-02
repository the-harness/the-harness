#!/usr/bin/env node
import { parseArgs } from "node:util";
import { applyDefaultInstalledDataDir, registerVersionPid } from "./server/installed.ts";

declare const __HARNESS_VERSION__: string | undefined;

function getVersion(): string {
  if (typeof __HARNESS_VERSION__ === "string" && __HARNESS_VERSION__) {
    return __HARNESS_VERSION__;
  }
  return "0.1.0-dev";
}

async function readIpcStartupOptions(): Promise<{
  readonly host?: string;
  readonly port?: number;
  readonly dataDir?: string;
  readonly browserProxyCertsDir?: string;
  readonly password?: string;
  readonly installed?: boolean;
} | undefined> {
  if (!process.channel) return undefined;
  return new Promise((resolve) => {
    const cleanup = () => {
      process.off("message", onMessage);
      process.off("disconnect", onDisconnect);
      process.disconnect?.();
    };
    const onMessage = (message: unknown) => {
      cleanup();
      resolve(
        message && typeof message === "object"
          ? (message as {
              readonly host?: string;
              readonly port?: number;
              readonly dataDir?: string;
              readonly browserProxyCertsDir?: string;
              readonly password?: string;
              readonly installed?: boolean;
            })
          : undefined,
      );
    };
    const onDisconnect = () => {
      cleanup();
      resolve(undefined);
    };
    process.once("message", onMessage);
    process.once("disconnect", onDisconnect);
  });
}

function redirectConsoleToStderr(): void {
  const write = (...args: unknown[]) => {
    process.stderr.write(`${args.map(String).join(" ")}\n`);
  };
  console.log = write;
  console.info = write;
  console.warn = write;
  console.debug = write;
}

const HELP = `harness [command] [options]

Commands:
  web                   Start the web server (default)
  stdio                 Start the stdio transport server
  version               Show version information

Options:
  -h, --help            Show help
  -v, --version         Show version
      --host <host>     Web server host (default: 0.0.0.0)
      --port <port>     Web server port (default: 2233)
      --reset-token     Reset web access token on startup
      --data-dir <path> Data directory path (or :memory:)
      --json            Output version information as JSON
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
      host: { type: "string" },
      port: { type: "string" },
      "reset-token": { type: "boolean", default: false },
      "data-dir": { type: "string" },
      json: { type: "boolean", default: false },
    },
    strict: true,
  });

  const command = positionals[0] ?? "web";

  if (values.help || command === "help") {
    process.stdout.write(HELP);
    return;
  }

  const version = getVersion();
  if (values.version || command === "version") {
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify({
          version,
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        })}\n`,
      );
    } else {
      process.stdout.write(`${version}\n`);
    }
    return;
  }

  const ipcOptions = command === "web" ? await readIpcStartupOptions() : undefined;

  if (values["data-dir"] !== undefined) {
    process.env.HARNESS_DATA_DIR = values["data-dir"];
  }
  if (!ipcOptions?.dataDir) {
    applyDefaultInstalledDataDir();
  }

  registerVersionPid();

  if (command === "stdio") {
    redirectConsoleToStderr();
    const { startStdioServer } = await import("./server/stdio.ts");
    await startStdioServer();
    return;
  }

  if (command === "web") {
    const { startWebServer } = await import("./server/prod.ts");
    await startWebServer({
      ...ipcOptions,
      host: values.host ?? ipcOptions?.host,
      port: values.port !== undefined ? Number(values.port) : ipcOptions?.port,
      dataDir: values["data-dir"] ?? ipcOptions?.dataDir,
      resetToken: values["reset-token"],
    });
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
  process.exitCode = 1;
}

void main().catch((error) => {
  process.stderr.write(
    `harness fatal error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
