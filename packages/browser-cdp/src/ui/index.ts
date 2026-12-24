import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { onScopeDispose, readonly, shallowRef, type Ref } from "reactivity";
import {
  BrowserCdpRpcContract,
  BrowserCdpStreamContract,
  type BrowserCdpInputEvent,
  type BrowserCdpScreencastFrame,
  type BrowserCdpTabState,
} from "../contract.ts";

export class UiCdpBrowserService {
  private readonly rpc = inject(RpcClientService).use(BrowserCdpRpcContract);
  private readonly stream = inject(StreamClientService).use(BrowserCdpStreamContract);

  private readonly _tabs = shallowRef<readonly BrowserCdpTabState[]>([]);
  readonly tabs: Readonly<Ref<readonly BrowserCdpTabState[]>> = readonly(this._tabs);

  private readonly abortController = new AbortController();

  constructor() {
    if (typeof window !== "undefined") {
      void this.pumpTabs();
    }
    onScopeDispose(() => {
      this.abortController.abort();
    });
  }

  private async pumpTabs(): Promise<void> {
    while (!this.abortController.signal.aborted) {
      try {
        for await (const nextTabs of this.stream.tabs(undefined, this.abortController.signal)) {
          if (this.abortController.signal.aborted) break;
          this._tabs.value = nextTabs;
        }
      } catch {
        // Reconnect after a short delay while scope remains active.
      }
      if (this.abortController.signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  openTab(
    url?: string,
    viewport?: { readonly width?: number; readonly height?: number; readonly deviceScaleFactor?: number },
  ): Promise<BrowserCdpTabState> {
    return this.rpc.openTab({ url, ...viewport });
  }

  closeTab(sessionId: string): Promise<void> {
    return this.rpc.closeTab({ sessionId });
  }

  navigate(
    sessionId: string,
    url: string,
    viewport?: { readonly width?: number; readonly height?: number; readonly deviceScaleFactor?: number },
  ): Promise<void> {
    return this.rpc.navigate({ sessionId, url, ...viewport });
  }

  goBack(sessionId: string): Promise<void> {
    return this.rpc.goBack({ sessionId });
  }

  goForward(sessionId: string): Promise<void> {
    return this.rpc.goForward({ sessionId });
  }

  reload(sessionId: string): Promise<void> {
    return this.rpc.reload({ sessionId });
  }

  sendInput(sessionId: string, event: BrowserCdpInputEvent): Promise<void> {
    return this.rpc.sendInput({ sessionId, event });
  }

  subscribeFrames(
    sessionId: string,
    signal?: AbortSignal,
  ): AsyncIterable<BrowserCdpScreencastFrame> {
    return this.stream.frames({ sessionId }, signal);
  }
}

export { CdpBrowserTabDescriptor } from "./BrowserTab.ts";
export type { BrowserCdpInputEvent, BrowserCdpScreencastFrame, BrowserCdpTabState };
