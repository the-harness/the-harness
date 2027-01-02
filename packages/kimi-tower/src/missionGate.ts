import type { KimiSubagentId } from "@harness/kimi-subagent";
import { matchGlob } from "./glob.ts";
import type { TowerMission, TowerReviewInfo, TowerState } from "./types.ts";

export type TowerWorkerRuntimeStatus = "idle" | "busy" | "unknown";

export interface TowerMissionWorkerRuntime {
  readonly agentId: KimiSubagentId;
  readonly name: string;
  readonly status: TowerWorkerRuntimeStatus;
}

export interface TowerMissionBranchObservation {
  readonly tip: string;
  readonly baseIsAncestor: boolean;
  readonly diffBase: string;
  readonly changedFiles: readonly string[];
  readonly mergeTouchedFiles: readonly string[];
}

export interface TowerMissionGitObservations {
  readonly baseTip: string;
  readonly headTip: string;
  readonly checkedOutBranch?: string;
  readonly baseDirtyFiles: readonly string[];
  readonly branch?: TowerMissionBranchObservation;
}

export type TowerReviewBinding = "exact-tip" | "clean-rebase-waived" | "stale-tip";

export type TowerMissionGateReason =
  | "not-completed"
  | "open-tasks"
  | "blockers"
  | "worker-busy"
  | "worker-unknown"
  | "deps-unmerged"
  | "branch-missing"
  | "read-only-survey"
  | "stale-base"
  | "no-review"
  | "review-hold"
  | "not-clean"
  | "review-not-approved"
  | "tip-moved"
  | "completion-tip-mismatch"
  | "review-mission-mismatch"
  | "out-of-scope"
  | "base-mismatch"
  | "base-dirty";

export interface TowerMissionGateBlock {
  readonly reason: TowerMissionGateReason;
  readonly message: string;
}

export interface TowerMissionGateInput {
  readonly state: TowerState;
  readonly mission: TowerMission;
  readonly reviews: readonly TowerReviewInfo[];
  readonly workers: readonly TowerMissionWorkerRuntime[];
  readonly observations: TowerMissionGitObservations;
}

export interface TowerMissionGateResult {
  readonly ready: boolean;
  readonly noop: boolean;
  readonly blocks: readonly TowerMissionGateBlock[];
  readonly selectedReview?: TowerReviewInfo;
  readonly reviewBinding?: TowerReviewBinding;
  readonly observations: TowerMissionGitObservations;
}

export function selectMissionReview(
  state: TowerState,
  mission: TowerMission,
  reviews: readonly TowerReviewInfo[],
): TowerReviewInfo | undefined {
  const siblingMissions = state.missions.filter(
    (candidate) => candidate.branch === mission.branch && candidate.id !== mission.id,
  );
  const stamped = reviews.filter((review) => review.mission === mission.id);
  const candidates =
    stamped.length > 0
      ? reviews.filter(
          (review) =>
            review.mission === mission.id ||
            (review.mission === undefined && siblingMissions.length === 0),
        )
      : reviews.filter((review) => review.mission === undefined);
  return candidates.at(-1);
}

function reviewBindingFor(
  mission: TowerMission,
  review: TowerReviewInfo | undefined,
  tip: string | undefined,
): TowerReviewBinding | undefined {
  if (review === undefined || tip === undefined) return undefined;
  if (review.reviewedCommit === tip) return "exact-tip";
  if (mission.kind === "artifact") return "stale-tip";
  const waiver = mission.lastRebase;
  return waiver !== undefined && waiver.fromCommit === review.reviewedCommit && waiver.toCommit === tip
    ? "clean-rebase-waived"
    : "stale-tip";
}

