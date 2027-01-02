import { useSessionBrowserTabPersistence } from "@harness/browser/workbench";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StreamClientService } from "@harness/stream";
import { UiCommandsService } from "@harness/ui-commands";
import { UiPanelService } from "@harness/ui-panel";
import { UiSettingsService } from "@harness/ui-settings";
import { TabSync } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { onScopeDispose, ref, watch } from "reactivity";
import { defineComponent, h } from "vue";
import {
  BrowserUiBridgeRpcContract,
  BrowserUiBridgeStreamContract,
  type BrowserAgentActivity,
  type BrowserSession,
  type BrowserUiBridgeCommand,
} from "../contract.ts";
import BrowserProxySettings from "./BrowserProxySettings.vue";
import { BrowserTabDescriptor, openBrowserTab, nextBrowserTabId } from "./BrowserTab.ts";
import InAppBrowser from "./InAppBrowser.vue";
import InAppBrowserTab from "./InAppBrowserTab.vue";
import { UiBrowserService, type BrowserSessionController } from "./index.ts";
import { BrowserTabBannerSlot, BrowserTabToolbarSlot, type BrowserTabSlotProps } from "./slots.ts";

export {
  BrowserTabBannerSlot,
  BrowserTabDescriptor,
  openBrowserTab,
  BrowserTabToolbarSlot,
  type BrowserTabSlotProps,
};

export const useBrowserTabRenderer = defineSetup(() => {
  const tabs = inject(UiTabsService);
  const commands = inject(UiCommandsService);

  tabs.useRenderer({
    descriptor: BrowserTabDescriptor,
    component: InAppBrowserTab,
    icon: "i-codicon-globe",
  });

  commands.useCommand(
    "browser.open",
    (initialUrl?: string) => openBrowserTab(tabs, { initialUrl }),
    {
      title: "Browser: Open In-App Browser",
      icon: "i-codicon-globe",
    },
  );

  commands.useCommand(
    "browser.standalone.open",
    (initialUrl?: string) => {
      if (typeof window === "undefined") return;
      const target = new URL(window.location.href);
      target.searchParams.set("mode", "browser");
      target.searchParams.set("sessionId", nextBrowserTabId());
      if (initialUrl) target.searchParams.set("url", initialUrl);
      else target.searchParams.delete("url");
      window.open(target.toString(), "_blank");
    },
    {
      title: "Browser: Open Standalone Browser Tab",
      icon: "i-codicon-open-preview",
    },
  );
});

