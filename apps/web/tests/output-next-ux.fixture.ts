import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { OutputPanel, UiOutputService } from "@harness/ui-output";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provide(UiOutputService);
const output = scope.get(UiOutputService);
const channel = scope.run(() => output.useChannel("Build"));
channel.append(Array.from({ length: 100 }, (_, line) => `Build line ${String(line + 1).padStart(3, "0")}`).join("\n"));
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: "height: 100vh" }, [h(OutputPanel)]);
  },
}).mount("#app");

export function append(value: string): void {
  channel.append(value);
}
