import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createServer } from "vite-plus";
import vue from "@vitejs/plugin-vue";

const root = process.cwd();
const require = createRequire(resolve(root, "apps/web/package.json"));
const { default: UnoCSS } = await import(require.resolve("unocss/vite"));
const mock = resolve(root, "tests/workbench/fixtures/workspace-forms/mock.ts");
const services = new Set(["@harness/rpc", "@harness/chat-control/contract", "@harness/ui-di", "@harness/ui-file-picker", "@harness/ui-tabs", "@harness/ui-workspace"]);
const server = await createServer({
  root,
  configFile: false,
  oxc: { decorator: { legacy: true } },
  plugins: [
    { name: "workspace-form-fixture", enforce: "pre", resolveId(id, importer) {
      if (importer?.includes("/ui-workspace-settings/src/panels/WorkspacePanel.vue") && services.has(id)) return mock;
      if (!id.startsWith("@harness/")) return;
      const [name, ...subpath] = id.slice("@harness/".length).split("/");
      const packageRoot = resolve(root, "packages", name);
      const manifest = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
      const entry = manifest.exports[subpath.length ? `./${subpath.join("/")}` : "."];
      if (typeof entry === "string") return resolve(packageRoot, entry);
    } },
    vue(), UnoCSS({ configFile: resolve(root, "apps/web/uno.config.ts"), inspector: false }),
  ],
  resolve: { alias: { "reka-ui": require.resolve("reka-ui").replace(/\.cjs$/, ".js") }, dedupe: ["vue", "@vue/reactivity", "@vue/runtime-core", "@vue/runtime-dom"] },
  server: { host: "127.0.0.1", port: 28664, strictPort: true },
  optimizeDeps: { noDiscovery: true },
});
server.middlewares.use((req, res, next) => {
  if (!req.url.includes("token=workspace-forms") && !req.headers.referer?.includes("token=workspace-forms")) {
    res.statusCode = 403; res.end("Token required"); return;
  }
  next();
});
await server.listen();
