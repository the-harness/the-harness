import { createDescriptor, Scope } from "../../packages/di/src/index.ts";
import type { StorageLike } from "@vueuse/core";
import { describe, expect, it } from "vite-plus/test";
import { MenuAction } from "../../packages/ui-menu/src/index.ts";
import { UiNotificationService } from "../../packages/ui-notifications/src/index.ts";
import { UiStorageService } from "../../packages/ui-storage/src/index.ts";
import type { ExtHostBridge } from "../../packages/vscode-ext-host/src/vscode/bridge.ts";
import { createMessagesApi } from "../../packages/vscode-ext-host/src/vscode/messages.ts";

function createMemoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("notificationId forwarding and suppression", () => {
  it("forwards notificationId from vscode window message APIs", async () => {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const bridge = {
      callMain: async (method: string, ...args: unknown[]) => {
        calls.push({ method, args });
        return 0;
      },
    } as unknown as ExtHostBridge;

    const api = createMessagesApi(bridge);
    const result = await api.showWarningMessage(
      'The "harness" repository has 12 submodules which won\'t be opened automatically.',
      { notificationId: "git.submoduleLimit" },
    );
    expect(result).toBeUndefined();
    expect(calls).toEqual([
      {
        method: "window.showMessage",
        args: [
          "warn",
          'The "harness" repository has 12 submodules which won\'t be opened automatically.',
          [],
          { notificationId: "git.submoduleLimit" },
        ],
      },
    ]);

    calls.length = 0;
    const chosen = await api.showInformationMessage(
      "Choose an option",
      { modal: true, detail: "Details", notificationId: "ext.choice" },
      "OK",
    );
    expect(chosen).toBe("OK");
    expect(calls).toEqual([
      {
        method: "window.showMessage",
        args: [
          "info",
          "Choose an option",
          ["OK"],
          { modal: true, detail: "Details", notificationId: "ext.choice" },
        ],
      },
    ]);
  });

  it("deduplicates matching active notifications and persists suppression across scopes", async () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();

    const firstScope = Scope.createRoot();
    firstScope.provide(createDescriptor(UiStorageService, { localStorage, sessionStorage }));
    firstScope.provide(UiNotificationService);
    await firstScope.ready();
    const first = firstScope.get(UiNotificationService);

    const firstWarning = first.showMessage({
      message: 'The "harness" repository has 12 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
    });
    const secondWarning = first.showMessage({
      message: 'The "harness" repository has 13 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
    });

    expect(await firstWarning).toBeUndefined();
    expect(first.prompts.value).toHaveLength(1);
    expect(first.prompts.value[0]?.message).toBe('The "harness" repository has 13 submodules.');
    expect(first.prompts.value[0]?.notificationId).toBe("git.submoduleLimit");

    const prompt = first.prompts.value[0]!;
    const groups = first.menu.resolve({ id: prompt.id, message: prompt.message });
    const actions = groups.flatMap((group) => group.items.map((entry) => entry.item));
    const suppressAction = actions.find((action) => action.id === "suppress");
    expect(suppressAction).toBeInstanceOf(MenuAction);
    expect(suppressAction?.label).toBe("Don't Show Again");
    await (suppressAction as MenuAction).run();

    expect(await secondWarning).toBeUndefined();
    expect(first.prompts.value).toHaveLength(0);
    expect(first.isSuppressed("git.submoduleLimit")).toBe(true);
    firstScope.dispose();

    const reloadedScope = Scope.createRoot();
    reloadedScope.provide(createDescriptor(UiStorageService, { localStorage, sessionStorage }));
    reloadedScope.provide(UiNotificationService);
    await reloadedScope.ready();
    const reloaded = reloadedScope.get(UiNotificationService);

    expect(reloaded.isSuppressed("git.submoduleLimit")).toBe(true);
    const skipped = await reloaded.showMessage({
      message: 'The "harness" repository has 13 submodules.',
      severity: "warning",
      actions: [],
      notificationId: "git.submoduleLimit",
    });
    expect(skipped).toBeUndefined();
    expect(reloaded.prompts.value).toHaveLength(0);

    void reloaded.showMessage({
      message: "Unrelated warning",
      severity: "warning",
      actions: [],
      notificationId: "other.warning",
    });
    expect(reloaded.prompts.value).toHaveLength(1);
    expect(reloaded.prompts.value[0]?.message).toBe("Unrelated warning");

    const otherPrompt = reloaded.prompts.value[0]!;
    void reloaded.showMessage({
      message: "No id warning",
      severity: "warning",
      actions: [],
    });
    const noIdPrompt = reloaded.prompts.value[1]!;
    const noIdActions = reloaded.menu
      .resolve({ id: noIdPrompt.id, message: noIdPrompt.message })
      .flatMap((group) => group.items.map((entry) => entry.item));
    expect(noIdActions.some((action) => action.id === "suppress")).toBe(false);
    otherPrompt.finish();
    noIdPrompt.finish();
    reloadedScope.dispose();
  });
});
