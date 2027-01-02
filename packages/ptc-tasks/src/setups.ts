import { defineSetup, useServices } from "@harness/di";
import { PtcTasksService } from "./index.ts";

export { usePtcTasksNamespace } from "./ptc.ts";

export const usePtcTasksServices = defineSetup(() => {
  useServices([PtcTasksService]);
});
