import { Config } from "@harness/config/configuration";
import { Scope } from "@harness/di";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { ExtensibleFields } from "@harness/variants";
import { createApp, defineComponent, h, watch } from "vue";
import { z } from "zod";

const valueField = Config.defineField("fixture:config-refresh:number", z.number());
const scope = Scope.createRoot({ id: "stored-config-refresh" });
scope.provideAll([UiStorageService]);
await scope.ready();

const layer = scope.run(() => {
  const state = scope.get(UiStorageService).scope("tests", "config-refresh").use(
    "fixture:config",
    { values: z.record(z.string(), z.unknown()).default({}) },
    new CrossTabSync(),
  );
  const config = ExtensibleFields.deserialize.call(Config, state.values);
  const originalSet = config.set.bind(config);
  const originalDelete = config.delete.bind(config);
  watch(
    () => state.values,
    (next) => {
      const deserialized = ExtensibleFields.deserialize.call(Config, next);
      const schema = z.unknown();
      for (const [name] of ExtensibleFields.entries(config)) {
        const key = { name, schema };
        if (!deserialized.has(key)) originalDelete(key);
      }
      for (const [name, value] of ExtensibleFields.entries(deserialized)) {
        originalSet({ name, schema }, value);
      }
    },
  );
  config.set = (key, value) => {
    originalSet(key, value);
    state.values = ExtensibleFields.serialize(config);
    return config;
  };
  config.delete = (key) => {
    const deleted = originalDelete(key);
    if (deleted) state.values = ExtensibleFields.serialize(config);
    return deleted;
  };
  return config;
})!;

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