export const useBrowserUiBridge = defineSetup(() => {
  const bridgeRpc = inject(RpcClientService).use(BrowserUiBridgeRpcContract);
  const bridgeStream = inject(StreamClientService).use(BrowserUiBridgeStreamContract);
  const uiBrowser = inject(UiBrowserService);
  const tabs = optionalInject(UiTabsService);
  const sessions = optionalInject(UiSessionManagerService);
  const clientId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `ui-${Math.random().toString(36).slice(2, 10)}`;

  const pageVisible = ref(
    typeof document !== "undefined" ? document.visibilityState === "visible" : true,
  );
  const pageFocused = ref(typeof document !== "undefined" ? document.hasFocus() : false);
  const updateFocusState = () => {
    if (typeof document === "undefined") return;
    pageVisible.value = document.visibilityState === "visible";
    pageFocused.value = document.hasFocus();
  };
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    document.addEventListener("visibilitychange", updateFocusState);
    window.addEventListener("focus", updateFocusState);
    window.addEventListener("blur", updateFocusState);
    onScopeDispose(() => {
      document.removeEventListener("visibilitychange", updateFocusState);
      window.removeEventListener("focus", updateFocusState);
      window.removeEventListener("blur", updateFocusState);
    });
  }

  function reportClientState(): void {
    const activeId = sessions?.activeId.value;
    void bridgeRpc
      .updateClientState({
        clientId,
        canOpenTabs: Boolean(tabs),
        activeOwnerId: activeId ? `chat-${activeId}` : null,
        visible: pageVisible.value,
        focused: pageFocused.value,
      })
      .catch(() => {});
  }

  function syncOriginAndSessions(): void {
    if (typeof window !== "undefined" && window.location?.origin) {
      void bridgeRpc.registerHostOrigin({ origin: window.location.origin }).catch(() => {});
    }
    reportClientState();
    for (const session of uiBrowser.sessions.value) {
      if (!("agentGrant" in session)) continue;
      const controller = session as BrowserSessionController;
      if (controller.agentGrant.value === undefined) continue;
      void bridgeRpc
        .registerSession({
          sessionId: session.id,
          agentGrant: controller.agentGrant.value,
          clientId,
          ...(controller.agentGrant.value
            ? { url: session.url.value, title: session.title.value }
            : {}),
        })
        .catch(() => {});
    }
  }

  if (typeof window !== "undefined" && window.location?.origin) {
    void bridgeRpc.registerHostOrigin({ origin: window.location.origin }).catch(() => {});
  }

  const openingAgentTabs = new Set<string>();
  const tracked = new Map<
    string,
    {
      readonly session: BrowserSession;
      readonly modules: Map<string, string>;
      readonly stopWatch: () => void;
    }
  >();

  const stopSessionsWatch = watch(
    () => uiBrowser.sessions.value,
    (sessions) => {
      const currentIds = new Set(sessions.map((s) => s.id));
      for (const [id, entry] of tracked.entries()) {
        if (!currentIds.has(id)) {
          entry.stopWatch();
          tracked.delete(id);
        }
      }

      for (const session of sessions) {
        const prev = tracked.get(session.id);
        if (prev && prev.session === session) continue;
        if (prev) {
          prev.stopWatch();
          tracked.delete(session.id);
        }

        if (!("agentGrant" in session)) continue;
        const controller = session as BrowserSessionController;
        if (openingAgentTabs.delete(session.id)) controller.allowAgentControl();
        const stopWatch = watch(
          () =>
            [
              controller.agentGrant.value,
              session.url.value,
              session.title.value,
              session.loading.value,
              session.dialogs.value[0],
            ] as const,
          ([agentGrant, url, title, loading, dialog], previous) => {
            if (agentGrant === undefined) return;
            if (agentGrant !== previous?.[0]) {
              void bridgeRpc
                .registerSession({
                  sessionId: session.id,
                  agentGrant,
                  clientId,
                  ...(agentGrant ? { url, title } : {}),
                })
                .catch(() => {});
            } else if (agentGrant) {
              void bridgeRpc
                .updateSessionState({
                  sessionId: session.id,
                  agentGrant,
                  url,
                  title,
                  loading,
                  dialog: dialog
                    ? {
                        type: dialog.type,
                        message: dialog.message.slice(0, 500),
                        timestamp: dialog.timestamp,
                      }
                    : null,
                })
                .catch(() => {});
            }
          },
          { immediate: true, flush: "sync" },
        );
        tracked.set(session.id, {
          session,
          modules: new Map(),
          stopWatch() {
            stopWatch();
            if (controller.agentGrant.value !== undefined) {
              void bridgeRpc.unregisterSession({ sessionId: session.id, clientId }).catch(() => {});
            }
          },
        });
      }
    },
    { immediate: true },
  );

  async function handleCommand(cmd: BrowserUiBridgeCommand): Promise<void> {
    const reportError = (err: unknown) => {
      const error = err instanceof Error ? err : new Error(String(err));
      return bridgeRpc
        .reportCommandResult({
          commandId: cmd.commandId,
          ok: false,
          error: { name: error.name, message: error.message, stack: error.stack },
        })
        .catch(() => {});
    };

    try {
      if (cmd.type === "openTab") {
        const url = typeof cmd.payload?.url === "string" ? cmd.payload.url : undefined;
        if (!cmd.sessionId) {
          throw new Error("Missing browser session id");
        }
        const existing = uiBrowser.sessions.value.find((s) => s.id === cmd.sessionId);
        if (existing && "agentGrant" in existing) {
          // Reuse existing tab after HMR or backend restart instead of failing with duplicate session.
          const controller = existing as BrowserSessionController;
          if (controller.agentGrant.value === null) {
            throw new Error("You have control. Choose Allow Agent in the browser tab to resume.");
          }
          controller.allowAgentControl();
          await bridgeRpc.registerSession({
            sessionId: existing.id,
            agentGrant: controller.agentGrant.value ?? null,
            clientId,
            url: existing.url.value,
            title: existing.title.value,
          });
          if (url) {
            await existing.navigate(url);
          }
          await bridgeRpc.reportCommandResult({ commandId: cmd.commandId, ok: true });
          return;
        }
        if (!tabs) {
          throw new Error(
            `Browser session '${cmd.sessionId}' is not open in this standalone window`,
          );
        }
        openingAgentTabs.add(cmd.sessionId);
        const tab = openBrowserTab(tabs, { sessionId: cmd.sessionId, initialUrl: url });
        if (!tab.visible) {
          openingAgentTabs.delete(cmd.sessionId);
          throw new Error("Switch to this chat tab in the UI to open its In-App Browser.");
        }
        await bridgeRpc.reportCommandResult({ commandId: cmd.commandId, ok: true });
        return;
      }

      const targetSession = uiBrowser.sessions.value.find((s) => s.id === cmd.sessionId);
      const controller =
        targetSession && "agentGrant" in targetSession
          ? (targetSession as BrowserSessionController)
          : null;
      if (
        !targetSession ||
        !controller ||
        !cmd.agentGrant ||
        controller.agentGrant.value !== cmd.agentGrant
      ) {
        throw new Error("Browser control revoked");
      }

      const withActivity = async <T>(
        activity: BrowserAgentActivity,
        fn: () => Promise<T>,
      ): Promise<T> => {
        controller.setAgentActivity(activity);
        const current = controller.agentActivity.value;
        try {
          const result = await fn();
          if (controller.agentGrant.value !== cmd.agentGrant)
            throw new Error("Browser control revoked");
          return result;
        } finally {
          if (
            controller.agentGrant.value === cmd.agentGrant &&
            controller.agentActivity.value === current
          ) {
            controller.setAgentActivity(null);
          }
        }
      };

      if (cmd.type === "navigate") {
        const url = String(cmd.payload?.url ?? "");
        await withActivity({ label: "Navigating", detail: url }, () => targetSession.navigate(url));
        if (controller.navigationNotice.value) throw new Error(controller.navigationNotice.value);
        await bridgeRpc.reportCommandResult({
          commandId: cmd.commandId,
          ok: true,
          value: {
            url: targetSession.url.value,
            title: targetSession.title.value,
          },
        });
        return;
      }

      if (cmd.type === "reload") {
        targetSession.reload();
        await bridgeRpc.reportCommandResult({ commandId: cmd.commandId, ok: true });
        return;
      }

      if (cmd.type === "eval") {
        const code = String(cmd.payload?.code ?? "");
        const frameId = typeof cmd.payload?.frameId === "string" ? cmd.payload.frameId : undefined;
        const args = Array.isArray(cmd.payload?.args) ? cmd.payload.args : undefined;
        const timeoutMs =
          typeof cmd.payload?.timeoutMs === "number" ? cmd.payload.timeoutMs : undefined;
        const label =
          typeof cmd.payload?.activity === "string"
            ? cmd.payload.activity
            : "Interacting with page";
        const res = await withActivity({ label }, () =>
          targetSession.eval(code, { frameId, args, timeoutMs }),
        );
        await bridgeRpc.reportCommandResult({
          commandId: cmd.commandId,
          ok: res.ok,
          value: res.value,
          error: res.error,
        });
        return;
      }

      if (cmd.type === "ensureModule") {
        const id = String(cmd.payload?.id ?? "");
        const modules = tracked.get(targetSession.id)?.modules;
        const code = typeof cmd.payload?.code === "string" ? cmd.payload.code : modules?.get(id);
        if (code !== undefined) {
          await targetSession.ensureModule(id, code);
          modules?.set(id, code);
        }
        await bridgeRpc.reportCommandResult({
          commandId: cmd.commandId,
          ok: true,
          value: modules?.has(id) ?? false,
        });
      }
    } catch (err) {
      if (cmd.type === "openTab" && cmd.sessionId) openingAgentTabs.delete(cmd.sessionId);
      await reportError(err);
    }
  }

  const abortController = new AbortController();

  async function pumpCommands(): Promise<void> {
    while (!abortController.signal.aborted) {
      try {
        syncOriginAndSessions();
        for await (const cmd of bridgeStream.commands({ clientId }, abortController.signal)) {
          if (abortController.signal.aborted) break;
          void handleCommand(cmd);
        }
      } catch {
        // Reconnect after a short delay while scope remains active.
      }
      if (abortController.signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  if (typeof window !== "undefined") {
    void pumpCommands();
  }

  const stopClientStateWatch = watch(
    () => [sessions?.activeId.value, pageVisible.value, pageFocused.value] as const,
    () => reportClientState(),
  );

  onScopeDispose(() => {
    abortController.abort();
    stopClientStateWatch();
    stopSessionsWatch();
    for (const entry of tracked.values()) entry.stopWatch();
    tracked.clear();
  });
});

export const useBrowserSettings = defineSetup(() => {
  optionalInject(UiSettingsService)?.use({
    id: "browser",
    label: "Browser",
    component: BrowserProxySettings,
  });
});

export const useBrowserSessionTabs = defineSetup(() => {
  useSessionBrowserTabPersistence({
    type: BrowserTabDescriptor,
    storageKey: "harness:browser:in-app-tabs",
    sync: new TabSync(),
    waitForPrimaryGroup: true,
    openTab: openBrowserTab,
  });
});

export const useBrowserWorkbench = defineSetup(() => {
  useBrowserTabRenderer();
  useBrowserUiBridge();
  useBrowserSettings();
});

export const useBrowserPanel = defineSetup(() => {
  inject(UiPanelService).usePanel({
    id: "in-app-browser",
    title: "Browser",
    icon: "i-codicon-globe",
    component: defineComponent({
      name: "InAppBrowserPanel",
      setup() {
        return () => h(InAppBrowser);
      },
    }),
  });
});
