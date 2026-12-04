import type { GatewayPeer } from "@harness/gateway";

export function authorizeGatewayRequest(peer: GatewayPeer, route: string): boolean {
  return (
    peer.role === "owner" ||
    (!route.startsWith("plugins.") &&
      !route.startsWith("npmPlugins.") &&
      !route.startsWith("state-sync:") &&
      !route.startsWith("modelFavorites.") &&
      !route.startsWith("modelProviders.") &&
      !route.startsWith("terminal.") &&
      route !== "extHost.importLegacySecrets")
  );
}

export function authorizeGatewayStream(peer: GatewayPeer, path: string): boolean {
  return peer.role === "owner" || path !== "/stream/terminal.events";
}
