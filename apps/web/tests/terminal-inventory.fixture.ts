import { Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TransportClient, type TransportCallOptions } from "@harness/transport";
import { provideScope } from "@harness/ui-di";
import { TerminalPanel, UiTerminalService, type TerminalTab } from "@harness/terminal/ui";
import type { TerminalInfo } from "@harness/terminal";
import { createApp, h, shallowRef } from "vue";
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
let streamStarts = 0;
let activeStreams = 0;
let writes = 0;
class InventoryTransport extends TransportClient {
  async call(route: string, options?: TransportCallOptions) {
    const input = typeof options?.body === "string" ? JSON.parse(options.body) : {};
    if (route === "rpc:terminal.list") {
      if (!holdReads) return JSON.stringify(inventory);
      const read = Promise.withResolvers<string>();
      reads.push(read);
      return read.promise;
    }
    if (route === "rpc:terminal.create" || route === "rpc:terminal.ensureDefault") {
      created = terminalInfo(input.title ?? "Created");
      inventory.push(created);
      return creation ? creation.promise : JSON.stringify(created);
    }
    if (route === "rpc:terminal.kill") {
      const index = inventory.findIndex((item) => item.id === input.id);
      if (index !== -1) inventory.splice(index, 1);
      return "true";
    }
    if (route === "rpc:terminal.write") { writes += 1; return "true"; }
  }
  async *stream(_route: string, options?: TransportCallOptions) {
    streamStarts += 1;
    const { id } = JSON.parse(options!.body as string);
    const info = inventory.find((item) => item.id === id);
    if (!info) { yield JSON.stringify({ type: "missing" }); return; }
    activeStreams += 1;
    try {
      yield JSON.stringify({ type: "snapshot", info, data: "Terminal ready\r\n" });
      if (!options?.signal?.aborted) {
        await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      }
    } finally { activeStreams -= 1; }
  }
}

const scope = Scope.createRoot();
scope.provide(TransportClient, InventoryTransport);
scope.provideAll([RpcClientService, StreamClientService, UiTerminalService]);
await scope.ready();
const terminal = scope.get(UiTerminalService);
const panel = shallowRef<InstanceType<typeof TerminalPanel>>();
createApp({
  setup() {
    provideScope(scope);
    return () => h("div", { style: "height:100vh" }, [h(TerminalPanel, { ref: panel })]);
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

let retired: UiTerminalService | undefined;
export function selectExisting() { scope.get(UiTerminalService).select("Existing"); }
export async function replaceTerminal() {
  retired = scope.get(UiTerminalService);
  scope.provide(UiTerminalService, class extends UiTerminalService {});
  await scope.ready();
}
export function currentState() {
  const current = scope.get(UiTerminalService);
  return { active: current.activeId.value, ids: current.terminals.map((item) => item.id), retired: retired?.terminals.map((item) => item.id) };
}

export function createFromPanel() { return panel.value?.createTerminal(); }

export function holdPanelCreate() {
  creation = Promise.withResolvers<string>();
  void panel.value?.createTerminal();
}
export async function explicitSecond() {
  const held = creation;
  creation = undefined;
  await scope.get(UiTerminalService).create({ title: "Second" });
  creation = held;
}
export function releaseFirst() { creation!.resolve(JSON.stringify(terminalInfo("Created"))); }
export function connectionCounts() { return { streamStarts, activeStreams, writes }; }
export function defaultHeld() {
  terminal.terminals.splice(0);
  creation = Promise.withResolvers<string>();
  void terminal.ensureDefaultTerminal();
}

let directSubscriptionsEnded = 0;
let observerErrors = 0;
const callerLifetime = new AbortController();
export async function startIdleSubscriptions() {
  const peer = scope.createChild();
  peer.provide(UiTerminalService);
  await peer.ready();
  const owner = scope.get(UiTerminalService);
  for (const signal of [undefined, callerLifetime.signal]) {
    void (async () => {
      try { for await (const _event of owner.events("Existing", signal)) {} }
      catch {}
      finally { directSubscriptionsEnded += 1; }
    })();
  }
  owner.observe("Existing", {
    onData() {}, onExit() {},
    onError() { observerErrors += 1; },
  });
}
export function idleSubscriptionState() {
  return { directSubscriptionsEnded, observerErrors, callerAborted: callerLifetime.signal.aborted };
}
