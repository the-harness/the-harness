import { unwatchFile, watchFile, type Stats } from "node:fs";
import { fileURLToPath } from "node:url";
import { DiHmrPlugin } from "../../packages/di/src/vite.ts";
import { defineConfig } from "vite-plus";
import vue from "@vitejs/plugin-vue";
import UnoCSS from "unocss/vite";
import { extensionImports } from "../../packages/remote-package-web/src/vite.ts";

export default defineConfig({
  cacheDir: process.env.HARNESS_VITE_CACHE_DIR,
  // The workspace uses legacy TypeScript decorators; Vite's oxc transform does not read
  // experimentalDecorators from tsconfig, so it has to be enabled for the dev transform too.
  oxc: { decorator: { legacy: true } },
  plugins: [
    vue(),
    extensionImports({ appDir: fileURLToPath(new URL("./", import.meta.url)) }),
    {
      name: "harness:external-module-resolve",
      resolveId(source, importer, options) {
        if (!importer || !source.startsWith("@harness/")) return;
        const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
        if (importer.startsWith(repoRoot)) return;
        return this.resolve(
          source,
          fileURLToPath(new URL("./src/server/scope.ts", import.meta.url)),
          { ...options, skipSelf: true },
        );
      },
    },
    UnoCSS({
      configFile: fileURLToPath(new URL("./uno.config.ts", import.meta.url)),
      inspector: false,
    }),
    DiHmrPlugin({
      // Registries that importers rely on stay uninstrumented, so their updates re-run the importers.
      include: (id, consumer) =>
        /\.m?ts$/.test(id) &&
        !id.endsWith(".d.ts") &&
        !id.includes("/node_modules/") &&
        !id.includes("/packages/variants/") &&
        (consumer === "server" || id.includes("/packages/")),
    }),
    {
      name: "harness:require-web-server",
      apply: "serve",
      configResolved(config) {
        if (!config.server.middlewareMode) {
          throw new Error("Start the authenticated Web server with pnpm --filter web start");
        }
      },
    },
    {
      // Vite's oxc_resolver caches node_modules lookups and ignores **/node_modules/** in chokidar,
      // so pnpm install linking a new workspace package won't invalidate stale negative lookups.
      name: "harness:restart-on-pnpm-install",
      apply: "serve",
      ...(() => {
        const modulesManifest = fileURLToPath(
          new URL("../../node_modules/.modules.yaml", import.meta.url),
        );
        let stopWatching: (() => void) | undefined;
        return {
          configureServer(server) {
            if (server.config.server.watch === null) return;
            const onChange = (curr: Stats, prev: Stats) => {
              if (curr.mtimeMs === 0 || curr.mtimeMs === prev.mtimeMs) return;
              stopWatching?.();
              server.config.logger.info(
                "node_modules/.modules.yaml changed, restarting server...",
                {
                  clear: true,
                  timestamp: true,
                },
              );
              void server.restart();
            };
            watchFile(modulesManifest, { interval: 500 }, onChange);
            stopWatching = () => {
              unwatchFile(modulesManifest, onChange);
              stopWatching = undefined;
            };
          },
          closeServer() {
            stopWatching?.();
          },
        };
      })(),
    },
  ],
  resolve: {
    alias: {
      reactivity: fileURLToPath(new URL("./src/reactivity.ts", import.meta.url)),
    },
  },
  server: {
    allowedHosts: process.env.HARNESS_ORIGIN ? [new URL(process.env.HARNESS_ORIGIN).hostname] : [],
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key}",
        "**/.git/**",
        "**/.harness/**",
        "*.{db,sqlite,sqlite3,db-wal,db-shm}",
      ],
    },
    watch: { ignored: ["**/.harness/**", "**/harness-module-loader-cache/**"] },
    warmup: {
      clientFiles: ["./src/main.ts", "./src/App.vue"],
    },
  },
  optimizeDeps: {
    entries: ["index.html"],
    include: [
      "@harness/ui-markdown > mermaid",
      "monaco-editor",
      "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js",
      "monaco-editor/esm/vs/platform/commands/common/commands.js",
      "monaco-editor/esm/vs/platform/contextkey/common/contextkey.js",
      "monaco-editor/esm/vs/editor/common/languageSelector.js",
      "monaco-editor/esm/vs/editor/contrib/codelens/browser/codelens.js",
      "monaco-editor/esm/vs/editor/contrib/inlayHints/browser/inlayHints.js",
      "monaco-editor/esm/vs/editor/contrib/rename/browser/rename.js",
      "monaco-editor/esm/vs/editor/common/services/languageFeatures.js",
      "monaco-editor/esm/vs/base/common/hierarchicalKind.js",
      "monaco-editor/esm/vs/editor/contrib/codeAction/browser/codeAction.js",
      "monaco-editor/esm/vs/editor/contrib/codeAction/common/types.js",
      "monaco-editor/esm/vs/editor/contrib/links/browser/getLinks.js",
      "monaco-editor/esm/vs/editor/contrib/suggest/browser/suggest.js",
      "monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2.js",
    ],
    exclude: ["reactivity", "vue", "@vue/runtime-dom", "@vue/runtime-core", "@vue/reactivity"],
  },
  build: {
    target: "es2024",
  },
});
