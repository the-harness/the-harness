import type { GatewayPeer } from "@harness/gateway";

export function authorizeGatewayRequest(peer: GatewayPeer, route: string): boolean {
  const name = route.replace(/^rpc:/, "");
  return (
    peer.role === "owner" ||
    (!name.startsWith("extensions.") &&
      !name.startsWith("npmExtensions.") &&
      !name.startsWith("state-sync:") &&
      !name.startsWith("modelFavorites.") &&
      !name.startsWith("modelProviders.") &&
      !name.startsWith("terminal.") &&
      name !== "extHost.importLegacySecrets")
  );
}

export function authorizeGatewayStream(peer: GatewayPeer, route: string): boolean {
  return (
    peer.role === "owner" ||
    (route !== "stream:terminal.events" && route !== "/stream/terminal.events")
  );
}
