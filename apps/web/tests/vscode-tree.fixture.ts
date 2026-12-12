import { emptyMenuContributions } from "../../../packages/vscode-ext-host/src/menu-contributions.ts";
import { createExtensionTreeMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import { createApp, shallowRef, type Component } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { UiWorkbenchService } from "@harness/ui-workbench";
import * as workbenchApi from "@harness/ui-workbench";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { ExtensionTreeViewsPanel } from "@harness/vscode-ext-host/workbench";
import { createMainThreadTree } from "../../../packages/vscode-ext-host/src/main-thread/tree.ts";
import { scopeKey } from "@harness/ui-di";

let cleanup: (() => void) | undefined;
let handle: ((session: string, method: string, args: unknown[]) => Promise<unknown>) | undefined;
let setVisibility: ((visible: boolean) => void) | undefined;
export function openTreeFixture(session: string, styleOrPanel?: string | { workbench: UiWorkbenchService; component: Component }) {
  cleanup?.();
  const container = document.createElement("div");
  const panel = typeof styleOrPanel === "object" ? styleOrPanel : undefined;
  if (typeof styleOrPanel === "string") container.style.cssText = styleOrPanel;
  container.hidden = !panel;
  document.body.appendChild(container);
  const visible = shallowRef(false);
  let open = true;
  setVisibility = (value) => {
    container.hidden = !value;
    visible.value = value;
  };
  const invoke = (command: string, ...args: unknown[]) =>
    (
      window as unknown as {
        invokeBuiltinTreeCommand(command: string, args: unknown[]): Promise<unknown>;
      }
    ).invokeBuiltinTreeCommand(command, args);
  const tree = createMainThreadTree(() => {
    setVisibility?.(true);
    panel?.workbench.open("fixture-tree-resources");
  });
  const host = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
    id: session,
    tree,
    foregroundState: shallowRef(true),
    emit: (command: string, payload: unknown) => (open ? invoke(command, payload) : undefined),
    rpc: {
      executeCommand: ({ command, args }: { command: string; args: unknown[] }) =>
        invoke(command, ...args),
    },
  }) as Pick<
    WorkspaceExtensionHostClient,
    "getTreeChildren" | "setTreeCheckboxState" | "setTreeSelection" | "notifyTreeExpansion"
  > & {
    handleMainCall(session: string, method: string, args: unknown[]): Promise<unknown>;
  };
  const client = {
    treeViews: tree.views,
    treeMenu: createExtensionTreeMenu(),
    menuContributions: emptyMenuContributions,
    viewsWelcome: [],
    progressEntries: new Map(),
    getTreeChildren: host.getTreeChildren.bind(host),
    setTreeCheckboxState: host.setTreeCheckboxState.bind(host),
    setTreeSelection: host.setTreeSelection.bind(host),
    notifyTreeExpansion: host.notifyTreeExpansion.bind(host),
  };
  const app = createApp(panel?.component ?? ExtensionTreeViewsPanel);
  if (workbenchApi.WorkbenchPanelVisibility) app.provide(workbenchApi.WorkbenchPanelVisibility, visible);
  const services = new Map<unknown, unknown>([
    [ExtensionHostClientService, client],
    [UiCommandsService, { execute: invoke }],
    [UiWorkbenchService, panel?.workbench],
  ]);
  app.provide(scopeKey, {
    get(id: abstract new (...args: never[]) => unknown) {
      if (!services.has(id)) throw new Error(`Unexpected tree fixture dependency: ${id.name}`);
      return services.get(id);
    },
    getOptional: (id: unknown) => services.get(id),
  } as never);
  app.mount(container);
  handle = (session, method, args) => {
    if (!method.startsWith("tree.")) throw new Error(`Unexpected tree call: ${method}`);
    return host.handleMainCall(session, method, args);
  };
  cleanup = () => {
    open = false;
    app.unmount();
    container.remove();
    handle = undefined;
    setVisibility = undefined;
  };
}
export async function dispatchTreeFixture(session: string, method: string, args: unknown[]) {
  if (!handle) throw new Error("Tree fixture is not open");
  return handle(session, method, args);
}
export function setTreeFixtureVisibility(visible: boolean) {
  setVisibility?.(visible);
}
export function closeTreeFixture() {
  cleanup?.();
  cleanup = undefined;
}
