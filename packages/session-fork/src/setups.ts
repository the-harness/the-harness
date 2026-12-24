import { useAccessGuard, useRequestAccess } from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import {
  SessionCreateCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { SessionForkRpcContract } from "./contract.ts";
import { SessionForkService } from "./service.ts";

export const useSessionForkRpcHandlers = defineSetup(() => {
  const service = inject(SessionForkService);
  const digest = optionalInject(SessionDigestService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionForkRpcContract.endpoints.fork.route, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(RpcServerService).useHandlers(SessionForkRpcContract, {
    fork: (input, ctx) => {
      const parsed = SessionForkRpcContract.endpoints.fork.input.parse(input);
      const access = requestAccess(ctx.meta);
      const wsId = digest?.get(sessionWorkspaceIdField);
      access.assert(
        SessionCreateCapability.create(),
        wsId !== undefined ? WorkspaceAccessResource.create({ workspaceId: wsId }) : undefined,
      );
      return service.fork(parsed);
    },
  });
});
