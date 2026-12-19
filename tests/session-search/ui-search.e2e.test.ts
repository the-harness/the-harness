import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type SessionManagerModule = typeof import("../../packages/session-manager/src/index.ts");
type WorkspaceCatalogModule = typeof import("../../packages/workspace-catalog/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type TransportModule = typeof import("../../packages/transport/src/index.ts");
type RpcModule = typeof import("../../packages/rpc/src/index.ts");
type StreamModule = typeof import("../../packages/stream/src/index.ts");
type SearchModule = typeof import("../../packages/session-search/src/index.ts");
type SearchSetupsModule = typeof import("../../packages/session-search/src/setups.ts");
type SearchUiModule = typeof import("../../packages/session-search/src/ui/index.ts");
type SearchWorkbenchModule = typeof import("../../packages/session-search/src/workbench.ts");
type TabsModule = typeof import("../../packages/ui-tabs/src/index.ts");
type PrimarySidebarModule = typeof import("../../packages/ui-primary-sidebar/src/index.ts");
type SecondarySidebarModule = typeof import("../../packages/ui-secondary-sidebar/src/index.ts");
type PanelModule = typeof import("../../packages/ui-panel/src/index.ts");
type SettingsModule = typeof import("../../packages/ui-settings/src/index.ts");
type StorageModule = typeof import("../../packages/ui-storage/src/index.ts");

let harness: HarnessModules;
let di: DiModule;
let sqliteMod: SqliteModule;
let treeMod: LinkedTreeModule;
let contextMod: ContextModule;
let managerMod: SessionManagerModule;
let workspaceMod: WorkspaceCatalogModule;
let llmMod: LlmModule;
let transportMod: TransportModule;
let rpcMod: RpcModule;
let streamMod: StreamModule;
let searchMod: SearchModule;
let searchSetupsMod: SearchSetupsModule;
let searchUiMod: SearchUiModule;
let searchWorkbenchMod: SearchWorkbenchModule;
let tabsMod: TabsModule;
let primarySidebarMod: PrimarySidebarModule;
let secondarySidebarMod: SecondarySidebarModule;
let panelMod: PanelModule;
let settingsMod: SettingsModule;
let storageMod: StorageModule;
let tempDir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    di,
    sqliteMod,
    treeMod,
    contextMod,
    managerMod,
    workspaceMod,
    llmMod,
    transportMod,
    rpcMod,
    streamMod,
    searchMod,
    searchSetupsMod,
    searchUiMod,
    searchWorkbenchMod,
    tabsMod,
    primarySidebarMod,
    secondarySidebarMod,
    panelMod,
    settingsMod,
    storageMod,
  ] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<SessionManagerModule>("/packages/session-manager/src/index.ts"),
    harness.load<WorkspaceCatalogModule>("/packages/workspace-catalog/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<TransportModule>("/packages/transport/src/index.ts"),
    harness.load<RpcModule>("/packages/rpc/src/index.ts"),
    harness.load<StreamModule>("/packages/stream/src/index.ts"),
    harness.load<SearchModule>("/packages/session-search/src/index.ts"),
    harness.load<SearchSetupsModule>("/packages/session-search/src/setups.ts"),
    harness.load<SearchUiModule>("/packages/session-search/src/ui/index.ts"),
    harness.load<SearchWorkbenchModule>("/packages/session-search/src/workbench.ts"),
    harness.load<TabsModule>("/packages/ui-tabs/src/index.ts"),
    harness.load<PrimarySidebarModule>("/packages/ui-primary-sidebar/src/index.ts"),
    harness.load<SecondarySidebarModule>("/packages/ui-secondary-sidebar/src/index.ts"),
    harness.load<PanelModule>("/packages/ui-panel/src/index.ts"),
    harness.load<SettingsModule>("/packages/ui-settings/src/index.ts"),
    harness.load<StorageModule>("/packages/ui-storage/src/index.ts"),
  ]);
  tempDir = mkdtempSync(join(tmpdir(), "harness-ui-search-"));
});

