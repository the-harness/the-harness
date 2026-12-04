import type { ExtHostBridge } from "./bridge.ts";
import { Disposable, Uri } from "./types.ts";

interface UriHandler {
  // An extension receives URIs addressed to its extension ID.
  handleUri(uri: Uri): void | null | PromiseLike<void | null | undefined>;
}

export function createUriHandlerApi(bridge: ExtHostBridge, uriScheme: () => string) {
  const handlers = new Map<string, UriHandler>();

  bridge.commandHandlers.set("__uri.dispatch", async (raw) => {
    const uri = Uri.from(raw as Parameters<typeof Uri.from>[0]);
    if (uri.scheme.toLowerCase() !== uriScheme().toLowerCase() || !uri.authority) return false;
    const target = uri.authority.toLowerCase();
    const signal = bridge.getRequestSignal?.();
    if (!handlers.has(target)) await bridge.activateByEvent?.(`onUri:${target}`);
    const handler = handlers.get(target);
    if (!handler || signal?.aborted) return false;
    await handler.handleUri(uri);
    return true;
  });

  return {
    registerUriHandler(handler: UriHandler): Disposable {
      const owner = bridge.getExtensionId?.()?.toLowerCase();
      if (!owner) throw new Error("A URI handler must be registered by an extension");
      if (handlers.has(owner)) throw new Error(`URI handler already registered for ${owner}`);
      handlers.set(owner, handler);
      return new Disposable(() => handlers.delete(owner));
    },
  };
}
