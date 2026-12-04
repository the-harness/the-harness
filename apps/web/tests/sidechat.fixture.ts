import { ModelProvidersContract } from "@harness/configured-model-providers/contract";
import { RpcClientService } from "@harness/rpc";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { UiTabsService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

function providers() {
  const scope = appScope();
  return scope.run(() => scope.get(RpcClientService).use(ModelProvidersContract));
}

export async function installProvider(baseUrl: string) {
  const { id, revision } = await providers().save({
    id: crypto.randomUUID(),
    name: "Side chat fixture",
    protocol: "openai-completions",
    baseUrl,
    models: [{
      id: "sidechat-fixture", name: "Side chat fixture", contextWindow: 32000,
      maxTokens: 1024, reasoning: false, vision: false,
    }],
  });
  return { id, revision };
}

export async function removeProvider(provider: { id: string; revision: string }) {
  await providers().remove(provider);
}

export function sessionForTab(tabId: string) {
  const descriptor = appScope().get(UiTabsService).get(tabId)?.descriptor;
  if (!(descriptor instanceof ChatTabDescriptor)) throw new Error("Expected a chat tab");
  return descriptor.sessionId;
}
