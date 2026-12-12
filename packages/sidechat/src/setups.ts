import { AgentLoop } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionOriginField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { SidechatRpcContract } from "./contract.ts";
import { createSidechatInstructionMessage, SidechatService } from "./service.ts";
import { SidechatCommand, SidechatOrigin } from "./types.ts";

export const useSidechatSlashCommand = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const command = new SidechatCommand();
    inject(SlashCommandRegistry).hooks.collect.use((_, nextCommands) => [command, ...nextCommands()]);
    next();
  });
});

export const useSidechatInstructionHook = defineSetup(() => {
  inject(SessionManager).hooks.setup.use(({ id }, next) => {
    const origin = optionalInject(SessionDigestStore)?.digests.get(id)?.get(SessionOriginField);
    if (origin instanceof SidechatOrigin) {
      inject(ChatControlService).hooks.setupAgent.use((_, nextAgent) => {
        const instruction = createSidechatInstructionMessage(id);
        const context = inject(Context);
        inject(AgentLoop).hooks.batchMessages.use((history, nextBatch) => {
          if (![...history, ...context.pending.messages].some((msg) => msg.id === instruction.id)) {
            context.pending.messages.push(instruction);
          }
          return nextBatch();
        });
        nextAgent();
      });
    }
    next();
  });
});

export const useSidechatRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const sidechat = inject(SidechatService);
    inject(RpcServerService).useHandlers(SidechatRpcContract, {
      create: (input) => sidechat.create(SidechatRpcContract.endpoints.create.input.parse(input)),
    });
    next();
  });
});
