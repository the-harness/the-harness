import { readFileSync } from "node:fs";
import type { Plugin } from "vite-plus";

const ASSET_OR_STYLE_RE = /\.(?:css|scss|sass|less|styl|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|html|json|wasm)$/;

let appDependencies: Set<string> | undefined;

function getAppDependencies(): Set<string> {
  if (appDependencies) return appDependencies;
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  appDependencies = new Set(Object.keys(pkg.dependencies ?? {}));
  return appDependencies;
}

function getPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

export function isSharedPluginSpecifier(specifier: string): boolean {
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

export function pluginImports(): Plugin[] {
  const specifierRefs = new Map<string, string>();
  const resolvedIdRefs = new Map<string, string>();
  const sharedAliases: Array<{ find: string; replacement: string }> = [];

  return [
    {
      name: "harness:web-plugin-imports",
      apply: (_config, { command, isSsrBuild }) => command === "build" && !isSsrBuild,
      enforce: "pre",
      configResolved(config) {
        sharedAliases.length = 0;
        for (const entry of config.resolve.alias) {
          if (typeof entry.find === "string" && isSharedPluginSpecifier(entry.find)) {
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
        if (!isSharedPluginSpecifier(source)) return;
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved || resolved.external) return resolved;
        if (resolved.id.startsWith("\0") || resolved.id.includes("?") || ASSET_OR_STYLE_RE.test(resolved.id)) {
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
      name: "harness:web-plugin-importmap",
      apply: (_config, { command, isSsrBuild }) => command === "build" && !isSsrBuild,
      enforce: "post",
      generateBundle(_options, bundle) {
        const htmlAsset = bundle["index.html"];
        if (!htmlAsset || htmlAsset.type !== "asset" || typeof htmlAsset.source !== "string") {
          throw new Error("Missing index.html asset for web plugin import map.");
        }
        const imports: Record<string, string> = {};
        for (const [specifier, refId] of [...specifierRefs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
          imports[specifier] = `/${this.getFileName(refId)}`;
        }
        const tag = `<script type="importmap">${JSON.stringify({ imports })}</script>`;
        htmlAsset.source = htmlAsset.source.replace("<meta charset=\"UTF-8\" />", `<meta charset="UTF-8" />\n    ${tag}`);
      },
    },
  ];
}
