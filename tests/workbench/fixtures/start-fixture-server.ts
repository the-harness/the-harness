import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { createServer, type Plugin, type UserConfig } from "vite-plus";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const webRequire = createRequire(resolve(repoRoot, "apps/web/package.json"));

export interface FixtureServerOptions {
  fixture: string;
  resolveId?: (id: string, importer: string | undefined, mock: string) => string | undefined;
  unocss?: boolean;
  resolveWorkspacePackages?: boolean;
  resolve?: UserConfig["resolve"];
}

export interface FixtureServer {
  url: string;
  origin: string;
  close: () => Promise<void>;
}

export function resolveWebPackage(specifier: string): string {
  return webRequire.resolve(specifier);
}

export async function startFixtureServer(options: FixtureServerOptions): Promise<FixtureServer> {
  const mock = resolve(repoRoot, "tests/workbench/fixtures", options.fixture, "mock.ts");
  const tokenParam = `token=${options.fixture}`;
  const cookieToken = `fixture_token=${options.fixture}`;

  const fixturePlugin: Plugin = {
    name: `fixture:${options.fixture}`,
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const hasQueryToken = req.url?.includes(tokenParam) ?? false;
        const hasCookie = req.headers.cookie?.includes(cookieToken) ?? false;
        const hasReferer = req.headers.referer?.includes(tokenParam) ?? false;
        if (!hasQueryToken && !hasCookie && !hasReferer) {
          res.statusCode = 403;
          res.end("Token required");
          return;
        }
        if (hasQueryToken) {
          res.setHeader("Set-Cookie", `${cookieToken}; Path=/; HttpOnly; SameSite=Lax`);
        }
        next();
      });
    },
    resolveId(id, importer) {
      const mocked = options.resolveId?.(id, importer, mock);
      if (mocked !== undefined) return mocked;
      if (options.resolveWorkspacePackages && id.startsWith("@harness/")) {
        const [name, ...subpath] = id.slice("@harness/".length).split("/");
        const packageRoot = resolve(repoRoot, "packages", name!);
        const manifest = JSON.parse(
          readFileSync(resolve(packageRoot, "package.json"), "utf8"),
        ) as { exports?: Record<string, unknown> };
        const entry = manifest.exports?.[subpath.length ? `./${subpath.join("/")}` : "."];
        if (typeof entry === "string") return resolve(packageRoot, entry);
      }
    },
  };

  const plugins: UserConfig["plugins"] = [fixturePlugin, vue()];
  if (options.unocss) {
    const { default: UnoCSS } = (await import(
      pathToFileURL(webRequire.resolve("unocss/vite")).href
    )) as { default: typeof import("unocss/vite").default };
    plugins.push(
      UnoCSS({
        configFile: resolve(repoRoot, "apps/web/uno.config.ts"),
        inspector: false,
      }),
    );
  }

  const server = await createServer({
    root: repoRoot,
    configFile: false,
    oxc: { decorator: { legacy: true } },
    plugins,
    resolve: options.resolve,
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      watch: null,
    },
    optimizeDeps: { noDiscovery: true },
    appType: "spa",
  });

  await server.listen();
  const address = server.httpServer?.address() as AddressInfo | null;
  if (!address || typeof address === "string") {
    await server.close();
    throw new Error(`Fixture server ${options.fixture} did not bind a TCP port`);
  }

  const origin = `http://127.0.0.1:${address.port}`;
  const url = `${origin}/tests/workbench/fixtures/${options.fixture}/index.html?${tokenParam}`;
  return {
    url,
    origin,
    close: () => server.close(),
  };
}
