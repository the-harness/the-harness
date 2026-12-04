import { ChatSession } from "@harness/chat-session";
import { ChatReasoningField } from "@harness/chat-session/types";
import { createDescriptor, inject, useServices } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionCatalog, SessionMeta } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { SessionForkRpcContract } from "./contract.ts";
import { resolveForkTarget, type ForkTarget } from "./fork.ts";
import type { SessionForkOptions } from "./types.ts";

export { resolveForkTarget, type ForkTarget } from "./fork.ts";

export interface ForkSessionOptions extends SessionForkOptions {
  readonly configureMeta?: (meta: SessionMeta, target: ForkTarget) => void;
  readonly inheritTitle?: boolean;
}

export function useSessionForks(): void {
  inject(SessionManager).useSessionSetup(({ id }) => {
    useServices([createDescriptor(SessionForkService, id)]);
    const service = inject(SessionForkService);
    inject(RpcServerService).useHandlers(SessionForkRpcContract, {
      fork: (input) => service.fork(SessionForkRpcContract.endpoints.fork.input.parse(input)),
    });
  });
}

export class SessionForkService {
  private readonly catalog = inject(SessionCatalog);
  private readonly chat = inject(ChatSession);
  private readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
  }

  async fork(options: ForkSessionOptions = {}): Promise<string> {
    const current = this.catalog.get(this.sessionId);
    if (!current) throw new Error("Source conversation no longer exists.");
    if (current.draft) throw new Error("Send a message before forking.");

    const { runId, before } = this.chat.status.value;
    const target = await resolveForkTarget(this.chat.context, {
      beforeMessageId: options.beforeMessageId,
      afterMessageId: options.afterMessageId,
      runBefore: runId === null ? null : before,
    });

    const id = crypto.randomUUID();
    await this.chat.context.fork({ id, at: { ...target.cursor, nextMessageId: target.nextMessageId } });

    const source = this.catalog.get(this.sessionId);
    if (!source) throw new Error("Source conversation no longer exists.");
    const reasoning = SessionMeta.deserialize(source.meta).get(ChatReasoningField);
    const meta = new SessionMeta();
    if (reasoning !== undefined) meta.set(ChatReasoningField, reasoning);
    options.configureMeta?.(meta, target);
    const serializedMeta =
      options.configureMeta || reasoning !== undefined ? SessionMeta.serialize(meta) : undefined;
    this.catalog.create({
      id,
      workspaceId: source.workspaceId,
      parentId: source.id,
      modelId: source.modelId,
      presetId: source.presetId,
      meta: serializedMeta,
    });
    if (options.inheritTitle !== false && source.title) {
      this.catalog.rename(id, `${source.title} (Fork)`);
    }
    return id;
  }
}
