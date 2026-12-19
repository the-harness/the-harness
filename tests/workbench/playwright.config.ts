import { availableParallelism } from "node:os";
import { defineConfig } from "@playwright/test";


export default defineConfig({
  testMatch: "**/*.e2e.ts",
  projects: [
    { testDir: "." },
    { testDir: "../../apps/web/tests" },
  ],
  // Each worker runs its own dev server and extension hosts.
  workers: Math.min(availableParallelism(), 4),
  outputDir: "../../node_modules/.cache/web-test-results",
  // The default theme follows the OS scheme, so pin the emulated scheme for palette assertions.
  use: { viewport: { width: 1440, height: 900 }, colorScheme: "dark" },
});
