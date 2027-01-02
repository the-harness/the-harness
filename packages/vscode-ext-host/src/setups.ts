import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { StateSyncServerService } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { encodeResourceRoute, ServerTransport } from "@harness/transport";
import { effectScope, onScopeDispose } from "reactivity";
import { createMainThreadLanguageModels } from "./main-thread/language-models.ts";
import { useExtensionSecrets } from "./node/secrets.ts";
import {
  type ExtHostMainCallEvent,
  type ExtHostMainNotifyBatchEvent,
  ExtHostRpcContract,
  ExtHostStateSyncContract,
  ExtHostStreamContract,
} from "./rpc.ts";
import { ExtensionHostService } from "./service.ts";
import { decodeExtHostError } from "./wire-error.ts";

const subscribedHostsByService = new WeakMap<ExtensionHostService, Map<string, AbortSignal>>();

function getSubscribedHosts(host: ExtensionHostService): Map<string, AbortSignal> {
  let map = subscribedHostsByService.get(host);
  if (!map) {
    map = new Map();
    subscribedHostsByService.set(host, map);
  }
  return map;
}

export const useExtHostStateSyncHandlers = defineSetup(() => {
  const host = inject(ExtensionHostService);
  useAccessGuard(ExtHostStateSyncContract.endpoints.contributionsVersion.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(ExtHostStateSyncContract, {
    contributionsVersion: () => host.contributionsVersion,
  });
});

export const useExtHostLanguageModels = defineSetup(() => {
  const host = inject(ExtensionHostService);
  const providers = inject(ModelProviderManager);
  const models = createMainThreadLanguageModels(providers, providers, host);
  const stopRouter = host.registerMainThreadRouter(async (sessionId, method, args) => {
    return models.handle(sessionId, method, args);
  });
  host.hooks.sessionStopped.use((sessionId, next) => {
    void models.clearSession(sessionId, true).catch(console.error);
    return next();
  });
  onScopeDispose(() => {
    stopRouter();
    void models.dispose().catch(console.error);
  });
});

const EXTENSION_ASSET_MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
};

export const useExtHostRpcHandlers = defineSetup(() => {
  const host = inject(ExtensionHostService);
  const serverTransport = inject(ServerTransport);
  const subscribedHosts = getSubscribedHosts(host);
  const importLegacySecrets = useExtensionSecrets(host);
  useAccessGuard(
    [
      encodeResourceRoute("extHost.contributions"),
      encodeResourceRoute("extHost.asset"),
      ExtHostRpcContract.endpoints.getContributions.route,
    ],
    () => true,
  );
  serverTransport.useResource("extHost.contributions", async (input) => {
    const contributions = await host.getContributions({ lazyAssets: true });
    const revision = host.getContributionRevision();
    return {
      body: JSON.stringify(contributions),
      contentType: "application/json; charset=utf-8",
      etag: `"${revision}"`,
      immutable: Boolean(input && input === revision),
    };
  });
  serverTransport.useResource("extHost.asset", async (input) => {
    if (!input) return undefined;
    let parsed: { ext?: unknown; path?: unknown; rev?: unknown };
    try {
      parsed = JSON.parse(input) as { ext?: unknown; path?: unknown; rev?: unknown };
    } catch {
      return undefined;
    }
    if (typeof parsed.ext !== "string" || typeof parsed.path !== "string") return undefined;
    const extensionPath = await host.getExtensionPath(parsed.ext);
    if (!extensionPath) return undefined;
    const rootReal = await realpath(extensionPath).catch(() => undefined);
    if (!rootReal) return undefined;
    const candidate = resolve(rootReal, parsed.path);
    const targetReal = await realpath(candidate).catch(() => undefined);
    if (!targetReal) return undefined;
    const rel = relative(rootReal, targetReal);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
    const contentType = EXTENSION_ASSET_MIME_TYPES[extname(targetReal).toLowerCase()];
    if (!contentType) return undefined;
    const [info, bytes] = await Promise.all([stat(targetReal), readFile(targetReal)]);
    if (!info.isFile()) return undefined;
    const revision = host.getContributionRevision();
    return {
      body: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      contentType,
      etag: `"${revision}:${Math.trunc(info.mtimeMs)}:${info.size}"`,
      immutable: Boolean(typeof parsed.rev === "string" && parsed.rev === revision),
    };
  });
  inject(RpcServerService).useHandlers(ExtHostRpcContract, {
    scanExtensions: (input) => host.scanExtensions(input.extensionsDir),
    removeContentExtension: (input) => host.removeContentExtension(input.extensionId),
    removeExtension: (input) => host.removeExtension(input.extensionId),
    getContributions: () => host.getContributions(),
    startSession: (input) => {
      const signal = subscribedHosts.get(input.sessionId);
      if (!signal) throw new Error("Extension host must subscribe to events before starting");
      return host.startSession(input.sessionId, input.workspaceRoots, input.initialState, signal);
    },
    stopSession: (input) => host.stopSession(input.sessionId),
    activateByEvent: (input) => host.activateByEvent(input.sessionId, input.event),
    executeCommand: (input, ctx) =>
      host.executeCommandWithSignal(input.sessionId, input.command, input.args ?? [], ctx.signal),
    syncMcpProvider: (input) => host.syncMcpProvider(input.sessionId, input.providerId),
    dropMcpProvider: (input) => host.dropMcpProvider(input.sessionId, input.providerId),
    importLegacySecrets,
    resolveMainCall: (input) =>
      host.resolveMainCall(
        input.requestId,
        input.result,
        input.error === undefined
          ? undefined
          : decodeExtHostError({ ...input, error: input.error }),
      ),
  });
});

export const useExtHostStreamHandlers = defineSetup(() => {
  const host = inject(ExtensionHostService);
  const subscribedHosts = getSubscribedHosts(host);
  inject(StreamServerService).useHandlers(ExtHostStreamContract, {
    events: async function* (input, ctx) {
      if (ctx.signal?.aborted) return;
      const { sessionId } = input;
      if (subscribedHosts.has(sessionId)) {
        throw new Error("Extension host already has an event stream");
      }
      const lifetime = new AbortController();
      subscribedHosts.set(sessionId, lifetime.signal);
      const queue: (ExtHostMainCallEvent | ExtHostMainNotifyBatchEvent)[] = [];
      let wake: (() => void) | undefined;
      let stopped = false;
      const unsubscribeCall = host.onMainThreadCall(async (target, method, args, requestId) => {
        if (target === sessionId) {
          queue.push({ sessionId, requestId, method, args });
          wake?.();
        }
      });
      const unsubscribeNotify = host.onMainThreadNotify((target, batch) => {
        if (target === sessionId && batch.length) {
          queue.push({ sessionId, batch });
          wake?.();
        }
      });
      const unsubscribe = () => {
        unsubscribeCall();
        unsubscribeNotify();
      };
      const hooks = effectScope();
      hooks.run(() => {
        host.hooks.sessionStopped.use((target, next) => {
          if (target === sessionId) {
            stopped = true;
            lifetime.abort();
            wake?.();
          }
          return next();
        });
      });
      const onAbort = () => {
        lifetime.abort();
        wake?.();
      };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        yield { ready: true };
        while (!ctx.signal?.aborted && !stopped) {
          if (queue.length) yield queue.shift()!;
          else {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        }
      } finally {
        ctx.signal?.removeEventListener("abort", onAbort);
        unsubscribe();
        hooks.stop();
        lifetime.abort();
        try {
          await host.stopSession(sessionId);
        } finally {
          subscribedHosts.delete(sessionId);
        }
      }
    },
  });
});
