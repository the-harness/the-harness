import { createApp, h, reactive } from "vue";
import { scopeKey } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { emptyMenuContributions } from "../../../packages/vscode-ext-host/src/menu-contributions.ts";
import { createExtensionTreeMenu } from "../../../packages/vscode-ext-host/src/menus.ts";
import ExtensionTreeViewsPanel from "../../../packages/vscode-ext-host/src/components/ExtensionTreeViewsPanel.vue";
import "../src/style.css";
import "virtual:uno.css";
const client = {
  treeViews: reactive(new Map([["resources", { viewId: "resources", title: "Extension resources", revision: 1, focusRevision: 0, selection: [] }]])),
  treeMenu: createExtensionTreeMenu(),
  menuContributions: emptyMenuContributions,
  viewsWelcome: [],
  evaluateWhen: () => true,
  getTreeChildren: async () => [{ id: "long", label: "A very long contributed resource title that should be truncated inside the row", description: "Running", collapsibleState: 0 }],
  setTreeSelection: async () => true,
  notifyTreeExpansion: async () => {},
};
const app = createApp({ setup: () => () => h("main", { style: "width: 280px; margin: 24px; border: 1px solid #555;" }, [h(ExtensionTreeViewsPanel)]) });
app.provide(scopeKey, {
  get(id: unknown) {
    if (id === ExtensionHostClientService) return client;
    if (id === UiCommandsService) return { execute: async () => {} };
    throw new Error(`Unexpected service: ${String(id)}`);
  },
  getOptional: () => undefined,
} as never);
app.mount("#app");
