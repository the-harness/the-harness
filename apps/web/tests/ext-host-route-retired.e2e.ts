import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createWebServer, type WebServer } from "../server.ts";
import { createServerModuleLoader } from "../server-modules.ts";

let web: WebServer;
let dataDir: string;
let workspaceDir: string;

test.beforeAll(async () => {
  const artifacts = resolve("temp/artifacts");
  await mkdir(artifacts, { recursive: true });
  dataDir = await mkdtemp(resolve(artifacts, "ext-host-route-retired-"));
  workspaceDir = await mkdtemp(resolve(artifacts, "ext-host-workspace-"));
  process.env.HARNESS_DATA_DIR = dataDir;
  process.env.HARNESS_MOCK_LLM = "1";
  process.env.HARNESS_TOKEN = "ext-host-route-retired-token";
  web = await createWebServer({ server: { host: "127.0.0.1", port: 0 } });
  await web.listen();
});

test.afterAll(async () => {
  await web?.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  if (workspaceDir) await rm(workspaceDir, { recursive: true, force: true });
});

test("extension host recovers automatically after ServerTransport route retired without page reload", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.goto(web.loginUrl.value!);
  await expect(page.locator("#app[data-v-app]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "New conversation" }).first()).toBeVisible({
    timeout: 30_000,
  });

  await page.evaluate(
    async (root) =>
      (await import("/tests/ext-host-route-retired.fixture.ts")).openWorkspace(root),
    workspaceDir,
  );

  const readState = () =>
    page.evaluate(async () =>
      (await import("/tests/ext-host-route-retired.fixture.ts")).extHostState(),
    );

  await expect.poll(readState, { timeout: 30_000 }).toMatchObject({ ready: true });
  const initial = await readState();
  expect(initial.id).toBeTruthy();

  const load = createServerModuleLoader(web.vite);
  const runtime = await load<typeof import("../src/server/dev.ts")>("/src/server/dev.ts");
  runtime.disposeServerScope();

  await expect
    .poll(
      async () => {
        const next = await readState();
        return next.ready && next.id !== undefined && next.id !== initial.id;
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  await expect(page.getByText("ServerTransport route retired")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