afterAll(async () => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  await harness?.close();
});

describe("UiSessionSearchService", () => {
  it("streams backend search results, expands session hits, dismisses, and clears", async () => {
    const serverScope = di.Scope.createRoot();
    serverScope.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: join(tempDir, "ui-search.db") }),
      [transportMod.ServerTransport, transportMod.RootServerTransport],
      rpcMod.RpcServerService,
      streamMod.StreamServerService,
      treeMod.LinkedTree,
      workspaceMod.WorkspaceCatalog,
      managerMod.SessionManager,
      searchMod.SessionSearchService,
    ]);
    serverScope.setup(() => {
      searchSetupsMod.useSessionSearchRemoveHook();
      searchSetupsMod.useSessionSearchIndexHook();
      searchSetupsMod.useSessionSearchSyncOnStart();
      searchSetupsMod.useSessionSearchRpcHandlers();
      searchSetupsMod.useSessionSearchStreamHandlers();
    });
    await serverScope.ready();

    const serverTransport = serverScope.get(
      transportMod.ServerTransport,
    ) as InstanceType<typeof transportMod.RootServerTransport>;

    class MemoryTransport extends transportMod.TransportClient {
      override call(
        rawPath: string,
        body?: import("../../packages/transport/src/index.ts").TransportPayload,
        signal?: AbortSignal,
      ) {
        return serverTransport.handleCall(
          [],
          rawPath.replace(/^\/rpc\//, ""),
          body,
          signal ?? new AbortController().signal,
        );
      }
      override stream(
        rawPath: string,
        body?: import("../../packages/transport/src/index.ts").TransportPayload,
        signal?: AbortSignal,
      ) {
        return serverTransport.handleStream([], rawPath, body, signal);
      }
    }

    const clientScopeReal = di.Scope.createRoot();
    clientScopeReal.provideAll([
      [transportMod.TransportClient, MemoryTransport],
      rpcMod.RpcClientService,
      streamMod.StreamClientService,
      searchUiMod.UiSessionSearchService,
    ]);
    await clientScopeReal.ready();

    const sqlite = serverScope.get(sqliteMod.SqliteService);
    const manager = serverScope.get(managerMod.SessionManager);
    const search = serverScope.get(searchMod.SessionSearchService);
    const uiSearch = clientScopeReal.get(searchUiMod.UiSessionSearchService);

    try {
      const s1 = manager.sessions.get(await manager.create())!;
      const s1Scope = s1.scope;
      s1Scope.provide(contextMod.Context);
      const c1 = s1Scope.get(contextMod.Context);
      await serverScope.ready();

      for (const msg of [
        "first nebula query",
        "second nebula query",
        "third nebula query",
      ]) {
        c1.pending.push(
          new llmMod.UserMessage({ content: [new llmMod.TextBlock({ text: msg })] }),
        );
        c1.commit();
      }
      await sqlite.flush();
      await search.syncSession(s1.id);
      await sqlite.flush();

      uiSearch.query.value = "nebula";
      uiSearch.search(true);

      // Wait for stream completion.
      await new Promise<void>((resolve) => {
        const check = () => {
          if (uiSearch.searched.value && !uiSearch.searching.value) resolve();
          else setTimeout(check, 10);
        };
        check();
      });

      expect(uiSearch.results.value).toHaveLength(1);
      const match = uiSearch.results.value[0]!;
      expect(match.sessionId).toBe(s1.id);
      expect(match.hasMoreHits).toBe(true);
      expect(match.topHits).toHaveLength(2);

      // Expand remaining hits inside the session card.
      await uiSearch.loadMoreSessionHits(s1.id);
      expect(uiSearch.error.value).toBeUndefined();
      expect(uiSearch.extraHitsBySession.value[s1.id]?.hits).toHaveLength(1);
      expect(uiSearch.extraHitsBySession.value[s1.id]?.hasMore).toBe(false);

      // Dismiss and clear.
      uiSearch.dismissSession(s1.id);
      expect(uiSearch.results.value).toHaveLength(0);

      uiSearch.clear();
      expect(uiSearch.query.value).toBe("");
      expect(uiSearch.searched.value).toBe(false);

      // Invalid regex reports validationError immediately without backend call.
      uiSearch.regex.value = true;
      uiSearch.query.value = "[bad";
      uiSearch.search(true);
      expect(uiSearch.validationError.value).toBeDefined();
      expect(uiSearch.searching.value).toBe(false);

      // Valid regex + matchCase filters results properly.
      uiSearch.query.value = "Nebula\\s+query";
      uiSearch.matchCase.value = true;
      uiSearch.search(true);
      await new Promise<void>((resolve) => {
        const check = () => {
          if (uiSearch.searched.value && !uiSearch.searching.value) resolve();
          else setTimeout(check, 10);
        };
        check();
      });
      expect(uiSearch.validationError.value).toBeUndefined();
      expect(uiSearch.results.value).toHaveLength(0);

      uiSearch.matchCase.value = false;
      uiSearch.search(true);
      await new Promise<void>((resolve) => {
        const check = () => {
          if (uiSearch.searched.value && !uiSearch.searching.value) resolve();
          else setTimeout(check, 10);
        };
        check();
      });
      expect(uiSearch.results.value).toHaveLength(1);
      expect(uiSearch.results.value[0]!.sessionId).toBe(s1.id);

      // Settings config load, update, and index rebuild over RPC.
      const loaded = await uiSearch.loadConfig();
      expect(loaded.tool_result.enabled).toBe(true);
      const updated = await uiSearch.updateConfig({ tool_result: { enabled: false, maxChars: 512 } });
      expect(updated.tool_result).toEqual({ enabled: false, maxChars: 512 });
      await uiSearch.rebuildIndex();
      expect(uiSearch.rebuilding.value).toBe(false);
    } finally {
      clientScopeReal.dispose();
      await sqlite.close();
      serverScope.dispose();
    }
  });

  it("registers the left sidebar Search panel and Conversation Search settings section", async () => {
    const scope = di.Scope.createRoot();
    scope.provideAll([
      storageMod.UiStorageService,
      tabsMod.UiTabsService,
      primarySidebarMod.UiPrimarySidebarService,
      secondarySidebarMod.UiSecondarySidebarService,
      panelMod.UiPanelService,
      settingsMod.UiSettingsService,
      di.createDescriptor(transportMod.TransportClient as never, () => new (class extends transportMod.TransportClient {})()),
      rpcMod.RpcClientService,
      streamMod.StreamClientService,
      searchUiMod.UiSessionSearchService,
    ]);
    scope.setup(() => {
      searchWorkbenchMod.useSessionSearchSettingsSection();
      searchWorkbenchMod.useSessionSearchKeybindings();
      searchWorkbenchMod.useSessionSearchPanel();
    });
    await scope.ready();

    try {
      const primarySidebar = scope.get(primarySidebarMod.UiPrimarySidebarService);
      const settings = scope.get(settingsMod.UiSettingsService);

      const searchPanel = primarySidebar.panels().find((p) => p.id === "search");
      expect(searchPanel).toBeDefined();
      expect(searchPanel!.title).toBe("Search");
      expect(searchPanel!.icon).toBe("i-codicon-search");
      expect(searchPanel!.titleActions?.map((a) => a.id)).toEqual([
        "search-refresh-or-stop",
        "search-clear",
        "search-collapse-all",
      ]);

      const settingsSection = settings.sections.value.find((s) => s.id === "session-search");
      expect(settingsSection).toBeDefined();
      expect(settingsSection!.label).toBe("Conversation Search");
      expect(settingsSection!.hasHarnessSettings).toBe(true);
    } finally {
      scope.dispose();
    }
  });
});
