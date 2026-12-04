import { createApp, h } from "vue";
import { provideScope } from "@harness/ui-di";
import { UiCommandsService } from "@harness/ui-commands";
import { TerminalInstance, UiTerminalService } from "@harness/terminal/ui";
import { createMainThreadTerminal } from "../../../packages/vscode-ext-host/src/main-thread/terminal.ts";
import "virtual:uno.css";
import "../src/style.css";
import { createTerminalScope } from "./terminal-scope.ts";

const scope = createTerminalScope();
scope.provideAll([UiCommandsService]);
const terminal = scope.get(UiTerminalService);
const commands = scope.get(UiCommandsService);
const main = createMainThreadTerminal(terminal, commands, (session, command, args) =>
  (
    window as typeof window & {
      executeTerminalCommand(session: string, command: string, args: unknown[]): Promise<unknown>;
    }
  ).executeTerminalCommand(session, command, args),
);
const views: (() => void)[] = [];
let nativeTerminalId: string | undefined;
export function dispatch(session: string, method: string, args: unknown[]) {
  return main(session, method, args);
}
export function mount(name: string, width = 900) {
  const item = terminal.terminals.find((item) => item.title === name);
  if (!item) throw new Error(`No terminal named ${name}`);
  const node = document.createElement("div");
  node.style.cssText = `width:${width}px;height:500px`;
  document.body.append(node);
  const app = createApp({
    setup() {
      provideScope(scope);
      return () => h(TerminalInstance, {
        terminalId: item.id,
        active: true,
        provideLinks: terminal.provideLinks,
      });
    },
  });
  app.mount(node);
  views.push(() => {
    app.unmount();
    node.remove();
  });
}
export async function mountNativeLinks(cwd: string) {
  const item = await terminal.create({
    cwd,
    title: "Native link fixture",
    shell: "/bin/sh",
    args: ["-c", "printf '%s\\n' '界🚀 fixture-link'; cat"],
  });
  if (!item) throw new Error("Cannot create the native link fixture terminal");
  nativeTerminalId = item.id;
  mount(item.title, 112);
}
export function unmount() {
  for (const dispose of views.splice(0)) dispose();
}
export async function dispose() {
  unmount();
  if (nativeTerminalId) await terminal.kill(nativeTerminalId);
  await main.reset();
  scope.dispose();
}
