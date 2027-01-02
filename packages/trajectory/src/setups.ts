import { useAccessGuard } from "@harness/access";
import { defineSetup, inject } from "@harness/di";
import { SessionReadCapability } from "@harness/session-manager/access";
import { StreamServerService } from "@harness/stream";
import { TrajectoryStreamContract } from "./contract.ts";
import { TrajectoryService } from "./index.ts";

export const useTrajectoryHandlers = defineSetup(() => {
  const trajectory = inject(TrajectoryService);
  useAccessGuard(TrajectoryStreamContract.endpoints.subscribe.route, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StreamServerService).useHandlers(TrajectoryStreamContract, {
    async *subscribe(_, { signal }) {
      for await (const snapshot of trajectory.subscribe(signal)) {
        yield snapshot;
      }
    },
  });
});
