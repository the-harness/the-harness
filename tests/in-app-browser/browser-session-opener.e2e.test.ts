import { expect, it } from "vite-plus/test";
import { BrowserBackendField, BrowserProxyModeField } from "../../packages/browser/src/config.ts";
import { BrowserSessionManager } from "../../packages/browser/src/index.ts";
import { useBrowserSessionOpener } from "../../packages/browser/src/setups.ts";
import { ConfigStoreService } from "../../packages/config/src/index.ts";
import { UiConfigService, UiConfigStoreService } from "../../packages/config/src/ui/index.ts";
import { useConfigLayers } from "../../packages/config/src/workbench.ts";
import { createDescriptor, inject, Scope } from "../../packages/di/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

class LocalConfigStore extends UiConfigStoreService {
  private readonly store = inject(ConfigStoreService);

  override useBucket(name: string) {
    return this.store.bucket(name);
  }
}

it("routes new browser sessions using the current user configuration and preserves the tab id", async () => {
  const scope = Scope.createRoot();
  scope.provide(createDescriptor(SqliteService, { path: ":memory:" }));
  scope.provide(ConfigStoreService);
  scope.provide(UiConfigStoreService, LocalConfigStore);
  scope.provide(UiConfigService);
  scope.provide(BrowserSessionManager);
  scope.setup(() => useConfigLayers());
  const calls: [string, string | undefined][] = [];
  const opener = (mode: string) => async (id?: string) => {
    calls.push([mode, id]);
    return scope;
  };
  scope.setup(() =>
    useBrowserSessionOpener(() => ({
      "in-app": opener("in-app"),
      standalone: opener("standalone"),
      cdp: opener("cdp"),
    })),
  );
  await scope.ready();
  const sqlite = scope.get(SqliteService);
  try {
    const sessions = scope.get(BrowserSessionManager);
    const config = scope.get(UiConfigService);
    const backend = scope.run(() => config.use(BrowserBackendField));
    const mode = scope.run(() => config.use(BrowserProxyModeField));
    await sessions.ensureSession("first");
    mode.value = "standalone";
    await sessions.ensureSession("second");
    backend.value = "cdp";
    await sessions.ensureSession("third");
    backend.value = "proxy";
    mode.value = "in-app";
    await sessions.ensureSession();
    expect(calls).toEqual([
      ["in-app", "first"],
      ["standalone", "second"],
      ["cdp", "third"],
      ["in-app", undefined],
    ]);
  } finally {
    scope.dispose();
    await sqlite.close();
  }
});
