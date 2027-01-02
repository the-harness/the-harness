import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import vue from "@vitejs/plugin-vue";
import { createServer } from "vite-plus";

const workspaceRoot = process.cwd();

function workspaceAliases(): Array<{ find: string | RegExp; replacement: string }> {
  const packagesDir = join(workspaceRoot, "packages");
  if (!existsSync(packagesDir)) return [];
  const aliases: Array<{ find: string | RegExp; replacement: string }> = readdirSync(packagesDir, {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const replacement = resolve(packagesDir, entry.name, "src/index.ts");
      return existsSync(replacement)
        ? [{ find: new RegExp(`^@harness/${entry.name}$`), replacement }]
        : [];
    });

  // Some packages import shared catalogs without a direct dependency link.
  // Point them at the hoisted virtual-store copy so tests can load the real graph.
  const pnpmStore = join(workspaceRoot, "node_modules/.pnpm");
  const reactivityDir = existsSync(pnpmStore)
    ? readdirSync(pnpmStore).find((entry) => entry.startsWith("@reactive-vscode+reactivity@"))
    : undefined;
  const reactivityCandidates = [
    ...(reactivityDir !== undefined
      ? [join(pnpmStore, reactivityDir, "node_modules/@reactive-vscode/reactivity/dist/index.js")]
      : []),
    join(workspaceRoot, "packages/llm/node_modules/reactivity/dist/index.js"),
  ];
  const reactivity = reactivityCandidates.find((candidate) => existsSync(candidate));
  if (reactivity !== undefined) {
    aliases.push({ find: /^reactivity$/, replacement: reactivity });
  }
  return aliases;
}

export interface HarnessModules {
  load<T>(path: string): Promise<T>;
  close(): Promise<void>;
}

export interface HarnessModulesOptions {
  /** Take precedence over the workspace aliases, e.g. to point `reactivity` at Vue's copy. */
  readonly aliases?: ReadonlyArray<{ find: string | RegExp; replacement: string }>;
  /** Force a fresh isolated Vite module graph even under Vitest. */
  readonly isolated?: boolean;
}

export async function createHarnessModules(
  options: HarnessModulesOptions = {},
): Promise<HarnessModules> {
  if (process.env.VITEST && !options.isolated && !options.aliases?.length) {
    return {
      load<T>(path: string): Promise<T> {
        return import(resolve(workspaceRoot, path.replace(/^\//, ""))) as Promise<T>;
      },
      async close() {},
    };
  }
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    appType: "custom",
    logLevel: "silent",
    oxc: { decorator: { legacy: true } },
    optimizeDeps: { noDiscovery: true, include: [] },
    resolve: { alias: [...(options.aliases ?? []), ...workspaceAliases()] },
    server: { middlewareMode: true, watch: null },
    plugins: [
      vue(),
      {
        name: "harness:external-module-resolve",
        resolveId(source, importer, options) {
          if (!importer || !source.startsWith("@harness/")) return;
          if (importer.startsWith(`${workspaceRoot}/`)) return;
          return this.resolve(source, join(workspaceRoot, "apps/web/src/server/scope.ts"), {
            ...options,
            skipSelf: true,
          });
        },
      },
    ],
  });
  return {
    load<T>(path: string): Promise<T> {
      return server.ssrLoadModule(path) as Promise<T>;
    },
    close: () => server.close(),
  };
}
