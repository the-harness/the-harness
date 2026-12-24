import { useAccessGuard, useRequestAccess } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import { Context } from "@harness/context";
import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { SessionOriginField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import {
  SessionCreateCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { SidechatRpcContract } from "./contract.ts";
import { createSidechatInstructionMessage, SidechatService } from "./service.ts";
import { SidechatCommand, SidechatOrigin } from "./types.ts";

export const useSidechatSlashCommand = defineSetup(() => {
  const command = new SidechatCommand();
  inject(SlashCommandRegistry).hooks.collect.use((_, nextCommands) => [command, ...nextCommands()]);
});

export const useSidechatInstructionHook = defineSetup(() => {
  const digest = inject(SessionDigestService);
  if (!(digest.get(SessionOriginField) instanceof SidechatOrigin)) return;
  const instruction = createSidechatInstructionMessage(digest.id);
  const context = inject(Context);
  inject(AgentLoop).hooks.prepareMessages.use((history, next) => {
    if (![...history, ...context.pending].some((msg) => msg.id === instruction.id)) {
      context.pending.push(instruction);
    }
    return next();
  });
});

export const useSidechatRpcHandlers = defineSetup(() => {
  const sidechat = inject(SidechatService);
  const digest = inject(SessionDigestService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SidechatRpcContract.endpoints.create.route, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(RpcServerService).useHandlers(SidechatRpcContract, {
    create: (input, ctx) => {
      const parsed = SidechatRpcContract.endpoints.create.input.parse(input);
      const access = requestAccess(ctx.meta);
      const wsId = digest.get(sessionWorkspaceIdField);
      access.assert(
        SessionCreateCapability.create(),
        wsId !== undefined ? WorkspaceAccessResource.create({ workspaceId: wsId }) : undefined,
      );
      return sidechat.create(parsed);
    },
  });
});
