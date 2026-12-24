import { createApp, effectScope, ref } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { scopeKey } from "@harness/ui-di";
import { UiEditorService } from "@harness/ui-editor";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiNotificationService } from "@harness/ui-notifications";
import { ChangesPanel, UiScmService } from "@harness/ui-scm";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { runInInjectionContext } from "../../../packages/di/src/instantiation.ts";
import { createMainThreadScm } from "../../../packages/vscode-ext-host/src/main-thread/scm.ts";
import "../src/style.css";

let adapter: ReturnType<typeof createMainThreadScm> | undefined;

export function openScmCommitInputFixture(
  invoke: (command: string, args: unknown[]) => Promise<unknown>,
) {
  const mainScm = createMainThreadScm((command, args) => {
    void invoke(command, args);
  });
  adapter = mainScm;
  const get = <T>(id: abstract new (...args: never[]) => T): T => {
    const key: object = id;
    if (key === UiCommandsService) {
      return { execute: (command: string, ...args: unknown[]) => invoke(command, args) } as T;
    }
    if (key === UiScmService) return scm as T;
    if (key === UiFileIconsService) return new UiFileIconsService() as T;
    if (key === UiNotificationService) return new UiNotificationService() as T;
    if (key === UiWorkspaceManagerService) {
      return { currentWorkspace: ref(undefined), activeRoots: ref([]) } as T;
    }
    if (key === UiTabsService) return { groups: ref([]), get: () => undefined } as T;
    if (key === UiEditorService) return {} as T;
    throw new Error(`Unexpected SCM fixture dependency: ${id.name}`);
  };
  const scope = effectScope();
  const scm = scope.run(() => {
    const service = runInInjectionContext({ get }, () => new UiScmService());
    service.registerProviderSource(() => [...mainScm.providers.values()]);
    return service;
  })!;
  const container = document.createElement("div");
  container.style.width = "340px";
  document.body.append(container);
  const getOptional = <T>(id: abstract new (...args: never[]) => T): T | undefined => {
    try {
      return get(id);
    } catch {
      return undefined;
    }
  };
  const app = createApp(ChangesPanel);
  app.provide(scopeKey, { get, getOptional } as never);
  app.mount(container);
}

export function dispatchScmCommitInputFixture(method: string, args: unknown[]) {
  if (!adapter?.handle(method, args)) throw new Error(`Unexpected SCM fixture method: ${method}`);
}
