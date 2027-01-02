import { availableParallelism } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const componentPort = Number(
  process.env.HARNESS_COMPONENT_TEST_PORT ?? Number(process.env.HARNESS_TEST_PORT ?? 5173) + 100,
);

export default defineConfig({
  testMatch: "**/*.e2e.ts",
  projects: [
    { testDir: "." },
    { testDir: "../../apps/web/tests" },
  ],
  webServer: process.env.HARNESS_COMPONENT_TEST_URL
    ? undefined
    : {
        command: `${process.execPath} ${join(import.meta.dirname, "component-vite.ts")}`,
        cwd: join(import.meta.dirname, "../.."),
        url: `http://127.0.0.1:${componentPort}/tests/empty.html`,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
  // Full-stack tests run a dev server per worker; component tests share the single pure-Vite webServer above.
  workers: Math.min(availableParallelism(), 4),
  outputDir: "../../node_modules/.cache/web-test-results",
  // The default theme follows the OS scheme, so pin the emulated scheme for palette assertions.
  use: { viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
});
