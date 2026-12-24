import { build } from "electron-builder";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const appDir = fileURLToPath(new URL("../", import.meta.url));
const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const vitePlusPackage = JSON.parse(
  await readFile(`${repoDir}/apps/web/node_modules/vite-plus/package.json`, "utf8"),
);
const vitePlusBindingVersion = vitePlusPackage.optionalDependencies["@voidzero-dev/vite-plus-win32-x64-msvc"];
const vitePlusBinding = `${repoDir}/node_modules/.pnpm/@voidzero-dev+vite-plus-win32-x64-msvc@${vitePlusBindingVersion}/node_modules/@voidzero-dev/vite-plus-win32-x64-msvc`;
const impitPackage = JSON.parse(
  await readFile(`${repoDir}/packages/browser-proxy/node_modules/impit/package.json`, "utf8"),
);
const impitBindingVersion = impitPackage.optionalDependencies["impit-win32-x64-msvc"];
const impitPackageDir = `${repoDir}/node_modules/.pnpm/impit@${impitPackage.version}/node_modules/impit`;
const impitBinding = `${repoDir}/node_modules/.pnpm/impit-win32-x64-msvc@${impitBindingVersion}/node_modules/impit-win32-x64-msvc`;
const lightningcssPackage = JSON.parse(
  await readFile(`${repoDir}/packages/browser-proxy/node_modules/lightningcss/package.json`, "utf8"),
);
const lightningcssBindingVersion = lightningcssPackage.optionalDependencies["lightningcss-win32-x64-msvc"];
const lightningcssPackageDir = `${repoDir}/node_modules/.pnpm/lightningcss@${lightningcssPackage.version}/node_modules/lightningcss`;
const lightningcssBinding = `${repoDir}/node_modules/.pnpm/lightningcss-win32-x64-msvc@${lightningcssBindingVersion}/node_modules/lightningcss-win32-x64-msvc`;
await build({
  projectDir: appDir,
  config: {
    appId: "dev.the-harness.desktop",
    productName: "Harness",
    directories: {
      output: fileURLToPath(new URL("../../../dist/desktop/", import.meta.url)),
      app: appDir,
    },
    files: ["main.mjs", "server-port.mjs", "package.json"],
    extraFiles: [
      { from: `${repoDir}/apps/web/node_modules/vite/dist/vite`, to: "dist/vite" },
    ],
    extraResources: [
      { from: `${repoDir}/LICENSE`, to: "LICENSE" },
      { from: `${repoDir}/NOTICE`, to: "NOTICE" },
      { from: fileURLToPath(new URL("../../web/dist/", import.meta.url)), to: "web" },
      { from: `${repoDir}/apps/web/node_modules/node-pty`, to: "web/node_modules/node-pty" },
      { from: `${repoDir}/apps/web/node_modules/sharp`, to: "web/node_modules/sharp" },
      {
        from: `${repoDir}/packages/vscode-ext-host/node_modules/@vscode/ripgrep`,
        to: "web/node_modules/@vscode/ripgrep",
      },
      {
        from: vitePlusBinding,
        to: "web/node_modules/@voidzero-dev/vite-plus-win32-x64-msvc",
      },
      { from: impitPackageDir, to: "web/node_modules/impit" },
      { from: impitBinding, to: "web/node_modules/impit-win32-x64-msvc" },
      { from: lightningcssPackageDir, to: "web/node_modules/lightningcss" },
      { from: lightningcssBinding, to: "web/node_modules/lightningcss-win32-x64-msvc" },
      { from: `${repoDir}/apps/web/dist/node_modules/vue`, to: "web/node_modules/vue" },
      { from: `${repoDir}/apps/web/dist/node_modules/@vue`, to: "web/node_modules/@vue" },
    ],
    asarUnpack: ["node_modules/**/*.node", "node_modules/**/vendor/**"],
    win: {
      icon: fileURLToPath(new URL("../brand-mark.ico", import.meta.url)),
      target: [{ target: "nsis", arch: ["x64"] }],
    },
    nsis: { oneClick: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: true },
    npmRebuild: false,
  },
});
