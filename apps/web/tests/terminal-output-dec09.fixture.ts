import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { TerminalPanel, UiTerminalService } from "@harness/terminal/ui";
import type { TerminalInfo } from "@harness/terminal";
import type { TerminalEvent } from "../../../packages/terminal/src/contract.ts";
import { OutputPanel, UiOutputService } from "@harness/ui-output";
import { createApp, h, ref } from "vue";
import "virtual:uno.css";
import "../src/style.css";

const mode = new URLSearchParams(location.search).get("panel") ?? "terminal";
const inventory: TerminalInfo[] = Array.from({ length: 12 }, (_, index) => ({
  id: `shell-${index + 1}`, title: `Shell ${index + 1}`, cwd: "/workspace", pid: index + 1,
  cols: 80, rows: 24, exited: false, exitCode: null, createdAt: 0, isInteractedWith: false,
}));
const streams = new Map<string, (event: TerminalEvent) => void>();
export const writes: string[] = [];
let listFailure = false;
let killFailure = false;
class FixtureTransport extends TransportClient {
  async call(route: string, options?: TransportCallOptions) {
    const input = typeof options?.body === "string" ? JSON.parse(options.body) : {};
    if (route === "rpc:terminal.list") {
      if (listFailure) throw new Error("Terminal inventory unavailable");
      return JSON.stringify(inventory);
    }
    if (route === "rpc:terminal.create" || route === "rpc:terminal.ensureDefault") {
      const index = inventory.length + 1;
      const item = { ...inventory[0]!, id: `shell-${index}`, title: `Shell ${index}` };
      inventory.push(item);
      return JSON.stringify(item);
    }
    if (route === "rpc:terminal.kill") {
      if (killFailure) throw new Error("Terminal could not be terminated");
      inventory.splice(inventory.findIndex((item) => item.id === input.id), 1);
      return "true";
    }
    if (route === "rpc:terminal.write") { writes.push(input.data); return "true"; }
  }
  async *stream(_route: string, options?: TransportCallOptions) {
    const { id } = JSON.parse(options!.body as string);
    const queue: TerminalEvent[] = [];
    let wake: (() => void) | undefined;
    streams.set(id, (event) => { queue.push(event); wake?.(); });
    const onAbort = () => wake?.();
    options?.signal?.addEventListener("abort", onAbort);
    try {
      yield JSON.stringify({ type: "snapshot", info: inventory.find((item) => item.id === id), data: "Terminal ready\r\nTARGET first\r\nTARGET second\r\n" });
      while (!options?.signal?.aborted) {
        const event = queue.shift();
        if (event) yield JSON.stringify(event);
        else await new Promise<void>((resolve) => { wake = resolve; });
      }
    } finally {
      streams.delete(id);
      options?.signal?.removeEventListener("abort", onAbort);
    }
  }
}
const scope = Scope.createRoot();
scope.provide(TransportClient, FixtureTransport);
scope.provideAll([RpcClientService, StreamClientService, UiTerminalService, UiOutputService]);
await scope.ready();
const terminal = scope.get(UiTerminalService);
const output = scope.get(UiOutputService);
const build = scope.run(() => output.useChannel("Build"));
const deploy = scope.run(() => output.useChannel("Deploy"));
const panel = ref<InstanceType<typeof TerminalPanel>>();
createApp({
  setup() {
    provideScope(scope);
    return () => h("main", { style: "height:100vh; display:flex; flex-direction:column" }, [
      h("div", { style: "height:30px; flex:none; display:flex; gap:16px; padding:0 12px" }, [
        h("button", { onClick: () => panel.value?.createTerminal() }, "New Terminal"),
        h("button", { onClick: () => terminal.refresh() }, "Refresh Terminals"),
        h("button", { onClick: () => terminal.showTabs.value = !terminal.showTabs.value }, "Toggle tabs"),
      ]),
      h("div", { style: "flex:1; min-height:0" }, [mode === "output" ? h(OutputPanel) : h(TerminalPanel, { ref: panel })]),
    ]);
  },
}).mount("#app");

export function select(id: string) { terminal.select(id); }
export function failKill() { killFailure = true; }
export function failList(value: boolean) { listFailure = value; }
export function append(value: string) { build.append(value); }
export function appendLine(value: string) { build.appendLine(value); }
export function selectOutput() { output.activeChannelId.value = deploy.id; }
export function send(data: string) { streams.get(terminal.activeId.value!)?.({ type: "data", data }); }
export function error(value: string) { terminal.error.value = value; }
