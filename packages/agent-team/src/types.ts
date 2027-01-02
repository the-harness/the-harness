import type { AgentPreset } from "@harness/agent-preset";
import type { SessionId } from "@harness/session-manager";
import { SessionOrigin } from "@harness/session-digest/types";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export type ModelOverride =
  | string
  | {
      readonly id: string;
      readonly options?: Readonly<Record<string, unknown>>;
    };

export interface SpawnSessionOptions {
  readonly name?: string;
  readonly fork?: boolean;
  readonly preset?: AgentPreset | string;
  readonly model?: ModelOverride;
}

export interface TeamModelInfo {
  readonly id: string;
  readonly name: string;
  readonly providerId?: string;
}

export interface TeamSessionStatus {
  readonly id: SessionId;
  readonly name: string;
  readonly preset?: string;
  readonly isRunning: boolean;
  readonly error?: string;
}

export interface TeamMessage {
  readonly from: string;
  readonly data: unknown;
}

export interface TeamSession {
  readonly id: SessionId;
  readonly name: string;
  send(data: unknown): Promise<void>;
  wait(timeoutMs?: number): Promise<TeamMessage | null>;
  btw(question: string): Promise<string>;
  abort(reason?: string): Promise<void>;
  status(): Promise<TeamSessionStatus>;
}

export interface TeamEvent {
  readonly type: "spawn" | "send" | "abort";
  readonly session: string;
  readonly detail?: string;
  readonly timestamp: number;
}

@variant("core:agent-team:origin")
export class AgentTeamOrigin extends SessionOrigin.withFields({
  name: z.string(),
  teamRootId: z.string(),
}) {
  override inheritsParentAccess(): boolean {
    return !ExtensibleVariants.isFallback(this);
  }
}
