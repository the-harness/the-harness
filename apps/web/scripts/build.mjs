import { execSync } from "node:child_process";
import { cp, copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleEsm } from "@harness/bundler";
import { copyFileSearchExecutable } from "@harness/vscode-ext-host/ripgrep";
import { build } from "vite-plus";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

async function readAppVersion() {
  if (process.env.HARNESS_VERSION) return process.env.HARNESS_VERSION;
  const pkg = JSON.parse(await readFile(join(appRoot, "package.json"), "utf8"));
  return pkg.version ?? "0.1.0";
}

function readAppCommit() {
  if (process.env.HARNESS_COMMIT) return process.env.HARNESS_COMMIT;
  try {
    return execSync("git rev-parse --short HEAD", { cwd: repoRoot, encoding: "utf8" }).trim() || "dev";
  } catch {
    return "dev";
  }
}

export async function buildStdioBundle(outDir = fileURLToPath(new URL("../dist/stdio/", import.meta.url))) {
  await rm(outDir, { recursive: true, force: true });
  await build({
    root: appRoot,
    plugins: [
      {
        name: "stub-vite-plus",
        enforce: "pre",
        resolveId(id) {
          if (id === "vite-plus" || id === "vite-plus/module-runner" || id === "@vitejs/plugin-vue" || id === "sharp") {
            return `\0${id}`;
          }
        },
        load(id) {
          if (id === "\0sharp") {
            return "export default function sharp() { throw new Error('sharp is unavailable in stdio mode'); }";
          }
          if (id === "\0@vitejs/plugin-vue") {
            return "export default function vue() { return {}; }";
          }
          if (id === "\0vite-plus") {
            return [
              "export function build() { throw new Error('vite-plus is unavailable in stdio mode'); }",
              "export function createServer() { throw new Error('vite-plus is unavailable in stdio mode'); }",
              "export function createRunnableDevEnvironment() { throw new Error('vite-plus is unavailable in stdio mode'); }",
              "export function isRunnableDevEnvironment() { return false; }",
              "export function normalizePath(p) { return p; }",
            ].join("\n");
          }
          if (id === "\0vite-plus/module-runner") {
            return "export class ESModulesEvaluator {}";
          }
        },
      },
    ],
    ssr: {
      noExternal: true,
      external: [
        "node-pty",
        "sharp",
        "@vscode/ripgrep",
        "impit",
        "impit-win32-x64-msvc",
        "lightningcss",
        "lightningcss-win32-x64-msvc",
      ],
    },
    build: {
      ssr: true,
      target: "node26",
      outDir,
      rolldownOptions: {
        input: {
          stdio: fileURLToPath(new URL("../src/server/stdio.ts", import.meta.url)),
          "extension-host": fileURLToPath(
            new URL("../../../packages/vscode-ext-host/src/worker.ts", import.meta.url),
          ),
        },
        output: {
          entryFileNames: "[name].mjs",
          chunkFileNames: "[name]-[hash].mjs",
        },
      },
    },
  });
}

export async function buildWeb(distDir = new URL("../dist/", import.meta.url)) {
  const version = await readAppVersion();
  const commit = readAppCommit();
  await rm(distDir, { recursive: true, force: true });
  await build({ root: appRoot, build: { outDir: fileURLToPath(new URL("client/", distDir)) } });
  await copyFileSearchExecutable(distDir);
  await build({
    root: appRoot,
    define: {
      __HARNESS_VERSION__: JSON.stringify(version),
      __HARNESS_COMMIT__: JSON.stringify(commit),
    },
    ssr: {
      noExternal: true,
      external: [
        "node-pty",
        "sharp",
        "@vscode/ripgrep",
        "@voidzero-dev/vite-plus-win32-x64-msvc",
        "impit",
        "impit-win32-x64-msvc",
        "lightningcss",
        "lightningcss-win32-x64-msvc",
      ],
    },
    build: {
      ssr: true,
      target: "node26",
      outDir: fileURLToPath(new URL("server/", distDir)),
      rolldownOptions: {
        input: {
          cli: fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
          main: fileURLToPath(new URL("../src/server/prod.ts", import.meta.url)),
          "extension-host": fileURLToPath(
            new URL("../../../packages/vscode-ext-host/src/worker.ts", import.meta.url),
          ),
        },
        output: {
          entryFileNames: "[name].mjs",
          chunkFileNames: "runtime/[name]-[hash].mjs",
        },
      },
    },
  });
  const runtimeDir = fileURLToPath(new URL("server/runtime/", distDir));
  const preludeDir = join(runtimeDir, "client");
  await mkdir(preludeDir, { recursive: true });
  const preludeBundle = await bundleEsm({
    entry: fileURLToPath(new URL("../../../packages/browser-proxy/src/client/prelude.ts", import.meta.url)),
    platform: "browser",
  });
  const preludeAsset = preludeBundle.assets[preludeBundle.entry];
  if (!preludeAsset) {
    throw new Error("Failed to prebuild browser-proxy prelude.");
  }
  await writeFile(join(preludeDir, "prelude.js"), preludeAsset.code);
  const outputModulesDir = join(fileURLToPath(distDir), "node_modules");
  const vueDir = await realpath(join(appRoot, "node_modules/vue"));
  await cp(vueDir, join(outputModulesDir, "vue"), { recursive: true, dereference: true });
  await cp(join(dirname(vueDir), "@vue"), join(outputModulesDir, "@vue"), {
    recursive: true,
    dereference: true,
  });
  await buildStdioBundle(fileURLToPath(new URL("stdio/", distDir)));
  await writeFile(fileURLToPath(new URL("version.json", distDir)), `${JSON.stringify({ version })}\n`);
  await copyFile(join(repoRoot, "LICENSE"), fileURLToPath(new URL("LICENSE", distDir)));
  await copyFile(join(repoRoot, "NOTICE"), fileURLToPath(new URL("NOTICE", distDir)));
}

if (import.meta.main) await buildWeb();
