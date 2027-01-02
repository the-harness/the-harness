import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { Button, Notice, ActionMenu, MenuAction } from "@harness/ui-components-base";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";
import "../../../packages/ui-markdown/src/markdown.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
const quickInput = scope.get(UiQuickInputService);
const groups = [{ id: "actions", items: [{ item: MenuAction.create({ id: "save", label: "Save changes", run: () => {} }) }] }];

export function mount() {
  createApp({
    setup() {
      provideScope(scope);
      return () => h("main", { style: "padding:32px;display:grid;gap:20px;max-width:700px" }, [
        h("h1", "Theme settings"),
        h("input", { placeholder: "Search settings", "aria-label": "Search settings", style: "padding:6px" }),
        h(Notice, { severity: "error", variant: "banner", dismissible: true }, () => "Unable to save settings"),
        h("div", { class: "markdown" }, [h("pre", [h("code", "harness start")])]),
        h(ActionMenu, { groups, label: "Theme actions", align: "start" }, () => "Theme actions"),
        h(Button, { onClick: () => void quickInput.showQuickPick([
          { label: "Light", description: "Bright appearance" },
          { label: "Dark", description: "Dim appearance" },
        ], { title: "Choose appearance" }) }, () => "Choose appearance"),
        h(QuickInputModal),
      ]);
    },
  }).mount("#app");
}
