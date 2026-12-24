import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";
import { createExtensionHostFixture } from "../helpers/extension-host.ts";

it.each(["already-stopping", "stop-during-sync", "live-error", "crash", "error-during-stop"])(
  "extension scan respects exact host ownership: %s",
  async (scenario) => {
    const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
    mkdirSync(artifacts, { recursive: true });
    const root = mkdtempSync(join(artifacts, "scan-stop-race-"));
    const extensions = join(root, "extensions");
    mkdirSync(join(extensions, "late"), { recursive: true });
    writeFileSync(join(extensions, "late/package.json"), JSON.stringify({ publisher: "audit", name: "late", version: "1.0.0" }));
    const workerPath = join(root, "worker.cjs");
    writeFileSync(workerPath, `
let options = {}, manifests = [], sequence = 10000;
const callbacks = new Map();
const respond = (request, error) => process.send({ type: 'response', id: request.id, ...(error ? { error } : { result: true }) });
const notify = (event, callback) => {
  const id = ++sequence;
  callbacks.set(id, callback);
  process.send({ type: 'request', id, method: event, args: [] });
};
process.on('message', request => {
  if (request.type === 'response') {
    const callback = callbacks.get(request.id);
    callbacks.delete(request.id);
    callback?.(request);
    return;
  }
  if (request.type !== 'request') return;
  if (request.method === 'init') {
    options = request.args[1];
    manifests = request.args[2];
  } else if (request.method === 'syncExtensions') {
    manifests = request.args[0];
    if (options.mode === 'crash') { process.exit(7); return; }
    if (options.mode === 'live-error') { respond(request, 'fixture live sync failed'); return; }
    if (options.mode === 'hold-sync') {
      notify('fixture.sync', reply => respond(request, reply.error));
      return;
    }
  } else if (request.method === 'shutdown' && options.holdShutdown) {
    notify('fixture.shutdown', () => respond(request));
    return;
  } else if (request.method === 'executeCommand') {
    process.send({ type: 'response', id: request.id, result: manifests.map(item => item.id) });
    return;
  }
  respond(request);
});
`);
    const fixture = await createExtensionHostFixture();
    const di = await fixture.modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts");
    const { ExtensionHostService } = await fixture.modules.load<typeof import("../../packages/vscode-ext-host/src/index.ts")>("/packages/vscode-ext-host/src/index.ts");
    const scope = fixture.scope.createChild({ id: "controlled-hosts" });
    scope.provide(di.createDescriptor(ExtensionHostService, { workerPath }));
    const host = scope.get(ExtensionHostService);
    const sync = Promise.withResolvers<string>();
    const shutdown = Promise.withResolvers<string>();
    let oldSyncCalls = 0;
    let shutdownRequestId: string | undefined;
    const release = host.onMainThreadCall((session, method, _args, requestId) => {
      if (session === "old" && method === "fixture.sync") {
        oldSyncCalls++;
        sync.resolve(requestId);
      } else if (session === "old" && method === "fixture.shutdown") {
        shutdownRequestId = requestId;
        shutdown.resolve(requestId);
      } else host.resolveMainCall(requestId);
    });
    let stop: Promise<void> | undefined;
    try {
      await host.startSession("old", [root], {
        mode: scenario === "live-error" ? "live-error" : scenario === "crash" ? "crash" : "hold-sync",
        holdShutdown: scenario === "already-stopping" || scenario === "error-during-stop",
      });
      await host.startSession("live", [root]);
      if (scenario === "already-stopping") {
        stop = host.stopSession("old");
        const shutdownRequest = await shutdown.promise;
        await expect(host.scanExtensions(extensions)).resolves.toHaveLength(1);
        expect(oldSyncCalls).toBe(0);
        host.resolveMainCall(shutdownRequest);
        await stop;
      } else if (scenario === "stop-during-sync") {
        const scan = host.scanExtensions(extensions);
        void scan.catch(() => undefined);
        await sync.promise;
        await host.stopSession("old");
        await expect(scan).resolves.toHaveLength(1);
      } else if (scenario === "error-during-stop") {
        const scan = host.scanExtensions(extensions);
        const failed = expect(scan).rejects.toThrow("fixture sync failed while stopping");
        const syncRequest = await sync.promise;
        stop = host.stopSession("old");
        const shutdownRequest = await shutdown.promise;
        host.resolveMainCall(syncRequest, undefined, new Error("fixture sync failed while stopping"));
        await failed;
        host.resolveMainCall(shutdownRequest);
        await stop;
      } else {
        await expect(host.scanExtensions(extensions)).rejects.toThrow(
          scenario === "crash" ? "Extension host stopped" : "fixture live sync failed",
        );
      }
      expect(await host.executeCommand("live", "audit.ids")).toEqual(["audit.late"]);
      if (scenario !== "live-error") {
        await expect(host.executeCommand("old", "audit.ids")).rejects.toThrow("Extension host not started");
        expect(await host.scanExtensions(extensions)).toHaveLength(1);
        await expect(host.executeCommand("old", "audit.ids")).rejects.toThrow("Extension host not started");
      }
    } finally {
      if (shutdownRequestId) host.resolveMainCall(shutdownRequestId);
      await Promise.all([host.stopSession("old"), host.stopSession("live"), stop]);
      release();
      scope.dispose();
      await fixture.dispose();
    }
  },
  20_000,
);

