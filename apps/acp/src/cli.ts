import { release } from "node:os";
import { parseArgs } from "node:util";
import { LaunchTelemetryPayload, TelemetryService } from "@harness/telemetry";
import { serveAcpStdio } from "@harness/acp-server";
import { createAcpScope } from "./scope.ts";

// ACP communicates over stdout using newline-delimited JSON; keep console output on stderr.
function redirectConsoleToStderr(): void {
  const write = (...args: unknown[]) => {
    process.stderr.write(`${args.map(String).join(" ")}\n`);
  };
  console.log = write;
  console.info = write;
  console.warn = write;
  console.debug = write;
}

const HELP = `harness-acp [options]

Options:
  -h, --help            Show help
  -v, --version         Show version
      --db <path>       SQLite database path (defaults to HARNESS_DATA_DIR/harness.db or .harness/data/harness.db)
      --preset <id>     Default agent preset ID (e.g. pi, codex, kimi)
      --model <id>      Default model ID
`;

async function main(): Promise<void> {
  redirectConsoleToStderr();

  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      db: { type: "string" },
      preset: { type: "string" },
      model: { type: "string" },
    },
    strict: true,
  });

  if (values.help) {
    process.stderr.write(HELP);
    return;
  }

  if (values.version) {
    process.stderr.write("harness-acp 0.1.0\n");
    return;
  }

  const scope = createAcpScope({ dbPath: values.db });
  try {
    await scope.ready();
    void scope
      .get(TelemetryService)
      .report(
        LaunchTelemetryPayload.create({
          entry: "acp",
          commit: process.env["HARNESS_COMMIT"] ?? "dev",
          os: process.platform,
          osVersion: release(),
          arch: process.arch,
          locale: Intl.DateTimeFormat().resolvedOptions().locale || "unknown",
        }),
      );
    const running = serveAcpStdio(scope, {
      defaultPresetId: values.preset,
      defaultModelId: values.model,
    });

    const shutdown = () => {
      running.close();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    try {
      await running.connection.closed;
    } finally {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
    }
  } finally {
    scope.dispose();
  }
}

void main().catch((error) => {
  process.stderr.write(`harness-acp fatal error: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
