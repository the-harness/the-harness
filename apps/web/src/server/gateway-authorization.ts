import type { GatewayPeer } from "@harness/gateway";

const OBSERVER_BLOCKED_ROUTES: ReadonlySet<string> = new Set([
  "extHost.importLegacySecrets",
  "fs.write",
  "fs.writeStream",
  "fs.mkdir",
  "fs.rename",
  "fs.delete",
  "executor-host.createDirectory",
  "file-picker.createDirectory",
  "workspaceBrowse.setSessionRoots",
  "gateway.connectHarness",
]);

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
      !OBSERVER_BLOCKED_ROUTES.has(name))
  );
}

export function authorizeGatewayStream(peer: GatewayPeer, route: string): boolean {
  return (
    peer.role === "owner" ||
    (route !== "stream:terminal.events" && route !== "/stream/terminal.events")
  );
}
