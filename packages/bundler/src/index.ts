import { readFile } from "node:fs/promises";
import { basename, dirname, extname, posix } from "node:path";
import { exports as resolveExports } from "resolve.exports";
import type { Plugin } from "vite-plus";

export interface BundleEsmOptions {
  readonly entry: string;
  readonly externals?: readonly string[];
  readonly platform?: "browser" | "node";
  readonly readFile?: (path: string) => Promise<Uint8Array | undefined>;
}

export interface BundleAsset {
  readonly code: Uint8Array;
  readonly contentType: string;
}

export interface EsmBundle {
  readonly entry: string;
  readonly assets: Readonly<Record<string, BundleAsset>>;
  readonly imports: readonly string[];
  readonly css?: string;
}

const staticImportPattern = /(?:^|[;\n])\s*(?:import|export)\s+(?:[^"'`]*?\sfrom\s+)?(["'])([^"']+)\1/g;

const MIME_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const BINARY_ASSET_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".svg",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".wasm",
]);

function mimeType(fileName: string): string {
  return MIME_TYPES[extname(fileName).toLowerCase()] ?? "application/octet-stream";
}

function isExternalSpecifier(specifier: string, externals: ReadonlySet<string>): boolean {
  return externals.has(specifier);
}

interface TsconfigPathRule {
  readonly prefix: string;
  readonly suffix: string;
  readonly targets: readonly string[];
}

function stripJsoncComments(text: string): string {
  return text
    .replace(/\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g, (m, comment) => (comment ? "" : m))
    .replace(/,\s*([}\]])/g, "$1");
}

async function readTsconfigConfig(
  tsconfigPath: string,
  readBytes: (path: string) => Promise<Uint8Array | undefined>,
  depth = 0,
): Promise<{ baseUrl?: string; paths?: Record<string, string[]> } | undefined> {
  if (depth > 8) return undefined;
  const raw = await readBytes(tsconfigPath);
  if (!raw) return undefined;
  let parsed: {
    extends?: string;
    compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
  };
  try {
    parsed = JSON.parse(stripJsoncComments(Buffer.from(raw).toString("utf8")));
  } catch {
    return undefined;
  }
  const dir = posix.dirname(tsconfigPath);
  let parent: { baseUrl?: string; paths?: Record<string, string[]> } | undefined;
  if (typeof parsed.extends === "string" && (parsed.extends.startsWith(".") || parsed.extends.startsWith("/"))) {
    const extPath = posix.resolve(dir, parsed.extends.endsWith(".json") ? parsed.extends : `${parsed.extends}.json`);
    parent = await readTsconfigConfig(extPath, readBytes, depth + 1);
  }
  const opts = parsed.compilerOptions ?? {};
  const baseUrl = opts.baseUrl ? posix.resolve(dir, opts.baseUrl) : parent?.baseUrl ?? dir;
  const paths = { ...parent?.paths, ...opts.paths };
  return { baseUrl, paths };
}

