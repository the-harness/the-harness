import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { OutputPanel, UiOutputService } from "@harness/ui-output";
import { createApp, h, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provide(UiOutputService);
const output = scope.get(UiOutputService);
const channel = scope.run(() => output.useChannel("Build"));
const deploy = scope.run(() => output.useChannel("Deploy"));
deploy.append("Deploy result: READY");
channel.append(Array.from({ length: 100 }, (_, line) => `Build line ${String(line + 1).padStart(3, "0")}`).join("\n"));
const visible = ref(true);
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: "height: 100vh; display: flex; flex-direction: column" }, [
      h("button", { onClick: () => visible.value = !visible.value, style: "flex: none; height: 28px; text-align: left; padding-left: 12px" }, visible.value ? "Hide Output" : "Show Output"),
      h("div", { style: { flex: "1", minHeight: "0", display: visible.value ? undefined : "none" } }, [h(OutputPanel)]),
    ]);
  },
}).mount("#app");

export function append(): void {
  channel.append(Array.from({ length: 25 }, (_, line) => `\nBackground build progress ${line + 1}`).join("") + "\nLatest build result: SUCCESS");
}

export function showDeploy(): void {
  output.activeChannelId.value = deploy.id;
}