it("scans new extensions into a real live worker while its peer deactivates", async () => {
  const artifacts = fileURLToPath(new URL("../../temp/artifacts/", import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const root = mkdtempSync(join(artifacts, "real-scan-stop-"));
  const extensions = join(root, "extensions");
  const owner = join(extensions, "owner");
  mkdirSync(owner, { recursive: true });
  writeFileSync(join(owner, "package.json"), JSON.stringify({ publisher: "audit", name: "owner", version: "1.0.0", main: "extension.cjs", activationEvents: ["onCommand:audit.ids"] }));
  writeFileSync(join(owner, "extension.cjs"), `
const vscode = require('vscode');
exports.activate = context => context.subscriptions.push(vscode.commands.registerCommand('audit.ids', () => vscode.extensions.all.map(item => item.id).sort()));
exports.deactivate = () => vscode.commands.executeCommand('audit.shutdownGate');
`);
  const fixture = await createExtensionHostFixture();
  const host = fixture.service;
  const gate = Promise.withResolvers<string>();
  const release = host.onMainThreadCall((session, method, args, requestId) => {
    if (session === "old" && method === "commands.execute" && args[0] === "audit.shutdownGate")
      gate.resolve(requestId);
    else host.resolveMainCall(requestId);
  });
  try {
    await host.scanExtensions(extensions);
    await host.startSession("old", [root]);
    await host.startSession("live", [root]);
    expect(await host.executeCommand("old", "audit.ids")).toEqual(["audit.owner"]);
    expect(await host.executeCommand("live", "audit.ids")).toEqual(["audit.owner"]);
    const stop = host.stopSession("old");
    const requestId = await gate.promise;
    mkdirSync(join(extensions, "late"));
    writeFileSync(join(extensions, "late/package.json"), JSON.stringify({ publisher: "audit", name: "late", version: "1.0.0" }));
    expect(await host.scanExtensions(extensions)).toHaveLength(2);
    expect(await host.executeCommand("live", "audit.ids")).toEqual(["audit.late", "audit.owner"]);
    host.resolveMainCall(requestId);
    await stop;
    await expect(host.executeCommand("old", "audit.ids")).rejects.toThrow("Extension host not started");
    expect(await host.scanExtensions(extensions)).toHaveLength(2);
    await expect(host.executeCommand("old", "audit.ids")).rejects.toThrow("Extension host not started");
  } finally {
    await fixture.dispose("old", "live");
    release();
  }
}, 20_000);
