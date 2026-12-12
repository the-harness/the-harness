import { createApp, h, ref } from "vue";
import { Button, IconButton, Notice, SelectBox, Switch } from "@harness/ui-components-base";
import "virtual:uno.css";
import "../src/style.css";

export function mount() {
  const choice = ref("option-45");
  const enabled = ref(false);
  createApp({
    render: () => h("main", { style: "padding:24px;display:grid;gap:24px;width:360px" }, [
      h("h1", "Shared controls"),
      h(Button, { variant: "primary" }, () => "Add Provider"),
      h(SelectBox, { modelValue: choice.value, "onUpdate:modelValue": (value: string) => { choice.value = value; }, ariaLabel: "Theme", options: Array.from({ length: 80 }, (_, i) => ({ label: `Theme option ${i}`, value: `option-${i}` })) }),
      h("section", { style: "width:180px" }, [h(Switch, { modelValue: enabled.value, "onUpdate:modelValue": (value: boolean) => { enabled.value = value; }, label: "Wrap long code blocks in the conversation transcript", "aria-describedby": "switch-help", id: "wrap-code", name: "wrapCode" }), h("p", { id: "switch-help" }, "Keep code visible within the editor.")]),
      h(Switch, { modelValue: false, label: "Unavailable setting", disabled: true }),
      h(Button, { variant: "text", disabled: true }, () => "Unavailable action"),
      h(Notice, { severity: "error", variant: "banner", dismissible: true }, { default: () => "Unable to refresh providers from the configured endpoint.", actions: () => h(Button, () => "Retry") }),
      h(IconButton, { icon: "i-codicon-edit", label: "Edit" }),
    ]),
  }).mount("#app");
}
