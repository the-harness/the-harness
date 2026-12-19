import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { brand } from "../../packages/brand/src/index.ts";
import type { WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import type { MessageId } from "../../packages/llm/src/index.ts";
import { expect, test, type BrowserContext, type Page } from "./fixtures.ts";

test.setTimeout(90_000);

async function capture(page: Page, name: string): Promise<void> {
  const directory = process.env.WEB_UX_DEC09_SESSION_EVIDENCE;
  if (!directory) return;
  await expect.poll(() => page.evaluate(() => {
    const search = (window as any).sessionSearchAudit.search;
    return search.searching.value || Object.values(search.extraHitsBySession.value).some((state: any) => state.loading);
  })).toBe(false);
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, `${name}.png`), animations: "disabled" });
}

async function backend(page: Page | BrowserContext, path: string, synchronize = false) {
  const modules = await createHarnessModules();
  const [di, sqliteModule, managerModule, digestModule, digestTypes, titleTypes, treeModule, contextModule, llm, searchModule] = await Promise.all([
    modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
    modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
    modules.load<typeof import("../../packages/session-digest/src/types.ts")>("/packages/session-digest/src/types.ts"),
    modules.load<typeof import("../../packages/session-title/src/types.ts")>("/packages/session-title/src/types.ts"),
    modules.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
    modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    modules.load<typeof import("../../packages/session-search/src/index.ts")>("/packages/session-search/src/index.ts"),
  ]);
  const scope = di.Scope.createRoot();
  scope.provideAll([di.createDescriptor(sqliteModule.SqliteService, { path }), treeModule.LinkedTree, digestModule.SessionDigestStore, managerModule.SessionManager, searchModule.SessionSearchService]);
  await scope.ready();
  const manager = scope.get(managerModule.SessionManager);
  const store = scope.get(digestModule.SessionDigestStore);
  const sqlite = scope.get(sqliteModule.SqliteService);
  const search = scope.get(searchModule.SessionSearchService);
  const waiting: Array<() => void> = [];
  await page.route("**/session-search-audit", async (route) => {
    const { method, input } = route.request().postDataJSON();
    try {
      if (synchronize && (method === "stream" || method === "page")) {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
          if (waiting.length === 2) for (const release of waiting.splice(0)) release();
        });
      }
      const result = method === "stream" ? await Array.fromAsync(search.searchSessions(input))
        : method === "page" ? await search.searchSessionsPage(input) : await search.searchSessionHits(input);
      await route.fulfill({ json: result });
    } catch (error) {
      await route.fulfill({ status: 500, body: String(error) });
    }
  });
  return {
    search,
    async session(id: string, title: string, count: number, live = false) {
      const digest = store.get(id);
      digest.set(digestTypes.sessionWorkspaceIdField, brand<WorkspaceId>("project"));
      digest.set(digestTypes.sessionCreatedAtField, 1);
      digest.set(titleTypes.sessionTitleField, title);
      await manager.create({ id });
      const child = manager.sessions.get(id)!.scope;
      child.provide(contextModule.Context);
      const context = child.get(contextModule.Context);
      await scope.ready();
      for (let index = 0; index < count; index++) context.pending.push(new llm.UserMessage({ id: brand<MessageId>(`${id}-${index}`), content: [new llm.TextBlock({ text: `phoenix message ${index + 1}` })] }));
      if (!live) context.commit();
      await sqlite.flush();
      await search.syncSession(id);
      await sqlite.flush();
    },
    async close() { scope.dispose(); await modules.close(); },
    append(id: string) {
      const context = manager.sessions.get(id)!.scope.get(contextModule.Context);
      const index = context.pending.length;
      context.pending.push(new llm.UserMessage({ id: brand<MessageId>(`${id}-${index}`), content: [new llm.TextBlock({ text: `phoenix message ${index + 1}` })] }));
    },
    async commit(id: string) {
      manager.sessions.get(id)!.scope.get(contextModule.Context).commit();
      await sqlite.flush();
    },
  };
}

test("streamed conversation pagination retains earlier-layer exclusions", async ({ page }, info) => {
  const env = await backend(page, info.outputPath("pagination.db"));
  try {
    await env.session("later", "Later matching conversation", 1);
    await env.session("title-1", "Phoenix deployment", 1);
    await env.session("title-2", "Phoenix release", 1);
    await page.goto("/tests/web-ux-dec09-session-search.fixture.html");
    await page.getByRole("searchbox").fill("phoenix");
    const more = page.getByRole("button", { name: "Show more conversations…" });
    await more.click();
    await expect.poll(() => page.evaluate(() => (window as any).sessionSearchAudit.search.searching.value)).toBe(false);
    await capture(page, "stream-pagination");
    await expect(page.getByRole("button", { name: "Later matching conversation", exact: true })).toBeVisible();
  } finally { await env.close(); }
});

