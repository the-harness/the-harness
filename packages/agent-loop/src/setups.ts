import { defineSetup, inject, optionalInject } from "@harness/di";
import { SessionRuntime } from "@harness/session-runtime";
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

// Keeps the session runtime mounted while a run is in progress.
export const useAgentLoopKeepAlive = defineSetup(() => {
  const loop = inject(AgentLoop);
  optionalInject(SessionRuntime)?.useKeepAlive(() => loop.isRunning.value);
});
