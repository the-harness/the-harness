import * as access from "../../packages/access/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import type { HarnessModules } from "./harness-modules.ts";

export function ownerMeta(): transport.TransportMeta {
  return new transport.TransportMeta().set(
    access.transportAuthorityField,
    access.AccessAuthority.full(access.OwnerAccessPrincipal.create()),
  );
}

// TransportMeta values live in per-module-graph registries, so tests still using createHarnessModules()
// must construct the meta from the graph that runs the server.
export async function createOwnerMeta(
  source: HarnessModules | HarnessModules["load"],
): Promise<transport.TransportMeta> {
  const load = typeof source === "function" ? source : source.load.bind(source);
  const [accessMod, transportMod] = await Promise.all([
    load<typeof import("../../packages/access/src/index.ts")>("/packages/access/src/index.ts"),
    load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
  ]);
  return new transportMod.TransportMeta().set(
    accessMod.transportAuthorityField,
    accessMod.AccessAuthority.full(accessMod.OwnerAccessPrincipal.create()),
  );
}
