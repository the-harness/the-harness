import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite-plus";
import vue from "@vitejs/plugin-vue";

const webRequire = createRequire(new URL("../../apps/web/package.json", import.meta.url));
const { default: UnoCSS } = (await import(
  pathToFileURL(webRequire.resolve("unocss/vite")).href
)) as { default: typeof import("unocss/vite").default };

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const webRoot = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const port = Number(
  process.env.HARNESS_COMPONENT_TEST_PORT ?? Number(process.env.HARNESS_TEST_PORT ?? 5173) + 100,
);

const server = await createServer({
  configFile: false,
  root: webRoot,
  cacheDir: fileURLToPath(new URL("../../node_modules/.cache/web-component-vite", import.meta.url)),
  oxc: { decorator: { legacy: true } },
  plugins: [
    vue(),
    UnoCSS({
      configFile: fileURLToPath(new URL("../../apps/web/uno.config.ts", import.meta.url)),
      inspector: false,
    }),
    {
      name: "harness:external-module-resolve",
      resolveId(source, importer, options) {
        if (!importer || !source.startsWith("@harness/")) return;
        if (importer.startsWith(repoRoot)) return;
        return this.resolve(
          source,
          fileURLToPath(new URL("../../apps/web/src/server/scope.ts", import.meta.url)),
          { ...options, skipSelf: true },
        );
      },
    },
  ],
  resolve: {
    alias: {
      reactivity: fileURLToPath(new URL("../../apps/web/src/reactivity.ts", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    hmr: false,
    watch: null,
  },
  optimizeDeps: {
    entries: [],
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
});

await server.listen();
console.log(`Component Vite server ready at http://127.0.0.1:${port}`);

const shutdown = () => {
  void server.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
