import { sessionPresetIdField } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { ChatTranscriptService } from "@harness/chat-transcript";
import { Context } from "@harness/context";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import { sessionModelIdField, SessionModelOptionsField } from "@harness/model-selection";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import {
  SessionDigest,
  sessionCreatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { resolveForkTarget, type ForkTarget } from "./fork.ts";
import type { SessionForkOptions } from "./types.ts";

export { resolveForkTarget, type ForkTarget } from "./fork.ts";

export interface ForkSessionOptions extends SessionForkOptions {
  readonly beforeCreate?: (digest: SessionDigest, target: ForkTarget) => void;
  readonly inheritTitle?: boolean;
}

export class SessionForkService {
  private readonly sessions = inject(SessionManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly transcript = inject(ChatTranscriptService);
  private readonly context = optionalInject(Context);
  private readonly sessionId =
    optionalInject(SessionDigestService)?.id ?? brand<SessionId>(inject(CurrentScope).id);

  async fork(options: ForkSessionOptions = {}): Promise<SessionId> {
    const current = this.sessions.sessions.get(this.sessionId);
    if (!current) throw new Error("Source conversation no longer exists.");
    if (current.draft) throw new Error("Send a message before forking.");

    if (!this.context) throw new Error("A draft session has no context yet.");
    const target = await resolveForkTarget(this.context, {
      beforeMessageId: options.beforeMessageId,
      afterMessageId: options.afterMessageId,
      runBefore: this.transcript.activeBefore,
    });

    const source = this.sessions.sessions.get(this.sessionId);
    if (!source) throw new Error("Source conversation no longer exists.");
    const sourceDigest = this.digestStore?.digests.get(this.sessionId);
    const modelOptions = sourceDigest?.get(SessionModelOptionsField);
    const sourceWorkspaceId = sourceDigest?.get(sessionWorkspaceIdField);
    const sourceModelId = sourceDigest?.get(sessionModelIdField);
    const sourcePresetId = sourceDigest?.get(sessionPresetIdField);
    const sourceTitle = sourceDigest?.get(sessionTitleField);
    const forkedTitle =
      options.inheritTitle !== false && sourceTitle ? `${sourceTitle} (Fork)` : undefined;
    const id = brand<SessionId>(crypto.randomUUID());
    const digest = this.digestStore?.get(id);
    if (digest) {
      if (sourceWorkspaceId !== undefined) digest.set(sessionWorkspaceIdField, sourceWorkspaceId);
      digest.set(sessionCreatedAtField, Date.now());
      if (sourceModelId !== undefined) digest.set(sessionModelIdField, sourceModelId);
      if (sourcePresetId !== undefined) digest.set(sessionPresetIdField, sourcePresetId);
      if (modelOptions !== undefined) digest.set(SessionModelOptionsField, modelOptions);
      options.beforeCreate?.(digest, target);
      if (forkedTitle !== undefined) {
        digest.set(sessionTitleField, forkedTitle);
        digest.set(sessionTitleSourceField, "custom");
      }
    }
    await this.context.clone(
      { ...target.cursor, nextMessageId: target.nextMessageId },
      `session:${id}`,
    );
    return this.sessions.create({
      id,
      parentId: source.id,
    });
  }
}
