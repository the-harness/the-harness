import "../src/style.css";
import "virtual:uno.css";
import { Scope } from "@harness/di";
import { ViewPart } from "@harness/ui-components-view";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import { ExtensionTreeViewsPanel } from "@harness/vscode-ext-host/workbench";
import { computed, defineComponent, h, onUnmounted } from "vue";
import { openTreeFixture } from "./vscode-tree.fixture.ts";

export { dispatchTreeFixture, closeTreeFixture } from "./vscode-tree.fixture.ts";

export async function openVisibilityFixture(session: string) {
  const scope = Scope.createRoot({ id: "tree-visibility-fixture" });
  scope.provideAll([UiStorageService, UiTabsService, ...workbenchServices]);
  await scope.ready();
  const primarySidebar = scope.get(UiPrimarySidebarService);
  scope.run(() => {
    primarySidebar.usePanel({ id: "fixture-tree-resources", title: "Resources", icon: "i-codicon-list-tree", component: ExtensionTreeViewsPanel });
    primarySidebar.usePanel({ id: "fixture-tree-other", title: "Output", icon: "i-codicon-output", component: defineComponent({ setup: () => () => h("p", "Other view") }) });
  });
  const component = defineComponent({ setup() {
    onUnmounted(() => scope.dispose());
    const views = computed(() => {
      const active = primarySidebar.active.value;
      return active ? primarySidebar.panels().filter((panel) => panel.id === active) : [];
    });
    return () => h("main", { style: "width:480px;margin:24px" }, [
      h("nav", { style: "display:flex;gap:8px;margin-bottom:16px" }, [
        h("button", { onClick: () => primarySidebar.open("fixture-tree-resources") }, "Show resources"),
        h("button", { onClick: () => primarySidebar.open("fixture-tree-other") }, "Show output"),
        h("button", { onClick: () => primarySidebar.hide() }, "Hide sidebar"),
      ]),
      h("section", {
        style: { display: primarySidebar.visible.value ? "" : "none", height: "260px", border: "1px solid var(--border)" },
      }, h(ViewPart, {
        views: views.value,
        activeId: primarySidebar.active.value,
        visible: primarySidebar.visible.value,
        partId: "left",
        onSelect: (id: string) => primarySidebar.open(id),
      })),
    ]);
  } });
  openTreeFixture(session, { primarySidebar, component });
}
