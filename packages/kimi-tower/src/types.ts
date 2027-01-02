import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { SessionId } from "@harness/session-manager/types";
import { BuiltinSlashCommand } from "@harness/slash-commands";
import { z } from "zod";

export class TowerSlashCommand extends BuiltinSlashCommand.withFields({
  name: z.string().default("tower"),
  description: z.string().default("Manage tower multi-agent git-worktree orchestration mode"),
  argumentHint: z.string().default("[on|off|status|teardown|<base>]"),
}) {}

export type TowerAgentKind = "worker" | "reviewer";

export interface TowerRosterEntry {
  readonly name: string;
  readonly agentId: KimiSubagentId;
  readonly sessionId?: SessionId;
  readonly kind: TowerAgentKind;
  readonly missionId?: string;
  readonly reviewTarget?: string;
  readonly reviewMissionId?: string;
  readonly worktree?: string;
  readonly branch?: string;
  readonly spawnedAt: string;
  readonly lastInboxReadAt?: string;
  readonly inboxAckIds?: string[];
  readonly diedAt?: string;
  readonly deathStatus?: string;
  readonly deathReason?: string;
}

export interface TowerRoster {
  readonly agents: TowerRosterEntry[];
}

export type TowerMissionStatus =
  | "planned"
  | "active"
  | "completed"
  | "blocked"
  | "paused"
  | "merged"
  | "abandoned";

export type TowerMissionKind = "build" | "survey" | "artifact";

export interface TowerMissionTask {
  text: string;
  done: boolean;
  dropped?: boolean;
}

export interface TowerMission {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  kind: TowerMissionKind;
  scope: string[];
  readonly branch: string;
  readonly worktree: string;
  spawnBase?: string;
  deps: string[];
  lastRebase?: {
    readonly fromCommit: string;
    readonly toCommit: string;
  };
  completionTip?: string;
  keyArtifacts?: string[];
  status: TowerMissionStatus;
  owner?: string;
  context?: string;
  tasks: TowerMissionTask[];
  notes: string[];
  blockers: string[];
}

export interface TowerState {
  readonly version: 1;
  readonly base: string;
  readonly mode: "branch" | "pr";
  readonly createdAt: string;
  recoveredAt?: string;
  sessionId?: SessionId;
  inboxAckIds?: string[];
  roster: TowerRoster;
  missions: TowerMission[];
}

export type TowerFindingType = "bug" | "improve" | "vuln" | "idea";
export type TowerFindingSeverity = "low" | "medium" | "high" | "critical";
export type TowerReviewMerge = "merge" | "fix-then-merge" | "hold";

export interface TowerReviewInfo {
  readonly reviewer: string;
  readonly target: string;
  readonly round: number;
  readonly status: string;
  readonly merge: string;
  readonly reviewedCommit: string;
  readonly date: string;
  readonly file: string;
  readonly mtimeMs: number;
  readonly mission?: string;
}

export interface TowerInboxItem {
  readonly messageId: string;
  readonly file: string;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly sentAt: string;
  readonly scope?: string;
  readonly action?: string;
  readonly consentRef?: string;
  readonly body: string;
}

export interface TowerModeState {
  readonly active: boolean;
  readonly base?: string;
  readonly initialized: boolean;
  readonly missionCount: number;
  readonly activeWorkers: number;
  readonly unreadInbox: number;
}
