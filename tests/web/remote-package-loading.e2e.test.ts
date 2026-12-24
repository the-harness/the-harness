import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { brand } from "../../packages/brand/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import { OsFsPath } from "../../packages/fs/src/index.ts";
import { HarnessIdentityRpcContract } from "../../packages/harness-identity/src/contract.ts";
import type { HarnessId } from "../../packages/harness-identity/src/types.ts";
import { StdioHarnessService } from "../../packages/harness-stdio/src/index.ts";
import { FolderExtensionSource, ExtensionsRpc, extensionsScope } from "../../packages/extensions/src/types.ts";
import { RemotePackageRpc, RemotePackageService } from "../../packages/remote-package/src/index.ts";
import { useRemotePackageHandlers } from "../../packages/remote-package/src/setups.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { dispatchServerCall, RootServerTransport, ServerTransport, TransportClient } from "../../packages/transport/src/index.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(resolve(repoRoot, "package.json"));
const { chromium } = require("@playwright/test") as typeof import("@playwright/test");

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

async function createPluginFixtures(baseDir: string) {
  const prebuiltDir = join(baseDir, "prebuilt");
  await mkdir(prebuiltDir, { recursive: true });
  await writeFile(join(prebuiltDir, "package.json"), JSON.stringify({
    name: "e2e-prebuilt",
    version: "1.0.0",
    type: "module",
    main: "./index.js",
    exports: { ".": "./index.js", "./web": "./web.js" },
    dependencies: { vue: "^3.5.0", "@harness/chat-transcript": "^0.1.0" },
  }));
  await writeFile(join(prebuiltDir, "index.js"), "export function setup() {}\n");
  await writeFile(join(prebuiltDir, "web.js"), `
    import { version } from "vue";
    import { ChatToolCallSlot } from "@harness/chat-transcript/ui";
    export function setup() {
      globalThis.__e2ePrebuilt = { vueVersion: version, hasSlot: Boolean(ChatToolCallSlot) };
    }
  `);

  const vueDir = join(baseDir, "vue-sfc");
  await mkdir(join(vueDir, "src"), { recursive: true });
  await mkdir(join(vueDir, "node_modules/e2e-helper"), { recursive: true });
  await writeFile(join(vueDir, "package.json"), JSON.stringify({
    name: "e2e-vue-sfc",
    version: "1.0.0",
    type: "module",
    main: "./index.js",
    exports: { ".": "./index.js", "./web": "./src/web.ts" },
    dependencies: { vue: "^3.5.0" },
  }));
  await writeFile(join(vueDir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      baseUrl: ".",
      paths: { "@/*": ["./src/*"] },
    },
  }));
  await writeFile(join(vueDir, "index.js"), "export function setup() {}\n");
  await writeFile(join(vueDir, "node_modules/e2e-helper/package.json"), JSON.stringify({
    name: "e2e-helper",
    version: "1.0.0",
    type: "module",
    main: "./index.js",
  }));
  await writeFile(join(vueDir, "node_modules/e2e-helper/index.js"), 'export function greet(name) { return "hello " + name; }\n');
  await writeFile(join(vueDir, "src/badge.png"), PNG_1X1);
  await writeFile(join(vueDir, "src/lazy.ts"), 'export const lazyValue = "from-lazy-chunk";\n');
  await writeFile(join(vueDir, "src/style.css"), ":root { --e2e-css-ok: 1; }\n");
  await writeFile(join(vueDir, "src/Widget.vue"), `
    <script setup lang="ts">
    import { ref } from "vue";
    import badgeUrl from "@/badge.png";
    const count = ref(42);
    </script>
    <template>
      <div class="e2e-vue-widget" :data-count="count">
        <img :src="badgeUrl" alt="badge" />
      </div>
    </template>
    <style scoped>
    .e2e-vue-widget { --e2e-vue-scoped: 1; }
    </style>
  `);
  await writeFile(join(vueDir, "src/web.ts"), `
    import "@/style.css";
    import { createApp } from "vue";
    import { ref } from "reactivity";
    import { greet } from "e2e-helper";
    import Widget from "@/Widget.vue";
    export function setup() {
      const host = document.createElement("div");
      document.body.appendChild(host);
      createApp(Widget).mount(host);
      const r = ref(7);
      const el = host.querySelector(".e2e-vue-widget");
      const img = host.querySelector("img");
      void import("@/lazy.ts").then(({ lazyValue }) => {
        globalThis.__e2eVue = {
          count: el?.getAttribute("data-count"),
          imgSrc: img?.getAttribute("src"),
          reactivityVal: r.value,
          greeting: greet("e2e"),
          lazyValue,
          scopedVar: el ? getComputedStyle(el).getPropertyValue("--e2e-vue-scoped").trim() : "",
        };
      });
    }
  `);

  const incompatDir = join(baseDir, "incompat");
  await mkdir(incompatDir, { recursive: true });
  await writeFile(join(incompatDir, "package.json"), JSON.stringify({
    name: "e2e-incompat",
    version: "1.0.0",
    type: "module",
    main: "./index.js",
    exports: { ".": "./index.js", "./web": "./web.js" },
    dependencies: { vue: "^2.7.0" },
  }));
  await writeFile(join(incompatDir, "index.js"), "export function setup() {}\n");
  await writeFile(join(incompatDir, "web.js"), "export function setup() {}\n");

  return { prebuiltDir, vueDir, incompatDir };
}

