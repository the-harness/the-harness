import { createApp, h, ref } from "vue";
import SelectBox from "../../../packages/ui-components-base/src/SelectBox.vue";
import "../src/style.css";
import "virtual:uno.css";

const theme = ref("system");

createApp({
  setup: () => () => h("main", { style: "padding: 20px" }, [
    h("label", { style: "display: flex; flex-direction: column; align-items: start; gap: 8px" }, [
      h("strong", "Color theme"),
      h(SelectBox, {
        ariaLabel: "Color theme",
        modelValue: theme.value,
        "onUpdate:modelValue": (value: string) => { theme.value = value; },
        options: [
          { label: "System", value: "system" },
          { label: "Dark 2026", value: "dark" },
          { label: "Light 2026", value: "light" },
        ],
      }),
    ]),
  ]),
}).mount("#app");
