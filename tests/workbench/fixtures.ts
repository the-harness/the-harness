import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, request, test as base, type Page } from "@playwright/test";

export * from "@playwright/test";

const root = join(import.meta.dirname, "../..");
const password = (process.env.HARNESS_PASSWORD ||= "workbench-test-password");

export function primaryActivityBar(page: Page) {
  return page.getByRole("navigation", { name: "Workbench views", exact: true }).filter({
    has: page.getByRole("button", { name: /^(Sessions|Manage)$/ }),
  });
}

// Prerendered controls can be visible before Vue finishes mounting the workbench.
export async function waitForWorkbench(page: Page): Promise<void> {
  let onError: ((error: Error) => void) | undefined;
  const pageError = new Promise<never>((_, reject) => {
    onError = (error: Error) => reject(error);
    page.on("pageerror", onError);
  });
  try {
    await Promise.race([
      expect(page.locator("#app[data-v-app] .app-shell")).toBeVisible(),
      pageError,
    ]);
  } finally {
    if (onError) page.off("pageerror", onError);
  }
}

async function login(baseURL: string) {
  const client = await request.newContext({ baseURL });
  try {
    const response = await client.post("/api/auth/login", {
      headers: { Origin: new URL(baseURL).origin },
      data: { password },
    });
    if (!response.ok()) throw new Error(`Workbench login failed: ${response.status()}`);
    return await client.storageState();
  } finally {
    await client.dispose();
  }
}

// Specs add temporary folders to the worker's persisted workspace and delete them afterwards.
async function removeDeletedRoots(page: Page): Promise<void> {
  if (page.isClosed()) return;
  const mounted = await page
    .evaluate(() => Boolean(document.querySelector("#app[data-v-app] .app-shell")))
    .catch(() => false);
  if (!mounted) return;
  const fixture = "/tests/app-workspace.fixture.ts";
  try {
    const roots: string[] = await page.evaluate(
      async (fixture) => (await import(fixture)).activeRoots(),
      fixture,
    );
    const deleted = roots.filter((root) => !existsSync(root));
    if (deleted.length)
      await page.evaluate(
        async ({ fixture, deleted }) => (await import(fixture)).removeRoots(deleted),
        { fixture, deleted },
      );
  } catch {
    // The page is closed or not showing the App.
  }
}

function signal(group: number, name: NodeJS.Signals): void {
  try {
    process.kill(-group, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export const test = base.extend<{}, {
  server: string;
  auth: Awaited<ReturnType<typeof login>>;
  webServerFromWorkspaceRoot: boolean;
}>({
  webServerFromWorkspaceRoot: [false, { scope: "worker", option: true }],
  server: [
    async ({ webServerFromWorkspaceRoot }, use, workerInfo) => {
      if (process.env.HARNESS_TEST_URL) return use(process.env.HARNESS_TEST_URL);

      const port = Number(process.env.HARNESS_TEST_PORT ?? 5173) + workerInfo.parallelIndex;
      const url = `http://127.0.0.1:${port}`;
      const worker = `worker-${port}`;
      const data = join(root, "node_modules/.cache/web-test-data", worker);
      rmSync(data, { recursive: true, force: true });
      mkdirSync(data, { recursive: true });
      const workspace = mkdtempSync(join(tmpdir(), `harness-web-test-${worker}-`));
      const log = join(data, "server.log");
      const output = openSync(log, "w");
      const command = webServerFromWorkspaceRoot ? process.execPath : "pnpm";
      const args = webServerFromWorkspaceRoot ? ["apps/web/scripts/dev.ts"] : ["--filter", "web", "dev"];
      const child = spawn(
        command,
        [...args, "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
        {
          cwd: root,
          detached: true,
          stdio: ["ignore", output, output],
          env: {
            ...process.env,
            HARNESS_MOCK_LLM: "1",
            HARNESS_PASSWORD: password,
            HARNESS_DATA_DIR: data,
            HARNESS_VSCODE_DATA_DIR: join(data, "vscode"),
            HARNESS_WORKSPACE_ROOT: workspace,
            // Concurrent dev servers sharing one dep optimizer cache overwrite each other's bundles.
            HARNESS_VITE_CACHE_DIR: join(root, "node_modules/.cache/web-test-vite", worker),
          },
        },
      );
      closeSync(output);
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      let running = true;
      void exited.then(() => (running = false));

      try {
        const deadline = Date.now() + 120_000;
        for (;;) {
          if (!running) throw new Error(`Dev server for ${worker} exited:\n${readFileSync(log, "utf8")}`);
          if (Date.now() > deadline) throw new Error(`Dev server for ${worker} did not start:\n${readFileSync(log, "utf8")}`);
          if (await fetch(url).then((response) => response.ok, () => false)) break;
          await sleep(200);
        }
        await use(url);
      } finally {
        signal(child.pid!, "SIGTERM");
        await Promise.race([exited, sleep(10_000)]);
        signal(child.pid!, "SIGKILL");
        rmSync(workspace, { recursive: true, force: true });
      }
    },
    { scope: "worker", timeout: 180_000 },
  ],
  auth: [
    async ({ server }, use) => {
      await use(await login(server));
    },
    { scope: "worker" },
  ],
  baseURL: async ({ server }, use) => use(server),
  // The server rejects mutations without a trusted Origin, which browsers always send.
  request: async ({ playwright, server, auth }, use) => {
    const request = await playwright.request.newContext({
      baseURL: server,
      storageState: auth,
      extraHTTPHeaders: { Origin: server },
    });
    await use(request);
    await request.dispose();
  },
  storageState: async ({ auth }, use) => use(auth),
  page: async ({ page }, use) => {
    await use(page);
    await removeDeletedRoots(page);
  },
});
