import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { OutputPanel, UiOutputService } from "@harness/ui-output";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provide(UiOutputService);
const output = scope.get(UiOutputService);
const channels = scope.run(() => [output.useChannel("Build"), output.useChannel("Deploy")]);
for (const [index, channel] of channels.entries()) {
  channel.append(Array.from({ length: 100 }, (_, line) => `${index ? "Deploy" : "Build"} line ${String(line + 1).padStart(3, "0")}`).join("\n"));
}
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: "height: 100vh" }, [h(OutputPanel)]);
  },
}).mount("#app");

export function appendBuild(): void {
  channels[0]!.append("\nLatest build result: SUCCESS");
}