test("expanding live matches after another message does not repeat previews", async ({ page }, info) => {
  const env = await backend(page, info.outputPath("live-append.db"));
  try {
    await env.session("live", "Running conversation", 3, true);
    await page.goto("/tests/web-ux-dec09-session-search.fixture.html");
    await page.getByRole("searchbox").fill("phoenix");
    const more = page.getByRole("button", { name: "Show more matches…" });
    await expect(more).toBeVisible();
    env.append("live");
    await more.click();
    await expect(page.locator(".search-hit-row")).toHaveCount(4);
  } finally { await env.close(); }
});

test("expanding matches after live messages commit preserves each match once", async ({ page }, info) => {
  const env = await backend(page, info.outputPath("live-commit.db"));
  try {
    await env.session("live", "Running conversation", 3, true);
    await page.goto("/tests/web-ux-dec09-session-search.fixture.html");
    await page.getByRole("searchbox").fill("phoenix");
    const more = page.getByRole("button", { name: "Show more matches…" });
    await expect(more).toBeVisible();
    await env.commit("live");
    await more.click();
    await expect(page.locator(".search-hit-row")).toHaveCount(3);
  } finally { await env.close(); }
});

test("expanding live matches does not repeat the initial preview", async ({ page }, info) => {
  const env = await backend(page, info.outputPath("live-identity.db"));
  try {
    await env.session("live", "Running conversation", 3, true);
    await page.goto("/tests/web-ux-dec09-session-search.fixture.html");
    await page.getByRole("searchbox").fill("phoenix");
    await page.getByRole("button", { name: "Show more matches…" }).click();
    await expect(page.getByRole("button", { name: "Show more matches…" })).toHaveCount(0);
    await capture(page, "live-identity");
    await expect(page.locator(".search-hit-row")).toHaveCount(3, { timeout: 1000 });
  } finally { await env.close(); }
});

test("live match pages remain available after the first twenty hits", async ({ page }, info) => {
  const env = await backend(page, info.outputPath("live-pagination.db"));
  try {
    await env.session("live", "Long running conversation", 25, true);
    await page.goto("/tests/web-ux-dec09-session-search.fixture.html");
    await page.getByRole("searchbox").fill("phoenix");
    const more = page.getByRole("button", { name: "Show more matches…" });
    await more.click();
    await expect(page.locator(".search-hit-row")).not.toHaveCount(2);
    await capture(page, "live-pagination");
    await expect(more).toBeVisible({ timeout: 1000 });
    await more.click();
    await expect(page.locator(".search-hit-row")).toHaveCount(25);
    await expect(more).toHaveCount(0);
  } finally { await env.close(); }
});

test("identical searches in two Web windows complete and paginate independently", async ({ page, context }, info) => {
  const env = await backend(context, info.outputPath("concurrent-search.db"), true);
  const second = await context.newPage();
  const pages = [page, second];
  const settled = () => Promise.all(pages.map((tab) => expect.poll(() => tab.evaluate(() => (window as any).sessionSearchAudit.search.searching.value)).toBe(false)));
  try {
    await env.session("phoenix-1", "Phoenix deployment 1", 1);
    await Promise.all(pages.map((tab) => tab.goto("/tests/web-ux-dec09-session-search.fixture.html")));
    await Promise.all(pages.map((tab) => tab.getByRole("searchbox").fill("phoenix")));
    await settled();
    const errors = await Promise.all(pages.map((tab) => tab.evaluate(() => (window as any).sessionSearchAudit.search.error.value)));
    await capture(pages[Math.max(0, errors.findIndex(Boolean))]!, "concurrent-query");
    for (const tab of pages) {
      await expect(tab.locator(".search-summary.error")).toHaveCount(0);
      await expect(tab.getByRole("button", { name: "Phoenix deployment 1", exact: true })).toBeVisible();
    }
    for (let index = 2; index <= 5; index++) await env.session(`phoenix-${index}`, `Phoenix deployment ${index}`, 1);
    await Promise.all(pages.map((tab) => tab.getByRole("searchbox").fill("phoenix ")));
    await settled();
    for (const count of [2, 4, 5]) {
      for (const tab of pages) {
        await expect(tab.locator(".search-summary.error")).toHaveCount(0);
        await expect(tab.locator(".search-session-group")).toHaveCount(count);
      }
      if (count < 5) {
        await Promise.all(pages.map((tab) => tab.getByRole("button", { name: "Show more conversations…" }).click()));
        await settled();
      }
    }
    for (const tab of pages) {
      await expect(tab.getByRole("button", { name: "Show more conversations…" })).toHaveCount(0);
      for (let index = 1; index <= 5; index++) await expect(tab.getByRole("button", { name: `Phoenix deployment ${index}`, exact: true })).toBeVisible();
    }
  } finally {
    await second.close();
    await env.close();
  }
});
