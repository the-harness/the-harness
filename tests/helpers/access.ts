import type { HarnessModules } from "./harness-modules.ts";

// TransportMeta values live in per-module-graph registries, so the meta must come from the graph that runs the server.
export async function createOwnerMeta(
  source: HarnessModules | HarnessModules["load"],
): Promise<import("../../packages/transport/src/index.ts").TransportMeta> {
  const load = typeof source === "function" ? source : source.load.bind(source);
  const [access, transport] = await Promise.all([
    load<typeof import("../../packages/access/src/index.ts")>("/packages/access/src/index.ts"),
    load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
  ]);
  return new transport.TransportMeta().set(
    access.transportAuthorityField,
    access.AccessAuthority.full(access.OwnerAccessPrincipal.create()),
  );
}
