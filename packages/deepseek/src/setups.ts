import { defineSetup, inject, type Scope } from "@harness/di";
import { ModelProviderManager } from "@harness/model-provider";
import { ConfiguredModelSchema } from "@harness/provider-manager/contract";
import { ProviderManagerService } from "@harness/provider-manager";
import { onScopeDispose, watch } from "reactivity";
import { z } from "zod";
import { createDeepSeekProviderScope, type DeepSeekProviderOptions } from "./index.ts";

export const useDeepSeekProvider = defineSetup((options: DeepSeekProviderOptions = {}) => {
  const scope = createDeepSeekProviderScope(inject(ModelProviderManager), options);
  onScopeDispose(() => scope.dispose());
});

const DeepSeekConfigSchema = z.object({
  apiKey: z.string().trim().min(1, "Enter a DeepSeek API key."),
  baseUrl: z.string().trim().url().optional(),
  models: z.array(ConfiguredModelSchema).optional(),
});

export const useDeepSeekModelProviderDefinition = defineSetup(() => {
  const manager = inject(ModelProviderManager);
  inject(ProviderManagerService).use({
    type: "deepseek",
    name: "DeepSeek",
    schema: DeepSeekConfigSchema,
    setup(config, id) {
      let scope: Scope | undefined;
      watch(
        config,
        (next) => {
          scope?.dispose();
          scope = createDeepSeekProviderScope(manager, {
            id,
            apiKey: next.apiKey,
            baseUrl: next.baseUrl || undefined,
          });
        },
        { immediate: true },
      );
      onScopeDispose(() => scope?.dispose());
    },
  });
});
