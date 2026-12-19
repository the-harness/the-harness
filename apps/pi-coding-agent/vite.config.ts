import { readFileSync } from "node:fs";
import { defineConfig } from "vite-plus";
import { dependencies, description, engines, license, name, version } from "./package.json";

function readWorkspaceCatalog(): Record<string, string> {
  const yaml = readFileSync(new URL("../../pnpm-workspace.yaml", import.meta.url), "utf8");
  const catalog: Record<string, string> = {};
  let inCatalog = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (!inCatalog) {
      if (line.trim() === "catalog:") inCatalog = true;
      continue;
    }
    if (line.length > 0 && !/^\s/.test(line)) break;
    const match = line.match(/^\s+("([^"]+)"|'([^']+)'|([^:\s]+)):\s*(.+?)\s*$/);
    if (!match) continue;
    const key = match[2] ?? match[3] ?? match[4]!;
    catalog[key] = match[5]!.replace(/^["']|["']$/g, "");
  }
  return catalog;
}

function resolveDependencies(deps: Record<string, string>): Record<string, string> {
  const catalog = readWorkspaceCatalog();
  return Object.fromEntries(
    Object.entries(deps).map(([pkg, spec]) => {
      if (spec !== "catalog:") return [pkg, spec];
      const resolved = catalog[pkg];
      if (!resolved) throw new Error(`Missing "${pkg}" in pnpm-workspace.yaml catalog`);
      return [pkg, resolved];
    }),
  );
}

export default defineConfig({
  build: {
    ssr: "src/cli.ts",
    target: "node26",
    rolldownOptions: {
      external: Object.keys(dependencies),
      output: { entryFileNames: "cli.js", banner: "#!/usr/bin/env node" },
    },
  },
  plugins: [
    {
      name: "pi-cli-distribution",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "package.json",
          source: JSON.stringify(
            {
              name,
              version,
              description,
              license,
              engines,
              type: "module",
              bin: { "harness-pi": "./cli.js" },
              dependencies: resolveDependencies(dependencies),
            },
            null,
            2,
          ),
        });
        this.emitFile({
          type: "asset",
          fileName: "LICENSE",
          source: readFileSync(new URL("../../LICENSE", import.meta.url)),
        });
        this.emitFile({
          type: "asset",
          fileName: "NOTICE",
          source: readFileSync(new URL("../../NOTICE", import.meta.url)),
        });
        this.emitFile({
          type: "asset",
          fileName: "LICENSE.pi",
          source: readFileSync(new URL("./LICENSE.pi", import.meta.url)),
        });
      },
    },
  ],
  ssr: { noExternal: true },
});
