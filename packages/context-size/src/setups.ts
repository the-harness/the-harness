import { AgentLoop } from "@harness/agent-loop";
import { defineSetup, inject } from "@harness/di";
import { MeasuredOutputField } from "./index.ts";

export const useContextSize = defineSetup(() => {
  inject(AgentLoop).hooks.handleOutput.use(({ response }, next) => {
    const outputTokens = response.usage?.outputTokens;
    if (outputTokens !== undefined) {
      response.message.meta.set(MeasuredOutputField, outputTokens);
    }
    return next();
  });
});
