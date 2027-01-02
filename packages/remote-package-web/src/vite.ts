import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import type { Plugin, ViteDevServer } from "vite-plus";

const ASSET_OR_STYLE_RE =
  /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|html|json|wasm)$/;
const HOST_API_MODULE_ID = "virtual:harness-host-api";
const RESOLVED_HOST_API_MODULE_ID = `\0${HOST_API_MODULE_ID}`;
const HOST_API_SENTINEL = "__HARNESS_HOST_API_JSON__";
const HOST_API_PLACEHOLDER_RE = /(['"`])__HARNESS_HOST_API_JSON__\1/g;
const DEV_IMPORT_PREFIX = "/@harness-extension-imports/";
const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+([^;"']*?\sfrom\s+)?(["'])([^"']+)\2|import\s*\(\s*(["'])([^"']+)\4\s*\)/g;
const TYPE_ONLY_CLAUSE_RE = /^type(?:\s*\{|\s+(?:\*|[\w$]))/;
const SCRIPT_BLOCK_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const SOURCE_EXTS = ["", ".ts", ".tsx", ".mts", ".vue", ".js", ".mjs"];

export interface ExtensionImportsOptions {
  readonly appDir: string;
  readonly entryFiles?: readonly string[];
  readonly mainEntry?: string;
}

function getPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

function probeLocalFile(base: string): string | undefined {
  for (const ext of SOURCE_EXTS) {
    const candidate = `${base}${ext}`;
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  for (const idx of ["index.ts", "index.tsx", "index.vue", "index.js", "index.mjs"]) {
    const candidate = join(base, idx);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return undefined;
}

function pickExportTarget(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry)) {
    for (const item of entry) {
      const found = pickExportTarget(item);
      if (found) return found;
    }
    return undefined;
  }
  if (entry && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    for (const cond of ["browser", "import", "default"]) {
      if (cond in record) {
        const found = pickExportTarget(record[cond]);
        if (found) return found;
      }
    }
  }
  return undefined;
}

function isTypeOnlyClause(rawClause: string): boolean {
  const clause = rawClause.replace(/\s+from\s+$/, "").trim();
  if (TYPE_ONLY_CLAUSE_RE.test(clause)) return true;
  if (clause.startsWith("{") && clause.endsWith("}")) {
    const items = clause
      .slice(1, -1)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return items.length > 0 && items.every((item) => /^type\s+(?!as\s+[\w$]+$)/.test(item));
  }
  return false;
}

function extractSpecifiers(filePath: string): string[] {
  const raw = readFileSync(filePath, "utf8");
  const sources =
    extname(filePath) === ".vue"
      ? [...raw.matchAll(SCRIPT_BLOCK_RE)].map((m) => m[1] ?? "")
      : [raw];
  const result: string[] = [];
  for (const code of sources) {
    for (const match of code.matchAll(IMPORT_RE)) {
      if (match[1] && isTypeOnlyClause(match[1])) continue;
      const spec = match[3] ?? match[5];
      if (spec) result.push(spec);
    }
  }
  return result;
}

export function extensionImports(options: ExtensionImportsOptions): Plugin[] {
  const appDir = resolve(options.appDir);
  const mainEntry = options.mainEntry
    ? resolve(appDir, options.mainEntry)
    : resolve(appDir, "src/main.ts");
  const entryFiles = options.entryFiles
    ? options.entryFiles.map((file) => resolve(appDir, file))
    : [mainEntry, resolve(appDir, "src/reactivity.ts")];
  const requireFromApp = createRequire(join(appDir, "package.json"));

  let appDependencies: Set<string> | undefined;
  function getAppDependencies(): Set<string> {
    if (appDependencies) return appDependencies;
    const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    appDependencies = new Set(Object.keys(pkg.dependencies ?? {}));
    return appDependencies;
  }

  function readPackageJson(
    pkgName: string,
    specifier = pkgName,
  ):
    | { name?: string; version?: string; exports?: unknown; main?: string; module?: string }
    | undefined {
    for (const candidate of [`${pkgName}/package.json`, specifier, pkgName]) {
      try {
        let dir = dirname(requireFromApp.resolve(candidate));
        while (true) {
          try {
            const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
              name?: string;
              version?: string;
              exports?: unknown;
              main?: string;
              module?: string;
            };
            if (pkg.name) return pkg;
          } catch {}
          const parent = dirname(dir);
          if (parent === dir) break;
          dir = parent;
        }
      } catch {}
    }
    return undefined;
  }

  function readPackageVersion(specifier: string): string | undefined {
    const pkgName = getPackageName(specifier);
    const pkg = readPackageJson(pkgName, specifier);
    if (pkg?.version) return pkg.version;
    return pkgName.startsWith("@harness/") ? "0.1.0" : undefined;
  }

  function resolveWorkspaceEntry(specifier: string): string | undefined {
    const pkgName = getPackageName(specifier);
    if (!pkgName.startsWith("@harness/")) return undefined;
    try {
      return requireFromApp.resolve(specifier);
    } catch {}
    const pkg = readPackageJson(pkgName, specifier);
    if (!pkg) return undefined;
    try {
      let dir = dirname(requireFromApp.resolve(pkgName));
      while (!existsSync(join(dir, "package.json"))) {
        const parent = dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
      }
      const subpath =
        specifier.length > pkgName.length ? `.${specifier.slice(pkgName.length)}` : ".";
      if (pkg.exports && typeof pkg.exports === "object") {
        const target = pickExportTarget((pkg.exports as Record<string, unknown>)[subpath]);
        if (target) return probeLocalFile(resolve(dir, target));
      } else if (typeof pkg.exports === "string" && subpath === ".") {
        return probeLocalFile(resolve(dir, pkg.exports));
      }
      if (subpath === ".") {
        return probeLocalFile(resolve(dir, pkg.module ?? pkg.main ?? "index.ts"));
      }
      return probeLocalFile(resolve(dir, subpath));
    } catch {
      return undefined;
    }
  }

  function isSharedExtensionSpecifier(specifier: string): boolean {
    if (
      specifier.startsWith(".") ||
      specifier.startsWith("/") ||
      specifier.startsWith("\0") ||
      specifier.includes(":") ||
      specifier.includes("?") ||
      ASSET_OR_STYLE_RE.test(specifier)
    ) {
      return false;
    }
    const pkgName = getPackageName(specifier);
    return pkgName.startsWith("@harness/") || getAppDependencies().has(pkgName);
  }

  function discoverClientHostSpecifiers(): string[] {
    const visited = new Set<string>();
    const specifiers = new Set<string>();
    const queue = [...entryFiles];
    specifiers.add("reactivity");

    while (queue.length > 0) {
      const file = queue.pop()!;
      if (visited.has(file) || file.includes("/node_modules/")) continue;
      visited.add(file);
      let imports: string[];
      try {
        imports = extractSpecifiers(file);
      } catch {
        continue;
      }
      const dir = dirname(file);
      for (const spec of imports) {
        if (spec.startsWith(".")) {
          const next = probeLocalFile(resolve(dir, spec));
          if (next) queue.push(next);
          continue;
        }
        if (isSharedExtensionSpecifier(spec)) {
          specifiers.add(spec);
          const workspaceFile = resolveWorkspaceEntry(spec);
          if (workspaceFile) queue.push(workspaceFile);
        }
      }
    }
    return [...specifiers].sort();
  }

  function buildHostApi(specifiers: Iterable<string>): Record<string, string> {
    const api: Record<string, string> = {};
    for (const specifier of [...specifiers].sort()) {
      const version = readPackageVersion(specifier);
      if (version) api[specifier] = version;
    }
    return api;
  }

  const specifierRefs = new Map<string, string>();
  const resolvedIdRefs = new Map<string, string>();
  const sharedAliases: Array<{ find: string; replacement: string }> = [];
  let devHostApi: Record<string, string> | undefined;
  let devServer: ViteDevServer | undefined;
  let isServe = false;

  function getDevHostApi(): Record<string, string> {
    return (devHostApi ??= buildHostApi(discoverClientHostSpecifiers()));
  }

  return [
    {
      name: "harness:web-host-api",
      apply: (_config, { isSsrBuild }) => !isSsrBuild,
      enforce: "pre",
      configResolved(config) {
        isServe = config.command === "serve";
      },
      resolveId(id) {
        if (id === HOST_API_MODULE_ID) return RESOLVED_HOST_API_MODULE_ID;
      },
      load(id) {
        if (id !== RESOLVED_HOST_API_MODULE_ID) return;
        if (isServe) {
          return `export const hostApi = ${JSON.stringify(getDevHostApi())};`;
        }
        return `export const hostApi = JSON.parse(${JSON.stringify(HOST_API_SENTINEL)});`;
      },
    },
    {
      name: "harness:web-extension-imports-dev",
      apply: (_config, { command, isSsrBuild }) => command === "serve" && !isSsrBuild,
      enforce: "pre",
      configureServer(server) {
        devServer = server;
      },
      resolveId(id) {
        if (id.startsWith(DEV_IMPORT_PREFIX) && id.endsWith(".js")) return `\0${id}`;
      },
      async load(id) {
        if (!id.startsWith(`\0${DEV_IMPORT_PREFIX}`)) return;
        const specifier = id.slice(1 + DEV_IMPORT_PREFIX.length, -3);
        let hasDefault = false;
        try {
          const resolved = await this.resolve(specifier, mainEntry, { skipSelf: true });
          if (resolved && !resolved.external && devServer) {
            const transformed = await devServer.transformRequest(resolved.id);
            if (transformed?.code) {
              const ast = this.parse(transformed.code) as {
                body: Array<{ type: string; specifiers?: Array<{ exported?: { name?: string } }> }>;
              };
              hasDefault = ast.body.some(
                (node) =>
                  node.type === "ExportDefaultDeclaration" ||
                  (node.type === "ExportNamedDeclaration" &&
                    node.specifiers?.some((s) => s.exported?.name === "default")),
              );
            }
          }
        } catch {}
        return hasDefault
          ? `export * from ${JSON.stringify(specifier)};\nexport { default } from ${JSON.stringify(specifier)};`
          : `export * from ${JSON.stringify(specifier)};`;
      },
      transformIndexHtml() {
        const imports = Object.fromEntries(
          Object.keys(getDevHostApi()).map((specifier) => [
            specifier,
            `${DEV_IMPORT_PREFIX}${specifier}.js`,
          ]),
        );
        return [
          {
            tag: "script",
            attrs: { type: "importmap" },
            children: JSON.stringify({ imports }),
            injectTo: "head-prepend",
          },
        ];
      },
    },
    {
      name: "harness:web-extension-imports",
      apply: (_config, { command, isSsrBuild }) => command === "build" && !isSsrBuild,
      enforce: "pre",
      configResolved(config) {
        sharedAliases.length = 0;
        for (const entry of config.resolve.alias) {
          if (typeof entry.find === "string" && isSharedExtensionSpecifier(entry.find)) {
            sharedAliases.push({ find: entry.find, replacement: entry.replacement });
          }
        }
      },
      buildStart() {
        specifierRefs.clear();
        resolvedIdRefs.clear();
        for (const { find, replacement } of sharedAliases) {
          let refId = resolvedIdRefs.get(replacement);
          if (!refId) {
            refId = this.emitFile({
              type: "chunk",
              id: replacement,
              preserveSignature: "strict",
            });
            resolvedIdRefs.set(replacement, refId);
          }
          specifierRefs.set(find, refId);
        }
      },
      async resolveId(source, importer, options) {
        if (!isSharedExtensionSpecifier(source)) return;
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved || resolved.external) return resolved;
        if (
          resolved.id.startsWith("\0") ||
          resolved.id.includes("?") ||
          ASSET_OR_STYLE_RE.test(resolved.id)
        ) {
          return resolved;
        }
        let refId = resolvedIdRefs.get(resolved.id);
        if (!refId) {
          refId = this.emitFile({
            type: "chunk",
            id: resolved.id,
            preserveSignature: "strict",
          });
          resolvedIdRefs.set(resolved.id, refId);
        }
        specifierRefs.set(source, refId);
        return resolved;
      },
    },
    {
      name: "harness:web-extension-importmap",
      apply: (_config, { command, isSsrBuild }) => command === "build" && !isSsrBuild,
      enforce: "post",
      generateBundle(_options, bundle) {
        const htmlAsset = bundle["index.html"];
        if (!htmlAsset || htmlAsset.type !== "asset" || typeof htmlAsset.source !== "string") {
          throw new Error("Missing index.html asset for web extension import map.");
        }
        const imports: Record<string, string> = {};
        for (const [specifier, refId] of [...specifierRefs.entries()].sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          imports[specifier] = `/${this.getFileName(refId)}`;
        }
        const prodHostApi = buildHostApi(Object.keys(imports));
        const encodedHostApi = JSON.stringify(JSON.stringify(prodHostApi));
        for (const item of Object.values(bundle)) {
          if (item.type === "chunk" && item.code.includes(HOST_API_SENTINEL)) {
            item.code = item.code.replaceAll(HOST_API_PLACEHOLDER_RE, () => encodedHostApi);
          }
        }
        const tag = `<script type="importmap">${JSON.stringify({ imports })}</script>`;
        htmlAsset.source = htmlAsset.source.replace(
          '<meta charset="UTF-8" />',
          `<meta charset="UTF-8" />\n    ${tag}`,
        );
      },
    },
  ];
}
