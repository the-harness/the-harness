import type { ScmProvider } from "./index.ts";

export function scmProviderLabel(provider: ScmProvider): string {
  return provider.activeRepositoryName ||
    provider.rootPath?.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || provider.label;
}
