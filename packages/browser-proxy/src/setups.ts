import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import {
  BrowserProxyRpcContract,
  BrowserUiBridgeRpcContract,
  BrowserUiBridgeStreamContract,
  normalizeBrowserAddress,
} from "./contract.ts";
import { BrowserProxyService } from "./index.ts";
import { BrowserUiBridgeService } from "./ui-bridge.ts";

export const useBrowserProxyRpcHandlers = defineSetup(() => {
  const proxy = inject(BrowserProxyService);
  const { endpoints } = BrowserProxyRpcContract;
  inject(RpcServerService).useHandlers(BrowserProxyRpcContract, {
    port: () => proxy.port.value,
    sessionInfo: () => ({ port: proxy.port.value, sessionNonce: proxy.getSessionNonce() }),
    consumeFrameToken: (input) => {
      const { token, origin } = endpoints.consumeFrameToken.input.parse(input);
      return proxy.consumeFrameToken(token, origin);
    },
    encodeUrl: (input) => {
      const { url } = endpoints.encodeUrl.input.parse(input);
      const targetUrl = normalizeBrowserAddress(url);
      const proxyUrl = proxy.toProxyUrl(targetUrl);
      return { targetUrl, proxyUrl, proxyOrigin: new URL(proxyUrl).origin };
    },
    decodeUrl: (input) => {
      const { url } = endpoints.decodeUrl.input.parse(input);
      return { targetUrl: proxy.fromProxyUrl(url) };
    },
    getDownloads: () => [...proxy.downloads.value],
    clearDownloads: () => {
      proxy.clearDownloads();
    },
  });
});

export const useBrowserUiBridgeHandlers = defineSetup(() => {
  const bridge = inject(BrowserUiBridgeService);
  const { endpoints } = BrowserUiBridgeRpcContract;

  inject(RpcServerService).useHandlers(BrowserUiBridgeRpcContract, {
    registerHostOrigin: (input) => {
      const { origin } = endpoints.registerHostOrigin.input.parse(input);
      bridge.registerHostOrigin(origin);
    },
    updateClientState: (input) => {
      const parsed = endpoints.updateClientState.input.parse(input);
      bridge.updateClientState(parsed);
    },
    registerSession: (input) => {
      const parsed = endpoints.registerSession.input.parse(input);
      bridge.registerSession(parsed);
    },
    unregisterSession: (input) => {
      const { sessionId, clientId } = endpoints.unregisterSession.input.parse(input);
      bridge.unregisterSession(sessionId, clientId);
    },
    updateSessionState: (input) => {
      const parsed = endpoints.updateSessionState.input.parse(input);
      bridge.updateSessionState(parsed);
    },
    reportCommandResult: (input) => {
      const parsed = endpoints.reportCommandResult.input.parse(input);
      bridge.reportCommandResult(parsed);
    },
  });

  inject(StreamServerService).useHandlers(BrowserUiBridgeStreamContract, {
    commands: (input, ctx) => bridge.connectCommandStream(ctx.signal, input?.clientId),
  });
});
