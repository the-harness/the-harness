import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.HARNESS_TEST_PORT ?? 5173);
const baseURL = `http://127.0.0.1:${port}`;
const storageState = fileURLToPath(
  new URL(`../../node_modules/.cache/web-auth-${port}.json`, import.meta.url),
);
const dataDir = join(import.meta.dirname, "../../node_modules/.cache/web-test-data");

export default defineConfig({
  testDir: "../..",
  testMatch: ["**/tests/workbench/*.e2e.ts", "**/apps/web/tests/*.e2e.ts"],
  workers: process.env.CI ? Math.min(availableParallelism(), 4) : undefined,
  outputDir: "../../node_modules/.cache/web-test-results",
  globalSetup: "./auth.setup.ts",
  use: { baseURL, storageState, viewport: { width: 1440, height: 900 } },
  webServer: {
    command: `node -e "fs.rmSync(process.argv[1], { recursive: true, force: true })" ${JSON.stringify(dataDir)} && pnpm --filter web exec vp dev --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    cwd: "../..",
    env: {
      HARNESS_MOCK_LLM: "1",
      HARNESS_PASSWORD: process.env.HARNESS_PASSWORD || "workbench-test-password",
      HARNESS_CHAT_DB: join(dataDir, "chat.db"),
    },
  },
});
