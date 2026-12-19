import { Scope } from "@harness/di";
import { Config, createStorageConfigLayer } from "@harness/ui-config";
import { UiStorageService } from "@harness/ui-storage";
import { ExtensibleFields } from "@harness/variants";
import { createApp, defineComponent, h } from "vue";
import { z } from "zod";

const valueField = Config.defineField("fixture:config-refresh:number", z.number());
const scope = Scope.createRoot({ id: "stored-config-refresh" });
scope.provideAll([UiStorageService]);
await scope.ready();
const layer = scope.run(() => createStorageConfigLayer(
  scope.get(UiStorageService), ["tests", "config-refresh"], "fixture:config",
));
createApp(defineComponent({
  setup() {
    return () => {
      let value: number | string = "Unset";
      try { value = layer.get(valueField) ?? "Unset"; }
      catch { value = "Invalid number"; }
      const fields = Object.fromEntries(ExtensibleFields.entries(layer));
      return h("main", [
        h("output", { "aria-label": "Stored value" }, String(value)),
        h("output", { "aria-label": "Unknown field" }, JSON.stringify(fields["fixture:config-refresh:unknown"])),
        h("button", { onClick: () => layer.set(valueField, 12) }, "Write value"),
        h("button", { onClick: () => layer.delete(valueField) }, "Remove value"),
      ]);
    };
  },
})).mount("#app");
