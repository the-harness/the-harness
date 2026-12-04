import { copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSearchExecutable } from "@harness/vscode-ext-host/ripgrep";
import { build } from "vite-plus";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

export async function buildStdioBundle(outDir = fileURLToPath(new URL("../dist/stdio/", import.meta.url))) {
  await rm(outDir, { recursive: true, force: true });
  await build({
    root: appRoot,
    plugins: [
      {
        name: "stub-vite-plus",
        enforce: "pre",
        resolveId(id) {
          if (id === "vite-plus" || id === "vite-plus/module-runner") return `\0${id}`;
        },
        load(id) {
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
    ssr: { noExternal: true, external: ["node-pty", "@vscode/ripgrep"] },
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
  await rm(distDir, { recursive: true, force: true });
  await build({ root: appRoot, build: { outDir: fileURLToPath(new URL("client/", distDir)) } });
  await copyFileSearchExecutable(distDir);
  await build({
    root: appRoot,
    ssr: { noExternal: true, external: ["node-pty", "@vscode/ripgrep", "vite-plus"] },
    build: {
      ssr: true,
      target: "node26",
      outDir: fileURLToPath(new URL("server/", distDir)),
      rolldownOptions: {
        input: {
          main: fileURLToPath(new URL("../src/server/prod.ts", import.meta.url)),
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
  await copyFile(join(repoRoot, "LICENSE"), fileURLToPath(new URL("LICENSE", distDir)));
  await copyFile(join(repoRoot, "NOTICE"), fileURLToPath(new URL("NOTICE", distDir)));
}

if (import.meta.main) await buildWeb();
