import { createApp, h, ref } from "vue";
import { scopeKey } from "@harness/ui-di";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import ExtensionWelcomeView from "../../../packages/vscode-ext-host/src/components/ExtensionWelcomeView.vue";
import "../src/style.css";
import "virtual:uno.css";

const result = ref("No command received");
const mode = new URLSearchParams(location.search).get("mode") ?? "arguments";
const contents = {
  arguments: '[Open workspace](command:extension.open?%5B%22workspace%20alpha%22%2C7%5D)',
  links: 'Read the [extension guide](https://example.com/guide) before continuing.',
  overflow: `Connect to the workspace below:\n${"workspace/".repeat(25)}`,
}[mode]!;
const app = createApp({ setup: () => () => h("main", { style: "width: 280px; margin: 24px; border: 1px solid #555;" }, [
  h("h3", { style: "margin: 12px" }, "Extension welcome"),
  h(ExtensionWelcomeView, { viewId: "review" }),
  h("output", { style: "display: block; margin: 12px; overflow-wrap: anywhere" }, result.value),
]) });
app.provide(scopeKey, {
  get(id: unknown) {
    if (id !== ExtensionHostClientService) throw new Error(`Unexpected service: ${String(id)}`);
    return {
      viewsWelcome: [{ view: "review", contents }],
      evaluateWhen: () => true,
      executeCommand(command: string, ...args: unknown[]) { result.value = JSON.stringify({ command, args }); return Promise.resolve(); },
    };
  },
} as never);
app.mount("#app");
