import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { ChatSession } from "@harness/chat-session";
import { createDescriptor, inject, useServices } from "@harness/di";
import {
  DeveloperMessage,
  MessageMeta,
  TextBlock,
} from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionCatalog, SessionMeta, SessionOriginField } from "@harness/session-catalog";
import { SessionForkService } from "@harness/session-fork";
import { SessionManager } from "@harness/session-manager";
import { SlashCommandRegistry } from "@harness/slash-commands";
import { deserializeValue } from "@harness/variants";
import { SidechatRpcContract } from "./contract.ts";
import { SidechatCommand, SidechatOrigin, type CreateSidechatOptions } from "./types.ts";

export function useSidechats(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(SidechatService, id)]);
    const sidechat = inject(SidechatService);
    inject(RpcServerService).useHandlers(SidechatRpcContract, {
      create: (input) => sidechat.create(SidechatRpcContract.endpoints.create.input.parse(input)),
    });
  });
}

export class SidechatService {
  private readonly chat = inject(ChatSession);
  private readonly catalog = inject(SessionCatalog);
  private readonly sessionFork = inject(SessionForkService);

  constructor(sessionId: string) {
    const command = new SidechatCommand();
    inject(SlashCommandRegistry).hooks.collect.use((_, next) => [command, ...next()]);
    const meta = SessionMeta.deserialize(this.catalog.get(sessionId)?.meta, deserializeValue);
    if (meta.get(SessionOriginField) instanceof SidechatOrigin) {
      this.chat.hooks.setupAgent.use((_, next) => {
        useSidechatInstruction(sessionId);
        next();
      });
    }
  }

  create(options: CreateSidechatOptions = {}): Promise<string> {
    return this.sessionFork.fork({
      ...options,
      inheritTitle: false,
      configureMeta: (meta, target) => {
        meta.set(
          SessionOriginField,
          SidechatOrigin.create({
            forkCursor: target.cursor,
            beforeMessageId: options.beforeMessageId,
            afterMessageId: options.afterMessageId,
          }),
        );
      },
    });
  }
}

function useSidechatInstruction(sessionId: string): void {
  const instruction = DeveloperMessage.create({
    id: `sidechat-boundary:${sessionId}`,
    content: [TextBlock.create({
      text: "You are in a side chat. Take care to avoid interfering with the main conversation or disrupting its work in the shared workspace.",
    })],
    meta: new MessageMeta().set(SupplementaryField, true),
  });
  inject(AgentLoop).hooks.transformContext.use(async (input, next) => {
    const payload = await next(input);
    if (payload.messages.some(({ id }) => id === instruction.id)) return payload;
    return { ...payload, messages: [...payload.messages, instruction] };
  });
}