describe("remote package negotiation, 5B stdio bundling, and Service Worker loading", () => {
  it("bundles uncompiled remote Vue SFC, tsconfig paths, binary PNG, and private node_modules over stdio", async () => {
    const artifacts = join(repoRoot, "temp", "artifacts");
    await mkdir(artifacts, { recursive: true });
    const dir = await mkdtemp(join(artifacts, "remote-pkg-stdio-"));
    const stdioDir = join(dir, "stdio-dist");
    const dbPath = join(dir, "remote.db");
    const { vueDir } = await createPluginFixtures(dir);

    const stdioBundlePath = join(stdioDir, "stdio.mjs");
    const { buildStdioBundle } = await import("../../apps/web/scripts/build.mjs");
    await buildStdioBundle(stdioDir);
    await access(stdioBundlePath);

    const stdioHarness = new StdioHarnessService({
      meta: { harnessId: "stdio-remote", name: "stdio-remote", kind: "stdio" },
      command: process.execPath,
      args: [stdioBundlePath],
      env: { ...process.env, HARNESS_DATA_DIR: dir },
      cwd: dir,
    });

    const hostScope = Scope.createRoot({ id: "e2e-host" });
    hostScope.provideAll([
      RootServerTransport,
      [ServerTransport, RootServerTransport],
      RpcServerService,
      RemotePackageService,
    ]);
    hostScope.setup(() => {
      useRemotePackageHandlers();
    });

    try {
      const remoteTransport = await stdioHarness.resolveRuntime();
      await hostScope.ready();

      const remoteRootScope = hostScope.createChild({ id: "e2e-remote-root-client" });
      remoteRootScope.provideAll([[TransportClient, remoteTransport], RpcClientService]);
      await remoteRootScope.ready();
      const { harnessId: remoteHarnessId } = await remoteRootScope.run(() =>
        remoteRootScope.get(RpcClientService).use(HarnessIdentityRpcContract).get(),
      );

      const remoteScope = hostScope.createChild({ id: "e2e-remote-client" });
      remoteScope.provideAll([[TransportClient, remoteTransport.childScope(extensionsScope)], RpcClientService]);
      await remoteScope.ready();
      const remoteRpc = remoteScope.run(() => remoteScope.get(RpcClientService).use(ExtensionsRpc));
      const info = await remoteRpc.install(
        FolderExtensionSource.create({
          path: OsFsPath.create({ harnessId: brand<HarnessId>(remoteHarnessId), path: vueDir }),
        }),
      );
      expect(info.state).toBe("enabled");
      expect(info.dependencies).toEqual({ vue: "^3.5.0" });

      const hostRemote = hostScope.get(RemotePackageService);
      hostRemote.useHarnessResolver(async () => remoteTransport);

      const rawBundle = await dispatchServerCall(
        hostScope.get(ServerTransport),
        `rpc:${RemotePackageRpc.namespace}.bundleRemote`,
        {
          scope: [],
          body: JSON.stringify({
            harnessId: "stdio-remote",
            id: "e2e-vue-sfc",
            externals: ["vue", "reactivity"],
          }),
        },
      );
      const bundle = RemotePackageRpc.endpoints.bundleRemote.output.parse(
        typeof rawBundle === "string" ? JSON.parse(rawBundle) : rawBundle,
      );
      expect(bundle.entry).toMatch(/\.m?js$/);
      expect(bundle.assets[bundle.entry]).toBeDefined();
      expect(bundle.imports).toEqual(expect.arrayContaining(["vue", "reactivity"]));
      expect(bundle.css).toContain("--e2e-css-ok");
      expect(bundle.css).toContain("--e2e-vue-scoped");

      const pngEntry = Object.entries(bundle.assets).find(([name]) => name.endsWith(".png"));
      expect(pngEntry).toBeDefined();
      expect(Buffer.from(pngEntry![1].code, "base64")).toEqual(PNG_1X1);

      const entryJs = Buffer.from(bundle.assets[bundle.entry]!.code, "base64").toString("utf8");
      expect(entryJs).toContain("hello ");
      expect(Object.keys(bundle.assets).some((name) => name.startsWith("lazy-") && /\.m?js$/.test(name))).toBe(true);
    } finally {
      hostScope.dispose();
      stdioHarness.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("loads remote plugins in Chromium via importmap & Service Worker, rejects incompatible deps, and evicts stale cache", async () => {
    const artifacts = join(repoRoot, "temp", "artifacts");
    await mkdir(artifacts, { recursive: true });
    const dir = await mkdtemp(join(artifacts, "remote-pkg-web-"));
    const dbPath = join(dir, "web.db");
    const { prebuiltDir, vueDir, incompatDir } = await createPluginFixtures(dir);

    const serverProc = spawn(process.execPath, ["scripts/dev.ts", "--port", "0"], {
      cwd: resolve(repoRoot, "apps/web"),
      env: {
        ...process.env,
        HARNESS_DATA_DIR: dir,
        HARNESS_TOKEN: "test-token-remote-pkg-e2e",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let loginUrl: string | undefined;
    const logs: string[] = [];
    serverProc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      logs.push(text);
      const match = /Harness listening on (http:\/\/\S+)/.exec(text);
      if (match) loginUrl = match[1];
    });
    serverProc.stderr.on("data", (chunk: Buffer) => {
      logs.push(chunk.toString());
    });

    const browser = await chromium.launch({ headless: true });
    const browserErrors: string[] = [];
    try {
      const deadline = Date.now() + 30_000;
      while (!loginUrl) {
        if (Date.now() > deadline) {
          throw new Error(`apps/web dev server failed to start:\n${logs.join("")}`);
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      const page = await browser.newPage();
      page.on("pageerror", (err) => browserErrors.push(`pageerror: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error") browserErrors.push(`console.error: ${msg.text()}`);
      });
      await page.goto(loginUrl, { waitUntil: "networkidle" });

      const phase1 = await page.evaluate(async ({ prebuiltDir, vueDir, incompatDir }) => {
        const dynImport = new Function("id", "return import(id)") as (id: string) => Promise<any>;
        const { UiExtensionClient, FolderExtensionSource } = await dynImport("@harness/extensions/ui");
        const { OsFsPath } = await dynImport("@harness/fs");
        const { HarnessIdentityRpcContract } = await dynImport("@harness/harness-identity/contract");
        const { RpcClientService } = await dynImport("@harness/rpc");
        const { UiNotificationService } = await dynImport("@harness/ui-notifications");

        const findScope = (vnode: any): any => {
          if (!vnode) return undefined;
          const inst = vnode.component;
          if (inst) {
            for (const sym of Object.getOwnPropertySymbols(inst.provides || {})) {
              const val = inst.provides[sym];
              if (val?.get && val?.createChild) return val;
            }
            const found = findScope(inst.subTree);
            if (found) return found;
          }
          if (Array.isArray(vnode.children)) {
            for (const child of vnode.children) {
              if (child && typeof child === "object") {
                const found = findScope(child);
                if (found) return found;
              }
            }
          }
          return undefined;
        };
        const rootScope = findScope((document.querySelector("#app") as any)._vnode);
        const extensionClient = rootScope.get(UiExtensionClient);
        const notifications = rootScope.get(UiNotificationService);
        const { harnessId } = await rootScope.get(RpcClientService).use(HarnessIdentityRpcContract).get();
        const folderSource = (path: string) =>
          FolderExtensionSource.create({ path: OsFsPath.create({ harnessId, path }) });

        await extensionClient.install(folderSource(prebuiltDir));
        for (let t = Date.now() + 8_000; !(globalThis as any).__e2ePrebuilt;) {
          if (Date.now() > t) {
            throw new Error(
              "Timeout __e2ePrebuilt: prompts=" +
                JSON.stringify(notifications.prompts.value) +
                " extensions=" +
                JSON.stringify(extensionClient.extensions.value),
            );
          }
          await new Promise((r) => setTimeout(r, 100));
        }

        await extensionClient.install(folderSource(vueDir));
        for (let t = Date.now() + 30_000; !(globalThis as any).__e2eVue;) {
          if (Date.now() > t) throw new Error("Timeout __e2eVue");
          await new Promise((r) => setTimeout(r, 100));
        }

        const vueState = (globalThis as any).__e2eVue;
        const imgResp = await fetch(vueState.imgSrc);
        const imgBytes = new Uint8Array(await imgResp.arrayBuffer());
        const linkEl = document.querySelector('link[data-remote-package="e2e-vue-sfc"]');
        const cssVar = getComputedStyle(document.body).getPropertyValue("--e2e-css-ok").trim();

        await extensionClient.install(folderSource(incompatDir));
        let incompatError: string | undefined;
        for (let t = Date.now() + 10_000; !incompatError && Date.now() < t;) {
          const item = notifications.prompts.value.find((n: any) =>
            n.message.includes("Incompatible host dependency vue"),
          );
          if (item) incompatError = item.message;
          else await new Promise((r) => setTimeout(r, 100));
        }

        await extensionClient.refresh("e2e-vue-sfc");
        await new Promise((r) => setTimeout(r, 800));
        const cache = await caches.open("harness:remote-package:v1");
        const vueCachePaths = (await cache.keys())
          .map((r) => new URL(r.url).pathname)
          .filter((p) => p.includes("/e2e-vue-sfc/"));
        const uniqueRevisions = new Set(vueCachePaths.map((p) => p.split("/")[4]));

        return {
          prebuilt: (globalThis as any).__e2ePrebuilt,
          vueState,
          imgStatus: imgResp.status,
          imgContentType: imgResp.headers.get("content-type"),
          imgByteLength: imgBytes.length,
          hasLinkEl: Boolean(linkEl),
          cssVar,
          incompatError,
          uniqueRevisionCount: uniqueRevisions.size,
        };
      }, { prebuiltDir, vueDir, incompatDir });

      expect(phase1.prebuilt.hasSlot).toBe(true);
      expect(phase1.vueState).toMatchObject({
        count: "42",
        reactivityVal: 7,
        greeting: "hello e2e",
        lazyValue: "from-lazy-chunk",
        scopedVar: "1",
      });
      expect(phase1.imgStatus).toBe(200);
      expect(phase1.imgContentType).toBe("image/png");
      expect(phase1.imgByteLength).toBe(PNG_1X1.length);
      expect(phase1.hasLinkEl).toBe(true);
      expect(phase1.cssVar).toBe("1");
      expect(phase1.incompatError).toContain("Incompatible host dependency vue");
      expect(phase1.uniqueRevisionCount).toBe(1);

      await page.reload({ waitUntil: "networkidle" });
      const phase2 = await page.evaluate(async () => {
        const dynImport = new Function("id", "return import(id)") as (id: string) => Promise<any>;
        const { UiExtensionClient } = await dynImport("@harness/extensions/ui");
        const findScope = (vnode: any): any => {
          if (!vnode) return undefined;
          const inst = vnode.component;
          if (inst) {
            for (const sym of Object.getOwnPropertySymbols(inst.provides || {})) {
              const val = inst.provides[sym];
              if (val?.get && val?.createChild) return val;
            }
            const found = findScope(inst.subTree);
            if (found) return found;
          }
          if (Array.isArray(vnode.children)) {
            for (const child of vnode.children) {
              if (child && typeof child === "object") {
                const found = findScope(child);
                if (found) return found;
              }
            }
          }
          return undefined;
        };
        const rootScope = findScope((document.querySelector("#app") as any)._vnode);
        for (let t = Date.now() + 20_000; !(globalThis as any).__e2ePrebuilt || !(globalThis as any).__e2eVue;) {
          if (Date.now() > t) throw new Error("Timeout waiting for cached plugins after reload");
          await new Promise((r) => setTimeout(r, 100));
        }
        const extensionClient = rootScope.get(UiExtensionClient);
        await extensionClient.uninstall("e2e-vue-sfc");
        await new Promise((r) => setTimeout(r, 300));
        const linkRemoved = !document.querySelector('link[data-remote-package="e2e-vue-sfc"]');
        await extensionClient.uninstall("e2e-prebuilt");
        await extensionClient.uninstall("e2e-incompat");
        return { linkRemoved };
      });
      expect(phase2.linkRemoved).toBe(true);
    } finally {
      await browser.close();
      serverProc.kill("SIGTERM");
      await rm(dir, { recursive: true, force: true });
      if (browserErrors.length) console.error("browserErrors:", browserErrors);
    }
  }, 120_000);
});
