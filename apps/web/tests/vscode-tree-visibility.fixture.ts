import "../src/style.css";
import "virtual:uno.css";
import { Scope } from "@harness/di";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService, UiWorkbenchService, WorkbenchViewPart } from "@harness/ui-workbench";
import { SecondarySidebarService } from "../../../packages/ui-secondary-sidebar/src/index.ts";
import { ExtensionTreeViewsPanel } from "@harness/vscode-ext-host/workbench";
import { defineComponent, h, onUnmounted } from "vue";
import { openTreeFixture } from "./vscode-tree.fixture.ts";

export { dispatchTreeFixture, closeTreeFixture } from "./vscode-tree.fixture.ts";

export async function openVisibilityFixture(session: string) {
  const scope = Scope.createRoot({ id: "tree-visibility-fixture" });
  scope.provideAll([UiStorageService, UiTabsService, SecondarySidebarService, UiWorkbenchService]);
  await scope.ready();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({ id: "visibility-fixture", panels: [
    { id: "fixture-tree-resources", title: "Resources", icon: "i-codicon-list-tree", location: "left", presentation: "view", component: ExtensionTreeViewsPanel },
    { id: "fixture-tree-other", title: "Output", icon: "i-codicon-output", location: "left", presentation: "view", component: defineComponent({ setup: () => () => h("p", "Other view") }) },
  ] }));
  const component = defineComponent({ setup() {
    onUnmounted(() => scope.dispose());
    return () => h("main", { style: "width:480px;margin:24px" }, [
    h("nav", { style: "display:flex;gap:8px;margin-bottom:16px" }, [
      h("button", { onClick: () => workbench.open("fixture-tree-resources") }, "Show resources"),
      h("button", { onClick: () => workbench.open("fixture-tree-other") }, "Show output"),
      h("button", { onClick: () => workbench.hidePart("left") }, "Hide sidebar"),
    ]),
    h("section", {
      style: { display: workbench.parts.left.visible ? "" : "none", height: "260px", border: "1px solid var(--border)" },
    }, h(WorkbenchViewPart, { part: "left" })),
    ]);
  } });
  openTreeFixture(session, { workbench, component });
}
