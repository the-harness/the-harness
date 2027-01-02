import { sessionPresetField } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { Context } from "@harness/context";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import { sessionModelIdField, SessionModelOptionsField } from "@harness/model-selection";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import {
  SessionDigest,
  SessionOriginField,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { LinkedTree } from "@harness/linked-tree";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { resolveForkTarget, type ForkTarget } from "./fork.ts";
import { ForkOrigin, type SessionForkOptions } from "./types.ts";

export { resolveForkTarget, type ForkTarget } from "./fork.ts";

export interface ForkSessionOptions extends SessionForkOptions {
  readonly beforeCreate?: (digest: SessionDigest, target: ForkTarget) => void;
  readonly inheritTitle?: boolean;
}

export class SessionForkService {
  private readonly sessions = inject(SessionManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly tree = optionalInject(LinkedTree);
  private readonly context = inject(Context);
  private readonly sessionId =
    optionalInject(SessionDigestService)?.id ?? brand<SessionId>(inject(CurrentScope).id);

  async fork(options: ForkSessionOptions = {}): Promise<SessionId> {
    const target = await resolveForkTarget(this.context, {
      beforeMessageId: options.beforeMessageId,
      afterMessageId: options.afterMessageId,
    });

    if (!(await this.sessions.exists(this.sessionId))) {
      throw new Error("Source conversation no longer exists.");
    }
    const sourceDigest =
      (await this.digestStore?.load(this.sessionId)) ?? this.digestStore?.digests.get(this.sessionId);
    const modelOptions = sourceDigest?.get(SessionModelOptionsField);
    const sourceWorkspaceId = sourceDigest?.get(sessionWorkspaceIdField);
    const sourceModelId = sourceDigest?.get(sessionModelIdField);
    const sourcePreset = sourceDigest?.get(sessionPresetField);
    const sourceTitle = sourceDigest?.get(sessionTitleField);
    const forkedTitle = options.inheritTitle !== false && sourceTitle ? sourceTitle : undefined;
    const id = brand<SessionId>(crypto.randomUUID());
    const branchId = `session:${id}`;
    try {
      const digest = this.digestStore?.get(id);
      if (digest) {
        if (sourceWorkspaceId !== undefined) digest.set(sessionWorkspaceIdField, sourceWorkspaceId);
        digest.set(sessionParentIdField, this.sessionId);
        digest.set(sessionCreatedAtField, Date.now());
        if (sourceModelId !== undefined) digest.set(sessionModelIdField, sourceModelId);
        if (sourcePreset !== undefined) digest.set(sessionPresetField, sourcePreset);
        if (modelOptions !== undefined) digest.set(SessionModelOptionsField, modelOptions);
        digest.set(
          SessionOriginField,
          ForkOrigin.create({
            forkIndex: target.index,
            beforeMessageId: options.beforeMessageId,
            afterMessageId: options.afterMessageId,
          }),
        );
        options.beforeCreate?.(digest, target);
        if (forkedTitle !== undefined) {
          digest.set(sessionTitleField, forkedTitle);
          digest.set(sessionTitleSourceField, "custom");
        }
      }
      await this.context.clone(target.index, branchId, target.nextMessageId);
      await this.sessions.create(id);
      return id;
    } catch (error) {
      this.cleanupFork(id, branchId);
      throw error;
    }
  }

  private cleanupFork(id: SessionId, branchId: string): void {
    this.digestStore?.delete(id);
    this.tree?.delete(branchId);
  }
}
