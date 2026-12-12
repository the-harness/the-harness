import { defineSetup, inject } from "@harness/di";
import { watch } from "reactivity";
import { AgentLoop } from "./agentLoop.ts";

export const useAgentLoop = defineSetup(() => {
  const loop = inject(AgentLoop);
  watch(
    () => !loop.isRunning.value && loop.shouldSend(),
    (ready) => {
      if (ready) {
        void loop.run().catch(() => {});
      }
    },
    { immediate: true },
  );
});