async function loadTsconfigRules(
  startDir: string,
  readBytes: (path: string) => Promise<Uint8Array | undefined>,
): Promise<TsconfigPathRule[]> {
  let dir = startDir;
  while (true) {
    const candidate = posix.join(dir, "tsconfig.json");
    const cfg = await readTsconfigConfig(candidate, readBytes);
    if (cfg?.paths) {
      const base = cfg.baseUrl ?? dir;
      const rules: TsconfigPathRule[] = [];
      for (const [pattern, targets] of Object.entries(cfg.paths)) {
        const star = pattern.indexOf("*");
        const prefix = star === -1 ? pattern : pattern.slice(0, star);
        const suffix = star === -1 ? "" : pattern.slice(star + 1);
        rules.push({
          prefix,
          suffix,
          targets: targets.map((t) => posix.resolve(base, t)),
        });
      }
      return rules;
    }
    if (await readBytes(posix.join(dir, "package.json"))) break;
    const parent = posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [];
}

async function probeFileWith(
  base: string,
  exists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.vue`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    posix.join(base, "index.ts"),
    posix.join(base, "index.tsx"),
    posix.join(base, "index.vue"),
    posix.join(base, "index.js"),
    posix.join(base, "index.mjs"),
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return undefined;
}

async function matchTsconfigPaths(
  specifier: string,
  rules: readonly TsconfigPathRule[],
  exists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  for (const rule of rules) {
    if (!specifier.startsWith(rule.prefix) || !specifier.endsWith(rule.suffix)) continue;
    const matched = specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length);
    for (const target of rule.targets) {
      const resolved = await probeFileWith(target.replace("*", matched), exists);
      if (resolved) return resolved;
    }
  }
  return undefined;
}

async function readPrebuiltEsm(entry: string): Promise<EsmBundle> {
  const ext = extname(entry);
  if (ext !== ".js" && ext !== ".mjs") {
    throw new Error("Only pre-built .js/.mjs entries can be served without vite-plus.");
  }
  const code = await readFile(entry, "utf8");
  const imports = new Set<string>();
  for (const match of code.matchAll(staticImportPattern)) {
    const specifier = match[2];
    if (!specifier) continue;
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      throw new Error(`Pre-built entry cannot use relative import ${specifier} without vite-plus.`);
    }
    imports.add(specifier);
  }
  const entryName = basename(entry);
  return {
    entry: entryName,
    assets: {
      [entryName]: {
        code: Buffer.from(code, "utf8"),
        contentType: "text/javascript; charset=utf-8",
      },
    },
    imports: [...imports],
  };
}

function createRemoteFsPlugin(
  readRemoteFile: (path: string) => Promise<Uint8Array | undefined>,
  externals: ReadonlySet<string>,
): Plugin {
  const cache = new Map<string, Promise<Uint8Array | undefined>>();

  function readCached(path: string): Promise<Uint8Array | undefined> {
    let pending = cache.get(path);
    if (!pending) {
      pending = readRemoteFile(path);
      cache.set(path, pending);
    }
    return pending;
  }

  let tsconfigRulesPromise: Promise<TsconfigPathRule[]> | undefined;

  async function probeFile(base: string): Promise<string | undefined> {
    return probeFileWith(base, async (candidate) => Boolean(await readCached(candidate)));
  }

  function getTsconfigRules(entryDir: string): Promise<TsconfigPathRule[]> {
    return (tsconfigRulesPromise ??= loadTsconfigRules(entryDir, readCached));
  }

  async function resolvePackage(specifier: string, fromDir: string): Promise<string | undefined> {
    const parts = specifier.split("/");
    const pkgName = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
    if (!pkgName) return undefined;
    const subpath = specifier.length > pkgName.length ? `.${specifier.slice(pkgName.length)}` : ".";

    let dir = fromDir;
    while (true) {
      const pkgRoot = posix.join(dir, "node_modules", pkgName);
      const rawPkg = await readCached(posix.join(pkgRoot, "package.json"));
      if (rawPkg) {
        const pkg = JSON.parse(Buffer.from(rawPkg).toString("utf8")) as {
          exports?: unknown;
          module?: string;
          main?: string;
        };
        if (pkg.exports != null) {
          const target = resolveExports(pkg, subpath, {
            unsafe: true,
            conditions: ["browser", "import", "default"],
          })?.[0];
          if (target) {
            const resolved = await probeFile(posix.resolve(pkgRoot, target));
            if (resolved) return resolved;
          }
        }
        if (subpath === ".") {
          const mainTarget = pkg.module ?? pkg.main ?? "index.js";
          const resolved = await probeFile(posix.resolve(pkgRoot, mainTarget));
          if (resolved) return resolved;
        } else {
          const resolved = await probeFile(posix.resolve(pkgRoot, subpath));
          if (resolved) return resolved;
        }
      }
      const parent = posix.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return undefined;
  }

  return {
    name: "harness:remote-fs",
    enforce: "pre",
    async resolveId(source, importer) {
      if (isExternalSpecifier(source, externals)) return { id: source, external: true };
      if (!importer) return source;
      if (source.startsWith("\0") || source.includes("?vue")) return null;
      const [cleanSource, query] = source.split("?", 2);
      const cleanImporter = importer.split("?", 1)[0] ?? importer;
      const fromDir = posix.dirname(cleanImporter);
      const resolved = cleanSource.startsWith(".") || cleanSource.startsWith("/")
        ? await probeFile(cleanSource.startsWith("/") ? cleanSource : posix.resolve(fromDir, cleanSource))
        : (await matchTsconfigPaths(cleanSource, await getTsconfigRules(fromDir), async (c) => Boolean(await readCached(c)))) ??
          (await resolvePackage(cleanSource, fromDir));
      if (!resolved) return null;
      return query ? `${resolved}?${query}` : resolved;
    },
    async load(id) {
      if (id.startsWith("\0") || id.includes("?vue")) return null;
      const [filePath, query] = id.split("?", 2);
      const data = await readCached(filePath);
      if (!data) return null;
      const params = query ? new URLSearchParams(query) : undefined;
      if (params?.has("raw")) {
        return `export default ${JSON.stringify(Buffer.from(data).toString("utf8"))};`;
      }
      if (params?.has("url") || BINARY_ASSET_EXTS.has(extname(filePath).toLowerCase())) {
        const refId = this.emitFile({ type: "asset", name: basename(filePath), source: data });
        return `export default ${JSON.stringify(`__HARNESS_ASSET_${refId}__`)};`;
      }
      return Buffer.from(data).toString("utf8");
    },
    renderChunk(code) {
      if (!code.includes("__HARNESS_ASSET_")) return null;
      return code.replaceAll(/(['"`])__HARNESS_ASSET_([a-zA-Z0-9_-]+)__\1/g, (_match, _quote, refId: string) => {
        const fileName = this.getFileName(refId);
        return `new URL(${JSON.stringify(`./${fileName}`)}, import.meta.url).href`;
      });
    },
  };
}

