import { provideScope } from "@harness/ui-di";
import { TerminalPanel } from "@harness/terminal/ui";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";
import { createTerminalScope } from "./terminal-scope.ts";

const scope = createTerminalScope();

createApp({
  setup() {
    provideScope(scope);
    return () => h(TerminalPanel);
  },
}).mount("#app");
