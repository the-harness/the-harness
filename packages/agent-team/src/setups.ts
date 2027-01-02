import { defineSetup, useServices } from "@harness/di";
import { AgentTeamService } from "./index.ts";

export { useAgentTeamNamespace } from "./ptc.ts";

export const useAgentTeamServices = defineSetup(() => {
  useServices([AgentTeamService]);
});