function createLocalTsconfigPlugin(entryDir: string): Plugin {
  const readLocal = (path: string) => readFile(path).catch(() => undefined);
  let rulesPromise: Promise<TsconfigPathRule[]> | undefined;
  return {
    name: "harness:local-tsconfig-paths",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!importer || source.startsWith(".") || source.startsWith("/") || source.startsWith("\0")) return null;
      const [cleanSource, query] = source.split("?", 2);
      const rules = await (rulesPromise ??= loadTsconfigRules(entryDir, readLocal));
      if (rules.length === 0) return null;
      const resolved = await matchTsconfigPaths(cleanSource, rules, async (c) => Boolean(await readLocal(c)));
      if (!resolved) return null;
      return query ? `${resolved}?${query}` : resolved;
    },
  };
}

export async function bundleEsm({
  entry,
  externals = [],
  platform = "browser",
  readFile: remoteRead,
}: BundleEsmOptions): Promise<EsmBundle> {
  const { build } = await import("vite-plus");
  const { default: vue } = await import("@vitejs/plugin-vue");
  const externalSet = new Set(externals);
  let result;
  try {
    result = await build({
      root: dirname(entry),
      base: "./",
      configFile: false,
      envDir: false,
      publicDir: false,
      logLevel: "silent",
      plugins: remoteRead
        ? [createRemoteFsPlugin(remoteRead, externalSet), vue()]
        : [createLocalTsconfigPlugin(dirname(entry)), vue()],
      ...(platform === "node" ? { ssr: { noExternal: true } } : {}),
      build:
        platform === "node"
          ? {
              ssr: true,
              target: "node26",
              write: false,
              rolldownOptions: {
                input: entry,
                external: [...externals, /^node:/],
                output: {
                  entryFileNames: "[name].mjs",
                  chunkFileNames: "[name]-[hash].mjs",
                },
              },
            }
          : {
              target: "es2024",
              write: false,
              lib: { entry, formats: ["es"], cssFileName: "style" },
              rolldownOptions: {
                external: [...externals],
              },
            },
    });
  } catch (error) {
    if (!remoteRead && error instanceof Error && error.message.includes("vite-plus is unavailable in stdio mode")) {
      return readPrebuiltEsm(entry);
    }
    throw error;
  }

  const bundle = Array.isArray(result) ? result[0] : result;
  const output = bundle && "output" in bundle ? bundle.output : [];
  const chunks = output.filter((item) => item.type === "chunk");
  const entryChunk = chunks.find((item) => item.isEntry);
  if (!entryChunk) {
    throw new Error("Entry must build to an ESM module.");
  }

  const assets: Record<string, BundleAsset> = {};
  const cssParts: string[] = [];

  for (const item of output) {
    if (item.type === "chunk") {
      assets[item.fileName] = {
        code: Buffer.from(item.code, "utf8"),
        contentType: "text/javascript; charset=utf-8",
      };
    } else if (item.fileName.endsWith(".css")) {
      cssParts.push(typeof item.source === "string" ? item.source : Buffer.from(item.source).toString("utf8"));
    } else {
      assets[item.fileName] = {
        code: typeof item.source === "string" ? Buffer.from(item.source, "utf8") : item.source,
        contentType: mimeType(item.fileName),
      };
    }
  }

  const imports = new Set<string>();
  for (const chunk of chunks) {
    for (const imp of chunk.imports) {
      if (!imp.startsWith(".") && !assets[imp]) {
        imports.add(imp);
      }
    }
  }

  const css = cssParts.length ? cssParts.join("\n") : undefined;
  return {
    entry: entryChunk.fileName,
    assets,
    imports: [...imports],
    ...(css ? { css } : {}),
  };
}