export function evaluateMissionGate(input: TowerMissionGateInput): TowerMissionGateResult {
  const { state, mission, reviews, workers, observations } = input;
  const selectedReview =
    mission.kind === "survey" ? undefined : selectMissionReview(state, mission, reviews);
  const reviewBinding = reviewBindingFor(mission, selectedReview, observations.branch?.tip);
  const result = (blocks: readonly TowerMissionGateBlock[]): TowerMissionGateResult => ({
    ready: blocks.length === 0,
    noop: blocks.length === 0 && mission.kind === "survey",
    blocks,
    selectedReview,
    reviewBinding,
    observations,
  });
  const block = (reason: TowerMissionGateReason, message: string): TowerMissionGateResult =>
    result([{ reason, message: `merge blocked: ${message}` }]);

  const commonBlocks: TowerMissionGateBlock[] = [];
  if (mission.status !== "completed") {
    commonBlocks.push({
      reason: "not-completed",
      message: `merge blocked: mission ${mission.id} is ${mission.status} — only a completed mission can merge`,
    });
  }
  const openTasks = mission.tasks.filter((task) => !task.done && task.dropped !== true);
  if (openTasks.length > 0) {
    commonBlocks.push({
      reason: "open-tasks",
      message: `merge blocked: mission ${mission.id} has ${String(openTasks.length)} open task(s): ${openTasks.map((t) => `"${t.text}"`).join(", ")}`,
    });
  }
  if (mission.blockers.length > 0) {
    commonBlocks.push({
      reason: "blockers",
      message: `merge blocked: mission ${mission.id} has ${String(mission.blockers.length)} blocker(s): ${mission.blockers.join(" | ")}`,
    });
  }
  const busyWorkers = workers.filter((w) => w.status === "busy");
  if (busyWorkers.length > 0) {
    commonBlocks.push({
      reason: "worker-busy",
      message: `merge blocked: worker(s) ${busyWorkers.map((w) => w.name).join(", ")} are mid-turn — wait for every mission worker to become idle before merging`,
    });
  }
  const unknownWorkers = workers.filter((w) => w.status === "unknown");
  if (unknownWorkers.length > 0) {
    commonBlocks.push({
      reason: "worker-unknown",
      message: `merge blocked: worker runtime for ${unknownWorkers.map((w) => w.name).join(", ")} cannot be observed authoritatively`,
    });
  }
  if (commonBlocks.length > 0) return result(commonBlocks);

  const unmergedDeps = mission.deps.filter((dep) => {
    const dependency = state.missions.find((candidate) => candidate.id === dep);
    return dependency !== undefined && dependency.status !== "merged" && dependency.status !== "abandoned";
  });
  if (unmergedDeps.length > 0) {
    return block(
      "deps-unmerged",
      `dependencies not merged yet (${unmergedDeps.join(", ")}) — merge in Dependency Flow order`,
    );
  }

  const branch = observations.branch;
  if (mission.kind === "survey") {
    if (branch !== undefined && branch.changedFiles.length > 0) {
      return block(
        "read-only-survey",
        `survey mission ${mission.id} is read-only but ${mission.branch} has ${String(branch.changedFiles.length)} changed file(s): ${branch.changedFiles.slice(0, 5).join(", ")}`,
      );
    }
    return result([]);
  }

  if (branch === undefined) {
    return block(
      "branch-missing",
      `mission ${mission.id} branch "${mission.branch}" does not exist — spawn a worker and complete the mission before merging`,
    );
  }

  if (!branch.baseIsAncestor) {
    return block(
      "stale-base",
      mission.kind === "artifact"
        ? `${mission.branch} is behind base "${state.base}" — run TowerRebase(mission="${mission.id}") first, then have the worker run TowerComplete again and record fresh artifact acceptance.`
        : `${mission.branch} is behind base "${state.base}" — run TowerRebase(mission="${mission.id}") first, then retry the merge.`,
    );
  }

  if (selectedReview === undefined) {
    return block(
      "no-review",
      mission.kind === "artifact"
        ? `${mission.branch} is waiting for artifact acceptance — record acceptance with TowerReview(status="clean", merge="merge", acceptance_tip=...) after user approval.`
        : `${mission.branch} has no review — assign a reviewer first.`,
    );
  }
  if (
    mission.kind === "artifact" &&
    (selectedReview.reviewer !== "tower" || selectedReview.mission !== mission.id)
  ) {
    return block(
      "no-review",
      `${mission.branch} requires artifact acceptance recorded by reviewer=tower for mission ${mission.id}.`,
    );
  }
  if (selectedReview.merge === "hold") {
    return block(
      "review-hold",
      `latest review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) says hold.`,
    );
  }
  if (selectedReview.status !== "clean") {
    return block(
      "not-clean",
      `latest review (round ${String(selectedReview.round)} by ${selectedReview.reviewer}) is "${selectedReview.status}" — a clean round is required.`,
    );
  }
  const mergeVerdict = selectedReview.merge || "";
  if (mergeVerdict !== "merge" && (mission.kind === "artifact" || mergeVerdict !== "")) {
    return block(
      "review-not-approved",
      `latest clean review (round ${String(selectedReview.round)}) has merge verdict "${mergeVerdict}" — only "merge" approves merging.`,
    );
  }
  if (reviewBinding === "stale-tip") {
    return block(
      "tip-moved",
      mission.kind === "artifact"
        ? `${mission.branch} moved since artifact acceptance — have the worker run TowerComplete again and record fresh acceptance.`
        : `${mission.branch} moved since clean review (${selectedReview.reviewedCommit.slice(0, 7)} -> ${branch.tip.slice(0, 7)}) — re-review required.`,
    );
  }
  if (mission.kind === "artifact") {
    if (mission.completionTip === undefined || selectedReview.reviewedCommit !== mission.completionTip) {
      return block(
        "completion-tip-mismatch",
        `${mission.branch} acceptance tip does not match latest completion tip.`,
      );
    }
  }
  const outOfScope = branch.changedFiles.filter(
    (file) => !mission.scope.some((glob) => matchGlob(file, glob)),
  );
  if (outOfScope.length > 0) {
    return block(
      "out-of-scope",
      `${mission.branch} changed files outside mission ${mission.id} scope (${mission.scope.join(", ")}): ${outOfScope.join(", ")}`,
    );
  }
  if (observations.checkedOutBranch !== state.base) {
    return block(
      "base-mismatch",
      `main checkout is on "${observations.checkedOutBranch ?? "detached HEAD"}", expected "${state.base}".`,
    );
  }
  const dirty = new Set(observations.baseDirtyFiles);
  const blockedDirty = branch.mergeTouchedFiles.filter((file) => dirty.has(file));
  if (blockedDirty.length > 0) {
    return block(
      "base-dirty",
      `main checkout has uncommitted changes in files this merge would overwrite: ${blockedDirty.slice(0, 5).join(", ")}`,
    );
  }
  return result([]);
}
