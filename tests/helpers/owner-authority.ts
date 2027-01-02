import type { HarnessModules } from "./harness-modules.ts";

type AccessModule = typeof import("../../packages/access/src/index.ts");

export async function loadOwnerAuthority(
  modules: HarnessModules,
): Promise<import("../../packages/access/src/index.ts").AccessAuthority> {
  const access = await modules.load<AccessModule>("/packages/access/src/index.ts");
  return access.AccessAuthority.full(access.OwnerAccessPrincipal.create());
}
