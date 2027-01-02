import { ref } from "reactivity";
import { describe, expect, it } from "vite-plus/test";
import { BrowserSession } from "../../packages/browser/src/index.ts";
import { BrowserAxService } from "../../packages/browser-ax/src/index.ts";
import { createDescriptor, Scope } from "../../packages/di/src/index.ts";

function createMockSessionClass(
  initialUrl: string,
  onEval: (url: ReturnType<typeof ref<string>>, loading: ReturnType<typeof ref<boolean>>) => Promise<any>,
) {
  return class MockBrowserSession extends BrowserSession {
    readonly id = "test-tab";
    readonly url = ref(initialUrl);
    readonly title = ref("Test");
    readonly loading = ref(false);
    readonly dialogs = ref([]);
    readonly pendingDialog = ref(null);
    readonly lastHttpStatus = ref(200);
    async navigate() {}
    reload() {}
    async goBack() {}
    async goForward() {}
    async ensureModule() {}
    eval() {
      return onEval(this.url, this.loading);
    }
    async screenshot(): Promise<never> {
      throw new Error("not implemented");
    }
    async handleDialog() {
      return null;
    }
    async uploadFiles() {
      return 0;
    }
    async getConsoleLogs() {
      return [];
    }
    consumeOpenedSessions() {
      return [];
    }
  };
}

describe("BrowserAxService.act post-unload navigation", () => {
  it("resolves ok with navigated when proxied frame unloads during top-level navigation", async () => {
    const MockSession = createMockSessionClass("https://example.com/", async (url, loading) => {
      loading.value = true;
      setTimeout(() => {
        url.value = "https://www.iana.org/help/example-domains";
        loading.value = false;
      }, 20);
      return {
        ok: false,
        error: { name: "Error", message: "Proxied frame unloaded before RPC completed" },
      };
    });

    const scope = Scope.createRoot();
    scope.provideAll([
      [BrowserSession, createDescriptor(MockSession)],
      BrowserAxService,
    ]);
    await scope.ready();
    try {
      const res = await scope.get(BrowserAxService).act({ action: "click", ref: "e1" });
      expect(res).toEqual({
        ok: true,
        ref: "e1",
        action: "click",
        navigated: {
          from: "https://example.com/",
          to: "https://www.iana.org/help/example-domains",
        },
      });
    } finally {
      scope.dispose();
    }
  });

  it("returns OUTCOME_UNKNOWN when proxied frame unloads without navigating", async () => {
    const MockSession = createMockSessionClass("https://example.com/", async () => ({
      ok: false,
      error: { name: "Error", message: "Proxied frame unloaded before RPC completed" },
    }));

    const scope = Scope.createRoot();
    scope.provideAll([
      [BrowserSession, createDescriptor(MockSession)],
      BrowserAxService,
    ]);
    await scope.ready();
    try {
      const res = await scope.get(BrowserAxService).act({ action: "click", ref: "e1" });
      expect(res).toMatchObject({
        ok: false,
        ref: "e1",
        action: "click",
        error: "OUTCOME_UNKNOWN",
      });
    } finally {
      scope.dispose();
    }
  }, 10_000);
});
