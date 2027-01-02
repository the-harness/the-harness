import type { Server } from "node:http";
import { networkInterfaces } from "node:os";
import { AllAccessCapabilities, useAccessGuard, type AccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { ShareAccessPrincipal } from "@harness/share";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ExtensibleVariants } from "@harness/variants";
import { onScopeDispose, shallowRef } from "reactivity";
import { ShareHostStateSyncContract } from "./contract.ts";

const canManageShareHost: AccessGuard = (a) =>
  !ExtensibleVariants.isFallback(a.authority.principal) &&
  !(a.authority.principal instanceof ShareAccessPrincipal) &&
  a.can(AllAccessCapabilities.create());

function isPrivateLanIpv4(address: string): boolean {
  if (address.startsWith("192.168.") || address.startsWith("10.")) return true;
  if (!address.startsWith("172.")) return false;
  const second = Number(address.split(".")[1]);
  return second >= 16 && second <= 31;
}

function resolveLanOrigin(httpServer: Server): string | undefined {
  const address = httpServer.address();
  if (!address || typeof address === "string") return undefined;
  const isWildcard = address.address === "0.0.0.0" || address.address === "::";
  const isLoopback =
    address.address === "127.0.0.1" || address.address === "::1" || address.address === "localhost";
  if (!isWildcard && isLoopback) return undefined;
  if (!isWildcard) return `http://${address.address}:${address.port}`;

  const ips: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) ips.push(entry.address);
    }
  }
  ips.sort((a, b) => Number(isPrivateLanIpv4(b)) - Number(isPrivateLanIpv4(a)));
  return ips[0] ? `http://${ips[0]}:${address.port}` : undefined;
}

export const useShareHostStateSyncHandlers = defineSetup((httpServer: Server) => {
  const lanOrigin = shallowRef<string | undefined>(resolveLanOrigin(httpServer));
  const update = () => {
    lanOrigin.value = resolveLanOrigin(httpServer);
  };
  httpServer.on("listening", update);
  httpServer.on("close", update);
  onScopeDispose(() => {
    httpServer.off("listening", update);
    httpServer.off("close", update);
  });

  useAccessGuard(ShareHostStateSyncContract.endpoints.lanOrigin.readRoute, canManageShareHost);
  const host = new SyncedValueHost(lanOrigin);
  inject(StateSyncServerService).useHandlers(ShareHostStateSyncContract, {
    lanOrigin: () => host,
  });
});
