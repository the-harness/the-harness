import { createApp, h, ref } from "vue";
import { Button, IconButton, Notice, SelectBox } from "@harness/ui-components-base";
import "virtual:uno.css";
import "../src/style.css";

export function mount() {
  const choice = ref("system");
  const hidden = ref(true);
  createApp({
    render: () => h("main", { style: "padding:24px;display:grid;gap:20px;width:min(100%,440px)" }, [
      h("h1", "Shared appearance controls"),
      h("label", ["Color theme", h(SelectBox, {
        modelValue: choice.value,
        "onUpdate:modelValue": (value: string) => { choice.value = value; },
        ariaLabel: "Color theme",
        options: [
          { value: "system", label: "System" },
          { value: "dark", label: "Dark 2026" },
          { value: "light", label: "Light 2026" },
        ],
        style: "display:flex;width:100%",
      })]),
      h(Button, { variant: "secondary" }, () => "Restore default layout"),
      h(Notice, { severity: "warning" }, () => "Connection lost. Reconnecting…"),
      h("section", { style: "display:flex;align-items:center;gap:12px" }, [
        h(IconButton, {
          icon: "i-codicon-eye", label: "Show hidden files", active: hidden.value,
          onClick: () => { hidden.value = !hidden.value; },
        }),
        h(IconButton, { icon: "i-codicon-refresh", label: "Refresh files" }),
        h("span", "File picker actions"),
      ]),
      h("div", { "aria-label": "Scrollable results", style: "overflow:auto;height:90px;border:1px solid var(--control-border)" }, Array.from({ length: 30 }, (_, i) => h("p", `Result ${i + 1}`))),
    ]),
  }).mount("#app");
}
