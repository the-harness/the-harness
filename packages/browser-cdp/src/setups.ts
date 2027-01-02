import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { BrowserCdpRpcContract, BrowserCdpStreamContract } from "./contract.ts";
import { BrowserCdpService } from "./index.ts";

export const useBrowserCdpHandlers = defineSetup(() => {
  const service = inject(BrowserCdpService);

  inject(RpcServerService).useHandlers(BrowserCdpRpcContract, {
    listTabs: () => service.listTabs(),
    openTab: async ({ url, width, height, deviceScaleFactor }) =>
      (await service.openTab(url, undefined, { width, height, deviceScaleFactor })).toTabState(),
    closeTab: async ({ sessionId }) => {
      await service.closeTab(sessionId);
    },
    navigate: async ({ sessionId, url, width, height, deviceScaleFactor }) => {
      const session = service.getSession(sessionId);
      if (session) {
        if (width && height) {
          await session.setViewport(width, height, deviceScaleFactor);
        }
        await session.navigate(url);
      } else {
        await service.openTab(url, sessionId, { width, height, deviceScaleFactor });
      }
    },
    goBack: async ({ sessionId }) => {
      await service.getSession(sessionId)?.goBack();
    },
    goForward: async ({ sessionId }) => {
      await service.getSession(sessionId)?.goForward();
    },
    reload: ({ sessionId }) => {
      service.getSession(sessionId)?.reload();
    },
    sendInput: async ({ sessionId, event }) => {
      await service.getSession(sessionId)?.dispatchInput(event);
    },
  });

  inject(StreamServerService).useHandlers(BrowserCdpStreamContract, {
    frames: ({ sessionId }, ctx) => {
      const session = service.getSession(sessionId);
      if (!session) {
        throw new Error(`Browser tab "${sessionId}" not found.`);
      }
      return session.subscribeFrames(ctx.signal);
    },
    tabs: (_, ctx) => service.subscribeTabs(ctx.signal),
  });
});
