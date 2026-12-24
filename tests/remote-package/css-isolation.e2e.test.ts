import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { Scope } from "../../packages/di/src/index.ts";
import { RemotePackageService } from "../../packages/remote-package/src/index.ts";
import { REMOTE_PACKAGE_HANDLERS } from "../../packages/remote-package/src/service.ts";
import { RootServerTransport, ServerTransport } from "../../packages/transport/src/index.ts";

describe("@harness/remote-package CSS isolation", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function setupRemotePackageFixture(files: Record<string, string>, id: string) {
    const tempDir = await mkdtemp(join(tmpdir(), "harness-css-isolation-"));
    cleanups.push(() => rm(tempDir, { recursive: true, force: true }));

    const pkgRoot = join(tempDir, "pkg");
    await mkdir(pkgRoot, { recursive: true });
    for (const [relPath, content] of Object.entries(files)) {
      await writeFile(join(pkgRoot, relPath), content, "utf8");
    }

    const scope = Scope.createRoot({ id: `css-isolation-${id}` });
    cleanups.push(() => scope.dispose());
    scope.provideAll([[ServerTransport, RootServerTransport], RemotePackageService]);
    await scope.ready();

    const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
    const service = scope.get(RemotePackageService);
    const unregister = service.register({
      id,
      entry: join(pkgRoot, "index.ts"),
      revision: "r1",
      root: repoRoot,
    });
    cleanups.push(unregister);

    return service;
  }

  it("wraps scoped Vue SFC CSS in @layer plugin for browser bundles", async () => {
    const service = await setupRemotePackageFixture(
      {
        "Panel.vue": [
          `<template><div class="ext-card">ok</div></template>`,
          `<style scoped>`,
          `.ext-card { color: var(--h-fg); background: var(--h-surface); }`,
          `@keyframes ext-pulse { from { opacity: 0.5; } to { opacity: 1; } }`,
          `</style>`,
        ].join("\n"),
        "index.ts": `export { default as Panel } from "./Panel.vue";`,
      },
      "valid-scoped-ext",
    );

    const result = await service[REMOTE_PACKAGE_HANDLERS]().fetchBundle(
      "valid-scoped-ext",
      ["vue"],
      "browser",
    );

    expect(result.kind).toBe("bundle");
    if (result.kind !== "bundle") return;
    expect(result.bundle.css).toBeDefined();
    expect(result.bundle.css).toContain("@layer plugin");
    expect(result.bundle.css).toMatch(/\.ext-card\[data-v-[a-z0-9_-]+\]/i);
  });

  it("rejects unscoped CSS in browser extension bundles", async () => {
    const service = await setupRemotePackageFixture(
      {
        "Panel.vue": [
          `<template><div class="btn">bad</div></template>`,
          `<style>`,
          `.btn { color: red; }`,
          `</style>`,
        ].join("\n"),
        "index.ts": `export { default as Panel } from "./Panel.vue";`,
      },
      "unscoped-ext",
    );

    await expect(
      service[REMOTE_PACKAGE_HANDLERS]().fetchBundle("unscoped-ext", ["vue"], "browser"),
    ).rejects.toThrow("<style scoped>");
  });

  it("rejects forbidden global selectors (:root, body) even inside scoped styles", async () => {
    const service = await setupRemotePackageFixture(
      {
        "Panel.vue": [
          `<template><div>bad</div></template>`,
          `<style scoped>`,
          `:root { --h-bg: red; }`,
          `</style>`,
        ].join("\n"),
        "index.ts": `export { default as Panel } from "./Panel.vue";`,
      },
      "root-tamper-ext",
    );

    await expect(
      service[REMOTE_PACKAGE_HANDLERS]().fetchBundle("root-tamper-ext", ["vue"], "browser"),
    ).rejects.toThrow(":root");
  });
});
