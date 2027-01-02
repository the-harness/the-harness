import { defineSetup, inject } from "@harness/di";
import { ModelInput } from "@harness/model-input";
import { ThePromptService } from "./prompt.ts";

export const useThePromptPrepareMessagesHook = defineSetup(() => {
  const prompt = inject(ThePromptService);
  inject(ModelInput).hooks.build.use((history, next) =>
    prompt.onPrepareMessages(history, next),
  );
});
