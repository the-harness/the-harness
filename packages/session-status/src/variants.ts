import { brandedSchema } from "@harness/brand/zod";
import { SessionDigest } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export const DEFAULT_SESSION_ICON = "i-codicon-comment";

export interface SessionStatusView {
  readonly icon: string;
  readonly description?: string;
  readonly badge?: string;
  readonly color?: string;
  readonly pulse?: boolean;
  readonly tooltip?: string;
}

export abstract class SessionStatus extends ExtensibleVariants {
  abstract present(): SessionStatusView;

  recover(): SessionStatus | undefined {
    return this;
  }

  acknowledge(): SessionStatus | undefined {
    return undefined;
  }
}

@variant("core:session-status:running")
export class RunningSessionStatus extends SessionStatus.withFields({
  step: z.string().optional(),
}) {

  override present(): SessionStatusView {
    return {
      icon: DEFAULT_SESSION_ICON,
      color: "var(--accent)",
      pulse: true,
      description: this.step,
      tooltip: this.step ?? "Working",
    };
  }

  override recover(): SessionStatus | undefined {
    return FailedSessionStatus.create({ message: "Interrupted" });
  }
}

@variant("core:session-status:waiting-for-user")
export class WaitingForUserSessionStatus extends SessionStatus.withFields({
  reason: z.string().optional(),
}) {

  override present(): SessionStatusView {
    return {
      icon: DEFAULT_SESSION_ICON,
      color: "var(--modified)",
      description: this.reason ?? "Waiting",
      tooltip: this.reason ?? "Waiting for user input",
    };
  }
}

@variant("core:session-status:completed")
export class CompletedSessionStatus extends SessionStatus {
  override present(): SessionStatusView {
    return {
      icon: DEFAULT_SESSION_ICON,
      color: "var(--green)",
      tooltip: "Completed",
    };
  }
}

@variant("core:session-status:failed")
export class FailedSessionStatus extends SessionStatus.withFields({
  message: z.string().optional(),
}) {

  override present(): SessionStatusView {
    return {
      icon: DEFAULT_SESSION_ICON,
      color: "var(--red)",
      description: "Failed",
      tooltip: this.message ?? "Run failed",
    };
  }
}

export const sessionStatusField = SessionDigest.defineField(
  "core:session-status:value",
  SessionStatus.schema(),
);

export const SessionStatusStateSyncContract = defineStateSyncContract("session-status", {
  active: stateSync.record(SessionStatus.schema()),
});

export const SessionStatusRpcContract = defineRpcContract("session-status", {
  acknowledge: rpc.call(z.object({ sessionId: brandedSchema<SessionId>(z.string()) }), z.void()),
});
