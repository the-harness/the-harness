import { createApp, h, ref } from "vue";
import { Button, Notice, Switch } from "@harness/ui-components-base";
import "virtual:uno.css";
import "../src/style.css";

export function mount() {
  const checked = ref(true);
  createApp({ render: () => h("main", { style: "padding:24px;display:grid;gap:16px;width:min(100%,500px)" }, [
    h("h1", { style: "font-size:18px" }, "Theme foundations"),
    h("label", ["Prompt", h("input", { "aria-label": "Prompt", value: "Review the current changes", style: "display:block;width:100%;padding:5px 8px" })]),
    h("p", { class: "theme-description", style: "color:var(--subtle)" }, "Descriptions and supporting text"),
    h(Button, { variant: "primary" }, () => ["Continue", h("kbd", "Enter")]),
    h(Notice, { severity: "warning", variant: "banner" }, () => "Some changes need attention."),
    h(Notice, { severity: "info", variant: "banner" }, () => "The workspace is ready."),
    h(Notice, { severity: "error" }, () => "The request could not be completed."),
    h(Switch, { modelValue: checked.value, "onUpdate:modelValue": (value: boolean) => { checked.value = value; }, label: "Wrap code blocks" }),
    h("div", { "aria-label": "Scrollable results", style: "overflow:scroll;width:280px;height:100px;border:1px solid var(--control-border)" }, [
      h("div", { style: "width:500px" }, Array.from({ length: 30 }, (_, i) => h("p", `Result ${i + 1}: changes in the current workspace`))),
    ]),
  ]) }).mount("#app");
}
