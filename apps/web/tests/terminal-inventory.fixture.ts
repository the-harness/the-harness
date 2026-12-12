import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { TerminalPanel, UiTerminalService, type TerminalTab } from "@harness/terminal/ui";
import type { TerminalInfo } from "@harness/terminal";
import { createApp, h } from "vue";
import "virtual:uno.css";
import "../src/style.css";

function terminalInfo(title: string): TerminalInfo {
  return { id: title, title, cwd: "/workspace", pid: 1, cols: 80, rows: 24, exited: false, exitCode: null, createdAt: 0, isInteractedWith: false };
}

const inventory = [terminalInfo("Existing")];
const reads: Array<PromiseWithResolvers<string>> = [];
let holdReads = false;
let creation: PromiseWithResolvers<string> | undefined;
let created: TerminalTab | undefined;
class InventoryTransport extends TransportClient {
  async call(route: string, options?: TransportCallOptions) {
    const input = typeof options?.body === "string" ? JSON.parse(options.body) : {};
    if (route === "rpc:terminal.list") {
      if (!holdReads) return JSON.stringify(inventory);
      const read = Promise.withResolvers<string>();
      reads.push(read);
      return read.promise;
    }
    if (route === "rpc:terminal.create") {
      created = terminalInfo("Created");
      inventory.push(created);
      return creation ? creation.promise : JSON.stringify(created);
    }
    if (route === "rpc:terminal.kill") {
      const index = inventory.findIndex((item) => item.id === input.id);
      if (index !== -1) inventory.splice(index, 1);
      return "true";
    }
    if (route === "rpc:terminal.write") return "true";
  }
  async *stream(_route: string, options?: TransportCallOptions) {
    const { id } = JSON.parse(options!.body as string);
    const info = inventory.find((item) => item.id === id);
    if (!info) { yield JSON.stringify({ type: "missing" }); return; }
    yield JSON.stringify({ type: "snapshot", info, data: "Terminal ready\r\n" });
    await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
  }
}

const scope = Scope.createRoot();
scope.provide(TransportClient, InventoryTransport);
scope.provideAll([RpcClientService, StreamClientService, UiTerminalService]);
await scope.ready();
const terminal = scope.get(UiTerminalService);
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: "height:100vh" }, [h(TerminalPanel)]);
  },
}).mount("#app");

export function refreshHeld() { holdReads = true; void terminal.refresh(); }
export function readCount() { return reads.length; }
export function publishInventory(titles: string[]) { inventory.splice(0, inventory.length, ...titles.map(terminalInfo)); }
export function releaseRead(index: number, titles: string[]) {
  holdReads = false;
  reads[index]!.resolve(JSON.stringify(titles.map(terminalInfo)));
}
export function createHeld() { creation = Promise.withResolvers<string>(); void terminal.create(); }
export function createNow() { return terminal.create(); }
export function refreshNow() { return terminal.refresh(); }
export function releaseCreate() { creation!.resolve(JSON.stringify(created)); }
export function killExisting() { return terminal.kill("Existing"); }
export function exitExisting() {
  inventory[0] = { ...inventory[0]!, exited: true, exitCode: 7 };
  terminal.markExited("Existing", 7);
}
