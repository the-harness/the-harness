import type { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
import SettingsPanel from "../../../packages/ui-settings/src/panels/SettingsPanel.vue";
import { createApp, defineComponent, effectScope, h, ref } from "vue";
import { TooltipProvider } from "reka-ui";
import "../src/style.css";
import "virtual:uno.css";

const lifetime = effectScope();
const settings = lifetime.run(() => new UiSettingsService())!;
const category = ref("all");
const workbench = { themePreference: ref("dark") };
const scope = {
  get(id: unknown) {
    if (id === UiSettingsService) return settings;
    if (id === UiWorkbenchService) return workbench;
    throw new Error(`Unknown Settings fixture service: ${String(id)}`);
  },
  getOptional() { return undefined; },
} as unknown as Scope;

const notes = defineComponent(() => () => h("label", { class: "setting" }, [
  h("strong", "Workspace notes"), h("span", "Notes for this workspace."),
  h("textarea", { "aria-label": "Workspace notes", rows: 3 }),
]));
const transient = effectScope();
transient.run(() => settings.use({ id: "transient", label: "Temporary", component: notes }));
if (new URLSearchParams(location.search).has("quoted")) {
  lifetime.run(() => settings.use({ id: 'plugin["notes"]', label: "Plugin notes", component: notes }));
}
lifetime.run(() => settings.use({ id: "notes", label: "Notes", component: notes }));

export function unregisterTemporary() { transient.stop(); }

createApp({ setup() {
  provideScope(scope);
  return () => h(TooltipProvider, null, () => h("main", { style: "height: 560px; max-width: 900px; margin: 24px auto;" }, [
    h(SettingsPanel, {
      category: category.value,
      "onUpdate:category": (value: string) => { category.value = value; },
    }),
  ]));
} }).mount("#app");
