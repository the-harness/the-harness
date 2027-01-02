import { createApp, h, ref } from "vue";
import IconButton from "../../../packages/ui-components-base/src/IconButton.vue";
import Pane from "../../../packages/ui-components-base/src/Pane.vue";
import ReadToolView from "../../../packages/ui-components-tools/src/ReadToolView.vue";
import EditToolView from "../../../packages/ui-components-tools/src/EditToolView.vue";
import BashToolView from "../../../packages/ui-components-tools/src/BashToolView.vue";
import "virtual:uno.css";
import "../src/style.css";
import "../../../packages/chat-transcript/src/chat.css";

export function mount() {
  const active = ref(false);
  const file = { path: "C:\\workspace\\src\\example.ts", content: "export const ready = true;" };
  createApp({
    render: () => h("main", { style: "width:280px;padding:16px" }, [
      h("h2", "Shared narrow controls"),
      h(IconButton, {
        icon: "i-codicon-eye",
        label: "Show hidden files",
        active: active.value,
        onClick: () => { active.value = !active.value; },
      }),
      h(Pane, {
        title: "EXTRAORDINARILYLONGWORKSPACESECTIONWITHOUTSPACES",
        count: 12,
      }, () => "Section content"),
      h(ReadToolView, file),
      h(EditToolView, file),
      h(BashToolView, {
        command: "node /workspace/very-long-project-name/packages/long-nested-package-name/scripts/check-workspace-state.js --verbose",
        output: "Ready",
      }),
    ]),
  }).mount("#app");
}
