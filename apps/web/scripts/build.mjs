import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSearchExecutable } from "@harness/vscode-ext-host/ripgrep";
import { build } from "vite-plus";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

async function readAppVersion() {
  if (process.env.HARNESS_VERSION) return process.env.HARNESS_VERSION;
  const pkg = JSON.parse(await readFile(join(appRoot, "package.json"), "utf8"));
  return pkg.version ?? "0.1.0";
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
    ssr: { noExternal: true, external: ["node-pty", "sharp", "@vscode/ripgrep"] },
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
  await rm(distDir, { recursive: true, force: true });
  await build({ root: appRoot, build: { outDir: fileURLToPath(new URL("client/", distDir)) } });
  await copyFileSearchExecutable(distDir);
  await build({
    root: appRoot,
    define: {
      __HARNESS_VERSION__: JSON.stringify(version),
    },
    ssr: {
      noExternal: true,
      external: [
        "node-pty",
        "sharp",
        "@vscode/ripgrep",
        "vite-plus",
        "vite-plus/module-runner",
        "@vitejs/plugin-vue",
        "vite",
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
          chunkFileNames: "[name]-[hash].mjs",
        },
      },
    },
  });
  await buildStdioBundle(fileURLToPath(new URL("stdio/", distDir)));
  await writeFile(fileURLToPath(new URL("version.json", distDir)), `${JSON.stringify({ version })}\n`);
  await copyFile(join(repoRoot, "LICENSE"), fileURLToPath(new URL("LICENSE", distDir)));
  await copyFile(join(repoRoot, "NOTICE"), fileURLToPath(new URL("NOTICE", distDir)));
}

if (import.meta.main) await buildWeb();
