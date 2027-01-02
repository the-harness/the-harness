import { ProviderManagerContract } from "@harness/provider-manager/contract";
import { RpcClientService } from "@harness/rpc";
import { appScope } from "./app-scope.ts";

function providers() {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ProviderManagerContract));
}

export async function installProvider(baseUrl: string) {
  const { id, revision } = await providers().save({
    id: crypto.randomUUID(),
    type: "openai-completions",
    name: "Codex startup replay",
    config: {
      protocol: "openai-completions",
      baseUrl,
      models: [{
        id: "codex-startup-replay", name: "Codex startup replay", contextWindow: 32000,
        maxTokens: 1024, reasoning: false, vision: false,
      }],
    },
  });
  return { id, revision };
}

export async function removeProvider(provider: { id: string; revision: string }) {
  await providers().remove(provider);
}
