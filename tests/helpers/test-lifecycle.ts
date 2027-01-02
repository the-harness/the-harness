import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { join } from "node:path";
import { onTestFinished, vi } from "vite-plus/test";

export function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const dir = mkdtempSync(join(artifacts, prefix));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export function stubServerEnv(overrides: Record<string, string | undefined> = {}): void {
  const env: Record<string, string | undefined> = {
    HARNESS_DATA_DIR: ":memory:",
    HARNESS_SECRET_STORAGE_KEY_FILE: undefined,
    ANTHROPIC_AUTH_TOKEN: undefined,
    DEEPSEEK_API_KEY: undefined,
    ...overrides,
  };
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
}

export interface TempExtensionOptions {
  readonly name: string;
  readonly publisher?: string;
  readonly version?: string;
  readonly dir?: string;
  readonly main?: string;
  readonly manifest?: Record<string, unknown>;
}

export function createTempExtension(options: TempExtensionOptions): string {
  const extDir = options.dir ?? createTempDir(`ext-${options.name}-`);
  mkdirSync(extDir, { recursive: true });
  const manifest: Record<string, unknown> = {
    name: options.name,
    publisher: options.publisher ?? "test",
    version: options.version ?? "0.0.1",
    engines: { vscode: "^1.90.0" },
    ...(options.main !== undefined ? { main: "./extension.js" } : {}),
    ...options.manifest,
  };
  writeFileSync(join(extDir, "package.json"), JSON.stringify(manifest, null, 2));
  if (options.main !== undefined) {
    writeFileSync(join(extDir, "extension.js"), options.main);
  }
  return extDir;
}

export interface HttpFixtureServer {
  readonly server: Server;
  readonly port: number;
  readonly url: string;
}

export async function createHttpFixtureServer(
  handler: RequestListener,
): Promise<HttpFixtureServer> {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Expected IPv4 TCP address for HTTP fixture server");
  }
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
  };
}
