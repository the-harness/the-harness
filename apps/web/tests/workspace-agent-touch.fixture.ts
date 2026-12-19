import { createApp, h, ref } from "vue";
import WorkspaceAgentSelect from "../../../packages/ui-workspace-settings/src/panels/WorkspaceAgentSelect.vue";
import "../src/style.css";
import "virtual:uno.css";

export function mount() {
  const selected = ref("agent-45");
  createApp({
    setup: () => () => h("main", { style: "padding:24px" }, [
      h("h1", "Workspace coding agent"),
      h(WorkspaceAgentSelect, {
        modelValue: selected.value,
        "onUpdate:modelValue": (value: string) => { selected.value = value; },
        loading: false,
        presets: Array.from({ length: 80 }, (_, i) => ({ id: `agent-${i}`, name: `Coding agent ${i}` })),
      }),
    ]),
  }).mount("#app");
}
