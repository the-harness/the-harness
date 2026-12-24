import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { SessionId } from "@harness/session-manager/types";
import {
  branchExists,
  changedFilesBetween,
  createWipSnapshotOnBranch,
  currentBranch,
  dirtyFiles,
  ensureWorktree,
  fileExistsAtRef,
  isAncestor,
  isGitRepo,
  listConflictingBranches,
  listWorktrees,
  mergeBranchNoFf,
  rebaseWorktreeOnto,
  removeWorktree,
  resolveRepoRoot,
  revParse,
  runGit,
} from "./git.ts";
import { matchGlob, scopesOverlap } from "./glob.ts";
import {
  evaluateMissionGate,
  type TowerMissionGitObservations,
  type TowerMissionWorkerRuntime,
} from "./missionGate.ts";
import type {
  TowerFindingSeverity,
  TowerFindingType,
  TowerInboxItem,
  TowerMission,
  TowerMissionKind,
  TowerMissionStatus,
  TowerReviewInfo,
  TowerReviewMerge,
  TowerRosterEntry,
  TowerState,
} from "./types.ts";

const MAX_REVIEW_ROUNDS = 5;
const DEFAULT_INBOX_LIMIT = 20;

export class TowerStore {
  readonly repoRoot: string;
  readonly towerDir: string;
  readonly commsDir: string;
  readonly statePath: string;
  readonly missionsIndexPath: string;
  readonly missionsDir: string;
  readonly inboxDir: string;
  readonly findingsDir: string;
  readonly reviewsDir: string;
  readonly logDir: string;
  readonly activityLogPath: string;
  readonly worktreesDir: string;

  private lockChain: Promise<void> = Promise.resolve();
  private readonly branchLeases = new Set<string>();

  constructor(repoRoot: string) {
    this.repoRoot = resolve(repoRoot);
    this.towerDir = join(this.repoRoot, ".tower");
    this.commsDir = join(this.towerDir, "comms");
    this.statePath = join(this.commsDir, "state.json");
    this.missionsIndexPath = join(this.commsDir, "MISSIONS.md");
    this.missionsDir = join(this.commsDir, "missions");
    this.inboxDir = join(this.commsDir, "inbox");
    this.findingsDir = join(this.commsDir, "findings");
    this.reviewsDir = join(this.commsDir, "reviews");
    this.logDir = join(this.commsDir, "log");
    this.activityLogPath = join(this.logDir, "activity.log");
    this.worktreesDir = join(this.towerDir, "worktrees");
  }

  static async open(cwd: string): Promise<TowerStore> {
    const root = await resolveRepoRoot(cwd);
    return new TowerStore(root);
  }

  isInitialized(): boolean {
    return existsSync(this.statePath);
  }

  isStateLost(): boolean {
    return existsSync(this.towerDir) && !existsSync(this.statePath);
  }

  isBranchLeased(branch: string): boolean {
    return this.branchLeases.has(branch);
  }

  async withBranchLease<T>(branch: string, fn: () => Promise<T>): Promise<T> {
    if (this.branchLeases.has(branch)) {
      throw new Error(`Branch "${branch}" is currently leased by another tower operation.`);
    }
    this.branchLeases.add(branch);
    try {
      return await fn();
    } finally {
      this.branchLeases.delete(branch);
    }
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lockChain.then(fn, fn);
    this.lockChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  readState(): TowerState | undefined {
    if (!existsSync(this.statePath)) return undefined;
    return JSON.parse(readFileSync(this.statePath, "utf8")) as TowerState;
  }

  private ensureDirs(): void {
    for (const dir of [
      this.towerDir,
      this.commsDir,
      this.missionsDir,
      this.inboxDir,
      this.findingsDir,
      this.reviewsDir,
      this.logDir,
      this.worktreesDir,
    ]) {
      mkdirSync(dir, { recursive: true });
    }
  }

  private writeState(state: TowerState): void {
    this.ensureDirs();
    writeFileSync(this.statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    this.writeMissionsIndex(state);
  }

  private writeMissionsIndex(state: TowerState): void {
    const statusIcon = (s: TowerMissionStatus): string => {
      if (s === "merged") return "✅";
      if (s === "abandoned") return "🚫";
      if (s === "completed") return "🟣";
      if (s === "blocked") return "⛔";
      if (s === "active") return "🔵";
      return "⚪";
    };
    const lines = [
      `# Tower Missions (base: ${state.base})`,
      "",
      ...state.missions.map(
        (m) =>
          `- ${statusIcon(m.status)} **${m.id}** (${m.kind}) \`${m.branch}\` [${m.status}] — ${m.title} (owner: ${m.owner ?? "unassigned"})`,
      ),
    ];
    writeFileSync(this.missionsIndexPath, `${lines.join("\n")}\n`, "utf8");
  }

  private writeMissionFile(mission: TowerMission): void {
    this.ensureDirs();
    const file = join(this.missionsDir, `${mission.id}-${mission.slug}.md`);
    const lines = [
      `# ${mission.id}: ${mission.title}`,
      "",
      `- Kind: ${mission.kind}`,
      `- Status: ${mission.status}`,
      `- Branch: ${mission.branch}`,
      `- Worktree: ${mission.worktree}`,
      `- Scope: ${mission.scope.join(", ")}`,
      `- Deps: ${mission.deps.join(", ") || "none"}`,
      `- Owner: ${mission.owner ?? "unassigned"}`,
      "",
      ...(mission.context ? ["## Context", "", mission.context, ""] : []),
      "## Tasks",
      "",
      ...mission.tasks.map((t) => `- [${t.done ? "x" : t.dropped ? "-" : " "}] ${t.text}`),
      "",
      ...(mission.blockers.length > 0
        ? ["## Blockers", "", ...mission.blockers.map((b) => `- ${b}`), ""]
        : []),
      ...(mission.notes.length > 0 ? ["## Notes", "", ...mission.notes.map((n) => `- ${n}`), ""] : []),
    ];
    writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
  }

  appendActivity(entry: string): void {
    this.ensureDirs();
    const line = `[${new Date().toISOString()}] ${entry}\n`;
    appendFileSync(this.activityLogPath, line, "utf8");
  }

  recentActivity(limit = 20): string[] {
    if (!existsSync(this.activityLogPath)) return [];
    const lines = readFileSync(this.activityLogPath, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0);
    return lines.slice(-limit);
  }

  private recoverMinimalState(sessionId: SessionId): TowerState {
    const state: TowerState = {
      version: 1,
      base: "main",
      mode: "branch",
      createdAt: new Date().toISOString(),
      recoveredAt: new Date().toISOString(),
      sessionId,
      roster: { agents: [] },
      missions: [],
    };
    this.writeState(state);
    this.appendActivity(`recovered minimal state after state loss (session=${sessionId})`);
    return state;
  }

  async init(input: { readonly base?: string; readonly sessionId: SessionId }): Promise<string> {
    return this.withLock(async () => {
      if (!(await isGitRepo(this.repoRoot))) {
        await runGit(this.repoRoot, ["init"]);
        await runGit(this.repoRoot, ["add", "-A"]);
        await runGit(this.repoRoot, ["commit", "--allow-empty", "-m", "chore: initial tower commit"]);
      }
      const checkedOut = await currentBranch(this.repoRoot);
      const requestedBase = input.base?.trim();
      if (requestedBase !== undefined) {
        if (requestedBase.startsWith("origin/") || requestedBase.startsWith("refs/")) {
          throw new Error(`Invalid base "${requestedBase}": provide a local branch name.`);
        }
        if (!(await branchExists(this.repoRoot, requestedBase))) {
          throw new Error(`Local branch "${requestedBase}" does not exist.`);
        }
      }

      const existing = this.readState();
      if (existing) {
        const nextBase = requestedBase ?? existing.base;
        const retiredCount = existing.roster.agents.filter(
          (a) => a.sessionId !== input.sessionId && !a.diedAt,
        ).length;
        const nextRoster = existing.roster.agents.map((a) =>
          a.sessionId !== input.sessionId && !a.diedAt
            ? {
                ...a,
                diedAt: new Date().toISOString(),
                deathStatus: "retired",
                deathReason: "Previous session ended",
              }
            : a,
        );
        const updated: TowerState = {
          ...existing,
          base: nextBase,
          sessionId: input.sessionId,
          roster: { agents: nextRoster },
        };
        this.writeState(updated);
        this.appendActivity(
          `TowerInit adopted workspace (base=${nextBase}, retired=${String(retiredCount)})`,
        );

        const openStatuses: string[] = [];
        for (const m of updated.missions) {
          if (m.status === "merged" || m.status === "abandoned") continue;
          if (!(await branchExists(this.repoRoot, m.branch))) {
            openStatuses.push(`  ${m.id} (${m.branch}): no-branch`);
          } else {
            const upToDate = await isAncestor(this.repoRoot, nextBase, m.branch);
            openStatuses.push(`  ${m.id} (${m.branch}): ${upToDate ? "up-to-date" : "stale"}`);
          }
        }
        return [
          `Tower workspace initialized (existing workspace adopted).`,
          `Base branch: ${nextBase}${checkedOut !== nextBase ? ` (checkout currently on ${checkedOut ?? "detached HEAD"})` : ""}`,
          `Retired prior-session roster entries: ${String(retiredCount)}`,
          ...(openStatuses.length > 0 ? ["Open missions:", ...openStatuses] : ["Open missions: none"]),
        ].join("\n");
      }

      const base = requestedBase ?? checkedOut;
      if (!base) {
        throw new Error(
          "Repository is in detached HEAD state. Pass an explicit local `base` branch to TowerInit.",
        );
      }
      const state: TowerState = {
        version: 1,
        base,
        mode: "branch",
        createdAt: new Date().toISOString(),
        sessionId: input.sessionId,
        roster: { agents: [] },
        missions: [],
      };
      this.writeState(state);
      this.appendActivity(`TowerInit initialized new workspace (base=${base})`);
      return `Tower workspace initialized.\nBase branch: ${base}\nDirectory: ${this.towerDir}`;
    });
  }

  async plan(
    missionsInput: readonly {
      readonly title: string;
      readonly scope: readonly string[];
      readonly tasks?: readonly string[];
      readonly context?: string;
      readonly deps?: readonly string[];
      readonly kind?: TowerMissionKind;
    }[],
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized. Call TowerInit first.");

      const existingIds = new Set(state.missions.map((m) => m.id));
      const existingBranches = new Set(state.missions.map((m) => m.branch));
      let nextNum = state.missions.length + 1;
      const created: TowerMission[] = [];

      for (const item of missionsInput) {
        if (!/^[\x20-\x7e]+$/.test(item.title)) {
          throw new Error(
            `Invalid mission title "${item.title}": titles must be printable ASCII English only.`,
          );
        }
        const slug = slugifyTitle(item.title);
        if (!slug) {
          throw new Error(`Invalid mission title "${item.title}": slug is empty.`);
        }
        const branch = `feat/${slug}`;
        if (existingBranches.has(branch) || (await branchExists(this.repoRoot, branch))) {
          throw new Error(
            `Mission branch "${branch}" already exists. Choose a more specific title with a unique identifier.`,
          );
        }
        existingBranches.add(branch);

        let id = `M${String(nextNum++)}`;
        while (existingIds.has(id)) id = `M${String(nextNum++)}`;
        existingIds.add(id);

        const kind: TowerMissionKind = item.kind ?? "build";
        const worktree = `.tower/worktrees/wt-${id.toLowerCase()}`;
        const deps = new Set(item.deps ?? []);
        for (const dep of deps) {
          if (!existingIds.has(dep) && !missionsInput.some((_, idx) => `M${String(state.missions.length + idx + 1)}` === dep)) {
            throw new Error(`Unknown dependency mission id "${dep}" in mission "${item.title}".`);
          }
        }

        if (kind !== "survey") {
          for (const prev of [...state.missions, ...created]) {
            if (prev.status === "merged" || prev.status === "abandoned" || prev.kind === "survey") {
              continue;
            }
            if (scopesOverlap(item.scope, prev.scope)) {
              deps.add(prev.id);
            }
          }
        }

        const mission: TowerMission = {
          id,
          title: item.title,
          slug,
          kind,
          scope: [...item.scope],
          branch,
          worktree,
          deps: [...deps],
          status: "planned",
          context: item.context,
          tasks: (item.tasks ?? []).map((text) => ({ text, done: false })),
          notes: [],
          blockers: [],
        };
        created.push(mission);
        this.writeMissionFile(mission);
      }

      const updated: TowerState = {
        ...state,
        missions: [...state.missions, ...created],
      };
      this.writeState(updated);
      this.appendActivity(`TowerPlan created ${created.map((m) => `${m.id}(${m.branch})`).join(", ")}`);

      return created
        .map(
          (m) =>
            `${m.id} [${m.kind}] "${m.title}" branch=${m.branch} worktree=${m.worktree} deps=${m.deps.join(",") || "none"} scope=${m.scope.join(",")}`,
        )
        .join("\n");
    });
  }

  async patchMission(
    caller: { readonly name: string; readonly isTower: boolean },
    patch: {
      readonly id: string;
      readonly status?: TowerMissionStatus;
      readonly note?: string;
      readonly blocker?: string;
      readonly clear_blockers?: boolean;
      readonly task_done?: string;
      readonly task_drop?: string;
      readonly task_drop_reason?: string;
      readonly scope?: readonly string[];
    },
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const idx = state.missions.findIndex((m) => m.id === patch.id);
      if (idx === -1) throw new Error(`Mission "${patch.id}" not found.`);
      const mission = state.missions[idx]!;

      const hasPatchFields =
        patch.status !== undefined ||
        patch.note !== undefined ||
        patch.blocker !== undefined ||
        patch.clear_blockers !== undefined ||
        patch.task_done !== undefined ||
        patch.task_drop !== undefined ||
        patch.scope !== undefined;

      if (!hasPatchFields) {
        return this.formatMissionView(mission);
      }

      if (!caller.isTower && mission.owner !== caller.name) {
        throw new Error(
          `Worker "${caller.name}" cannot patch mission ${mission.id} (owned by ${mission.owner ?? "unassigned"}).`,
        );
      }
      if (patch.status === "merged") {
        throw new Error('Cannot set status="merged" via TowerMission; use TowerMerge.');
      }
      if (mission.status === "merged" || mission.status === "abandoned") {
        throw new Error(`Mission ${mission.id} is ${mission.status} (terminal) and cannot be modified.`);
      }
      if (!caller.isTower && patch.status === "abandoned") {
        throw new Error('Only the tower can set status="abandoned".');
      }
      if (!caller.isTower && patch.scope !== undefined) {
        throw new Error("Only the tower can update mission scope.");
      }
      if (patch.task_drop !== undefined && !(patch.task_drop_reason?.trim())) {
        throw new Error("task_drop requires non-empty task_drop_reason.");
      }

      const nextTasks = mission.tasks.map((t) => ({ ...t }));
      const nextNotes = [...mission.notes];
      let nextBlockers = patch.clear_blockers ? [] : [...mission.blockers];
      let nextStatus = patch.status ?? mission.status;
      let nextScope = patch.scope ? [...patch.scope] : [...mission.scope];

      if (patch.task_done !== undefined) {
        const needle = patch.task_done.toLowerCase();
        const task = nextTasks.find((t) => !t.done && !t.dropped && t.text.toLowerCase().includes(needle));
        if (!task) {
          throw new Error(`No open task matching "${patch.task_done}" in mission ${mission.id}.`);
        }
        task.done = true;
      }
      if (patch.task_drop !== undefined) {
        const needle = patch.task_drop.toLowerCase();
        const task = nextTasks.find((t) => !t.done && !t.dropped && t.text.toLowerCase().includes(needle));
        if (!task) {
          throw new Error(`No open task matching "${patch.task_drop}" in mission ${mission.id}.`);
        }
        task.dropped = true;
        const reason = patch.task_drop_reason!.trim();
        nextNotes.push(`Dropped task "${task.text}": ${reason}`);
        this.appendActivity(`${caller.name} dropped task in ${mission.id}: "${task.text}" (${reason})`);
      }
      if (patch.blocker !== undefined) {
        nextBlockers.push(patch.blocker);
        nextStatus = "blocked";
      }
      if (patch.note !== undefined) {
        nextNotes.push(patch.note);
      }

      if (nextStatus === "completed") {
        const openTasks = nextTasks.filter((t) => !t.done && !t.dropped);
        if (openTasks.length > 0) {
          throw new Error(
            `Cannot complete ${mission.id}: ${String(openTasks.length)} open task(s) remain (${openTasks.map((t) => t.text).join(", ")}).`,
          );
        }
        if (nextBlockers.length > 0) {
          throw new Error(`Cannot complete ${mission.id}: blockers remain (${nextBlockers.join(", ")}).`);
        }
        if (!caller.isTower) {
          const unread = this.countUnreadInbox(state, caller.name);
          if (unread > 0) {
            throw new Error(
              `Cannot complete ${mission.id}: ${String(unread)} unread inbox message(s) remain. Call TowerInbox first.`,
            );
          }
        }
        if (mission.kind === "artifact" && !caller.isTower) {
          throw new Error("Artifact missions must complete via TowerComplete with key_artifacts.");
        }
        await this.assertDiffMatchesKind(state, mission);
      }

      const updatedMission: TowerMission = {
        ...mission,
        status: nextStatus,
        tasks: nextTasks,
        notes: nextNotes,
        blockers: nextBlockers,
        scope: nextScope,
      };
      const nextMissions = [...state.missions];
      nextMissions[idx] = updatedMission;
      const updatedState = { ...state, missions: nextMissions };
      this.writeState(updatedState);
      this.writeMissionFile(updatedMission);
      this.appendActivity(`${caller.name} updated ${mission.id}: status=${updatedMission.status}`);
      return this.formatMissionView(updatedMission);
    });
  }

  private async assertDiffMatchesKind(state: TowerState, mission: TowerMission): Promise<string[]> {
    const exists = await branchExists(this.repoRoot, mission.branch);
    if (mission.kind === "survey") {
      if (!exists) return [];
      const diffBase = await this.diffBaseForMission(state, mission);
      const changed = await changedFilesBetween(this.repoRoot, diffBase, mission.branch);
      if (changed.length > 0) {
        throw new Error(
          `Survey mission ${mission.id} must have zero diff, but changed: ${changed.slice(0, 5).join(", ")}`,
        );
      }
      return [];
    }
    if (!exists) {
      throw new Error(`Mission ${mission.id} branch "${mission.branch}" does not exist.`);
    }
    const diffBase = await this.diffBaseForMission(state, mission);
    const changed = await changedFilesBetween(this.repoRoot, diffBase, mission.branch);
    if (changed.length === 0) {
      throw new Error(
        `Mission ${mission.id} has no committed diff against ${diffBase}. Commit your changes in the worktree first.`,
      );
    }
    return changed;
  }

  private async diffBaseForMission(state: TowerState, mission: TowerMission): Promise<string> {
    if (mission.spawnBase && (await isAncestor(this.repoRoot, mission.spawnBase, mission.branch))) {
      return mission.spawnBase;
    }
    return state.base;
  }

  async prepareWorkerSpawn(input: {
    readonly name: string;
    readonly kind: "worker" | "reviewer";
    readonly missionId?: string;
    readonly reviewTarget?: string;
    readonly sessionId: SessionId;
    readonly agentId: KimiSubagentId;
  }): Promise<{
    readonly worktreePath?: string;
    readonly branch: string;
    readonly mission?: TowerMission;
    readonly reviewMission?: TowerMission;
    readonly priorReviews: readonly TowerReviewInfo[];
  }> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized. Call TowerInit first.");

      if (
        state.roster.agents.some(
          (a) => a.name === input.name && a.diedAt === undefined,
        )
      ) {
        throw new Error(`Roster agent "${input.name}" already exists.`);
      }

      if (input.kind === "worker") {
        const missionIdx = state.missions.findIndex((m) => m.id === input.missionId);
        if (missionIdx === -1) throw new Error(`Mission "${input.missionId}" not found.`);
        const mission = state.missions[missionIdx]!;
        if (mission.status === "merged" || mission.status === "abandoned") {
          throw new Error(`Mission ${mission.id} is ${mission.status} and cannot spawn a worker.`);
        }

        const worktreeAbs = join(this.repoRoot, mission.worktree);
        const branch = mission.branch;
        await this.withBranchLease(branch, async () => {
          let spawnBase = mission.spawnBase;
          if (!(await branchExists(this.repoRoot, branch))) {
            const snap = await createWipSnapshotOnBranch(this.repoRoot, state.base, branch);
            spawnBase = snap.spawnBase;
          }
          await ensureWorktree(this.repoRoot, worktreeAbs, branch);
          const updatedMission: TowerMission = {
            ...mission,
            status: "active",
            owner: input.name,
            ...(spawnBase !== undefined ? { spawnBase } : {}),
          };
          const nextMissions = [...state.missions];
          nextMissions[missionIdx] = updatedMission;
          const entry: TowerRosterEntry = {
            name: input.name,
            agentId: input.agentId,
            sessionId: input.sessionId,
            kind: "worker",
            missionId: mission.id,
            worktree: mission.worktree,
            branch,
            spawnedAt: new Date().toISOString(),
          };
          this.writeState({
            ...state,
            missions: nextMissions,
            roster: { agents: [...state.roster.agents, entry] },
          });
          this.writeMissionFile(updatedMission);
        });
        this.appendActivity(`TowerSpawn worker ${input.name} -> ${mission.id} (${branch})`);
        return {
          worktreePath: worktreeAbs,
          branch,
          mission: this.readState()!.missions[missionIdx]!,
          priorReviews: this.readReviews(branch),
        };
      }

      const branch = input.reviewTarget!;
      if (!(await branchExists(this.repoRoot, branch))) {
        throw new Error(`Review target branch "${branch}" does not exist.`);
      }
      const reviewMission = state.missions.find(
        (m) => m.branch === branch && m.status !== "merged" && m.status !== "abandoned",
      ) ?? state.missions.find((m) => m.branch === branch);
      const entry: TowerRosterEntry = {
        name: input.name,
        agentId: input.agentId,
        sessionId: input.sessionId,
        kind: "reviewer",
        reviewTarget: branch,
        reviewMissionId: reviewMission?.id,
        branch,
        spawnedAt: new Date().toISOString(),
      };
      this.writeState({
        ...state,
        roster: { agents: [...state.roster.agents, entry] },
      });
      this.appendActivity(`TowerSpawn reviewer ${input.name} -> ${branch}`);
      return {
        branch,
        reviewMission,
        priorReviews: this.readReviews(branch),
      };
    });
  }

  async markRosterAgentEnded(agentId: KimiSubagentId, status: string, reason?: string): Promise<void> {
    await this.withLock(async () => {
      const state = this.readState();
      if (!state) return;
      const idx = state.roster.agents.findIndex((a) => a.agentId === agentId);
      if (idx === -1) return;
      const entry = state.roster.agents[idx]!;
      const next = [...state.roster.agents];
      next[idx] = {
        ...entry,
        diedAt: new Date().toISOString(),
        deathStatus: status,
        ...(reason ? { deathReason: reason } : {}),
      };
      this.writeState({ ...state, roster: { agents: next } });
    });
  }

  async sendInbox(input: {
    readonly from: string;
    readonly to: string;
    readonly subject: string;
    readonly body: string;
    readonly scope?: string;
    readonly action?: string;
    readonly consentRef?: string;
    readonly sessionId: SessionId;
    readonly callerAgentId?: string;
  }): Promise<{ readonly item: TowerInboxItem; readonly recoveredState: boolean; readonly knownTargets: readonly string[] }> {
    return this.withLock(async () => {
      let state = this.readState();
      let recoveredState = false;
      if (!state) {
        if (!this.isStateLost()) throw new Error("Tower is not initialized.");
        state = this.recoverMinimalState(input.sessionId);
        recoveredState = true;
      }

      if (input.to === input.from) {
        throw new Error(`Cannot send a message to yourself ("${input.from}").`);
      }
      const liveNames = state.roster.agents.filter((a) => !a.diedAt).map((a) => a.name);
      const validTargets = new Set(["tower", "all", ...liveNames]);
      if (!validTargets.has(input.to)) {
        throw new Error(
          `Unknown recipient "${input.to}". Known recipients: ${[...validTargets].join(", ")}`,
        );
      }

      const item = this.writeInboxFile({
        from: input.from,
        to: input.to,
        subject: input.subject,
        body: input.body,
        scope: input.scope,
        action: input.action,
        consentRef: input.consentRef,
      });
      this.appendActivity(`TowerSend ${input.from} -> ${input.to}: ${input.subject}`);
      return { item, recoveredState, knownTargets: [...validTargets] };
    });
  }

  private writeInboxFile(input: {
    readonly from: string;
    readonly to: string;
    readonly subject: string;
    readonly body: string;
    readonly scope?: string;
    readonly action?: string;
    readonly consentRef?: string;
  }): TowerInboxItem {
    this.ensureDirs();
    const sentAt = new Date().toISOString();
    const dateStamp = sentAt.slice(0, 10).replaceAll("-", "");
    const id = `${dateStamp}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const fileName = `${id}-${slugifyTitle(input.from)}-${slugifyTitle(input.to)}-${slugifyTitle(input.subject) || "msg"}.md`;
    const filePath = join(this.inboxDir, fileName);
    const metaLines = [
      "---",
      `messageId: ${id}`,
      `from: ${input.from}`,
      `to: ${input.to}`,
      `subject: ${JSON.stringify(input.subject)}`,
      `sentAt: ${sentAt}`,
      ...(input.scope ? [`scope: ${input.scope}`] : []),
      ...(input.action ? [`action: ${input.action}`] : []),
      ...(input.consentRef ? [`consentRef: ${input.consentRef}`] : []),
      "---",
      "",
      input.body,
      "",
    ];
    writeFileSync(filePath, metaLines.join("\n"), "utf8");
    return {
      messageId: id,
      file: fileName,
      from: input.from,
      to: input.to,
      subject: input.subject,
      sentAt,
      scope: input.scope,
      action: input.action,
      consentRef: input.consentRef,
      body: input.body,
    };
  }

  private readAllInbox(): TowerInboxItem[] {
    if (!existsSync(this.inboxDir)) return [];
    const files = readdirSync(this.inboxDir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse();
    const items: TowerInboxItem[] = [];
    for (const file of files) {
      const raw = readFileSync(join(this.inboxDir, file), "utf8");
      const parsed = parseFrontmatter(raw);
      items.push({
        messageId: parsed.meta["messageId"] ?? file,
        file,
        from: parsed.meta["from"] ?? "unknown",
        to: parsed.meta["to"] ?? "tower",
        subject: unquote(parsed.meta["subject"] ?? ""),
        sentAt: parsed.meta["sentAt"] ?? "",
        scope: parsed.meta["scope"],
        action: parsed.meta["action"],
        consentRef: parsed.meta["consentRef"],
        body: parsed.body,
      });
    }
    return items;
  }

  private ackIdsFor(state: TowerState, callerName: string): Set<string> {
    if (callerName === "tower") return new Set(state.inboxAckIds ?? []);
    const entry = state.roster.agents.find((a) => a.name === callerName);
    return new Set(entry?.inboxAckIds ?? []);
  }

  private isVisibleTo(item: TowerInboxItem, callerName: string): boolean {
    if (callerName === "tower") return true;
    return item.to === callerName || item.to === "all";
  }

  countUnreadInbox(state: TowerState, callerName: string): number {
    const acked = this.ackIdsFor(state, callerName);
    return this.readAllInbox().filter(
      (item) => this.isVisibleTo(item, callerName) && !acked.has(item.messageId),
    ).length;
  }

  async readInbox(
    callerName: string,
    options: { readonly limit?: number; readonly includeRead?: boolean } = {},
  ): Promise<{ readonly items: readonly TowerInboxItem[]; readonly remainingUnread: number }> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const limit = options.limit ?? DEFAULT_INBOX_LIMIT;
      const includeRead = options.includeRead === true;
      const acked = this.ackIdsFor(state, callerName);
      const visible = this.readAllInbox().filter((item) => this.isVisibleTo(item, callerName));
      const matching = includeRead ? visible : visible.filter((item) => !acked.has(item.messageId));
      const page = matching.slice(0, limit);

      for (const item of page) acked.add(item.messageId);
      const nextAckIds = [...acked];
      if (callerName === "tower") {
        this.writeState({ ...state, inboxAckIds: nextAckIds });
      } else {
        const nextAgents = state.roster.agents.map((a) =>
          a.name === callerName
            ? { ...a, lastInboxReadAt: new Date().toISOString(), inboxAckIds: nextAckIds }
            : a,
        );
        this.writeState({ ...state, roster: { agents: nextAgents } });
      }

      const remainingUnread = visible.filter((item) => !acked.has(item.messageId)).length;
      return { items: page, remainingUnread };
    });
  }

  /** Peeks inbox messages without marking them as read. */
  async listInbox(
    callerName: string,
    options: { readonly limit?: number; readonly includeRead?: boolean } = {},
  ): Promise<readonly TowerInboxItem[]> {
    const state = this.readState();
    if (!state) throw new Error("Tower is not initialized.");
    const limit = options.limit ?? DEFAULT_INBOX_LIMIT;
    const includeRead = options.includeRead === true;
    const acked = this.ackIdsFor(state, callerName);
    const visible = this.readAllInbox().filter((item) => this.isVisibleTo(item, callerName));
    const matching = includeRead ? visible : visible.filter((item) => !acked.has(item.messageId));
    return matching.slice(0, limit);
  }

  /** Marks specific inbox message ids as read and returns the remaining unread count. */
  async ackInbox(
    callerName: string,
    messageIds: readonly string[],
  ): Promise<{ readonly remaining: number }> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const acked = this.ackIdsFor(state, callerName);
      let changed = false;
      for (const id of messageIds) {
        if (!acked.has(id)) {
          acked.add(id);
          changed = true;
        }
      }
      if (changed) {
        const nextAckIds = [...acked];
        if (callerName === "tower") {
          this.writeState({ ...state, inboxAckIds: nextAckIds });
        } else {
          const nextAgents = state.roster.agents.map((a) =>
            a.name === callerName
              ? { ...a, lastInboxReadAt: new Date().toISOString(), inboxAckIds: nextAckIds }
              : a,
          );
          this.writeState({ ...state, roster: { agents: nextAgents } });
        }
      }
      const visible = this.readAllInbox().filter((item) => this.isVisibleTo(item, callerName));
      const remaining = visible.filter((item) => !acked.has(item.messageId)).length;
      return { remaining };
    });
  }

  async completeMission(
    caller: { readonly name: string; readonly kind: "worker" | "reviewer" | "tower"; readonly missionId?: string },
    input: { readonly report: string; readonly keyArtifacts?: readonly string[]; readonly sessionId: SessionId },
  ): Promise<string> {
    return this.withLock(async () => {
      if (caller.kind !== "worker") {
        throw new Error("TowerComplete can only be called by a tower worker (not tower or reviewers).");
      }
      const state = this.readState();
      if (!state) {
        if (this.isStateLost()) {
          const recovered = this.recoverMinimalState(input.sessionId);
          this.writeInboxFile({
            from: caller.name,
            to: "tower",
            subject: `[degraded-completion] ${caller.name}`,
            action: "degraded-completion",
            body: input.report,
          });
          return `Tower state was lost and minimally recovered (recoveredAt=${recovered.recoveredAt}). Delivered degraded completion report to tower.`;
        }
        throw new Error("Tower is not initialized.");
      }

      const missionIdx = state.missions.findIndex(
        (m) => m.id === caller.missionId || m.owner === caller.name,
      );
      if (missionIdx === -1) {
        throw new Error(`No mission assigned to worker "${caller.name}".`);
      }
      const mission = state.missions[missionIdx]!;
      const openTasks = mission.tasks.filter((t) => !t.done && !t.dropped);
      if (openTasks.length > 0) {
        throw new Error(
          `Cannot complete ${mission.id}: ${String(openTasks.length)} open task(s) remain.`,
        );
      }
      if (mission.blockers.length > 0) {
        throw new Error(`Cannot complete ${mission.id}: blockers remain.`);
      }
      const unread = this.countUnreadInbox(state, caller.name);
      if (unread > 0) {
        throw new Error(
          `Cannot complete ${mission.id}: ${String(unread)} unread inbox message(s). Read TowerInbox first.`,
        );
      }

      const changed = await this.assertDiffMatchesKind(state, mission);
      const tip = (await revParse(this.repoRoot, mission.branch)) ?? "";
      let extraCount = 0;

      if (mission.kind === "artifact") {
        const keys = input.keyArtifacts ?? [];
        if (keys.length === 0) {
          throw new Error("Artifact mission TowerComplete requires non-empty key_artifacts.");
        }
        const changedSet = new Set(changed);
        for (const keyPath of keys) {
          if (!changedSet.has(keyPath)) {
            throw new Error(`key_artifact "${keyPath}" is not in committed branch diff.`);
          }
          if (!(await fileExistsAtRef(this.repoRoot, tip, keyPath))) {
            throw new Error(`key_artifact "${keyPath}" does not exist as a file at tip ${tip.slice(0, 7)}.`);
          }
          if (!mission.scope.some((glob) => matchGlob(keyPath, glob))) {
            throw new Error(`key_artifact "${keyPath}" is outside mission scope.`);
          }
        }
        extraCount = Math.max(0, changed.length - keys.length);
      }

      const updatedMission: TowerMission = {
        ...mission,
        status: "completed",
        completionTip: tip,
        ...(input.keyArtifacts ? { keyArtifacts: [...input.keyArtifacts] } : {}),
      };
      const nextMissions = [...state.missions];
      nextMissions[missionIdx] = updatedMission;
      this.writeState({ ...state, missions: nextMissions });
      this.writeMissionFile(updatedMission);

      const action =
        mission.kind === "survey"
          ? "survey-summary"
          : mission.kind === "artifact"
            ? "acceptance-request"
            : "review-request";
      const artifactLines =
        mission.kind === "artifact"
          ? `\n\nKey artifacts:\n${(input.keyArtifacts ?? []).map((p) => `- ${p}`).join("\n")}\nAdditional committed files: ${String(extraCount)}\nCompletion tip: ${tip}`
          : "";

      this.writeInboxFile({
        from: caller.name,
        to: "tower",
        subject: `[${action}] ${mission.id} (${mission.branch})`,
        scope: mission.id,
        action,
        body: `${input.report}${artifactLines}`,
      });
      this.appendActivity(`TowerComplete ${mission.id} by ${caller.name} (${action}, tip=${tip.slice(0, 7)})`);
      return `Mission ${mission.id} marked completed (${action} stored, tip=${tip.slice(0, 7)}).`;
    });
  }

  readReviews(branch?: string): TowerReviewInfo[] {
    if (!existsSync(this.reviewsDir)) return [];
    const files = readdirSync(this.reviewsDir)
      .filter((f) => f.endsWith(".md"))
      .sort();
    const reviews: TowerReviewInfo[] = [];
    for (const file of files) {
      const fullPath = join(this.reviewsDir, file);
      const raw = readFileSync(fullPath, "utf8");
      const parsed = parseFrontmatter(raw);
      const target = parsed.meta["target"] ?? "";
      if (branch !== undefined && target !== branch) continue;
      reviews.push({
        reviewer: parsed.meta["reviewer"] ?? "unknown",
        target,
        round: Number(parsed.meta["round"] ?? "1"),
        status: parsed.meta["status"] ?? "",
        merge: parsed.meta["merge"] ?? "",
        reviewedCommit: parsed.meta["reviewedCommit"] ?? "",
        date: parsed.meta["date"] ?? "",
        file,
        mtimeMs: statSync(fullPath).mtimeMs,
        mission: parsed.meta["mission"],
      });
    }
    return reviews.sort((a, b) => a.round - b.round || a.mtimeMs - b.mtimeMs);
  }

  async submitReview(
    caller: { readonly name: string; readonly isTower: boolean; readonly reviewTarget?: string },
    input: {
      readonly target: string;
      readonly status: string;
      readonly merge: TowerReviewMerge;
      readonly findings: string;
      readonly checks?: readonly string[];
      readonly decision: string;
      readonly acceptanceTip?: string;
    },
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      if (!caller.isTower && caller.reviewTarget !== input.target) {
        throw new Error(`Reviewer "${caller.name}" is assigned to "${caller.reviewTarget}", not "${input.target}".`);
      }
      if (!(await branchExists(this.repoRoot, input.target))) {
        throw new Error(`Review target branch "${input.target}" does not exist.`);
      }

      const tip = (await revParse(this.repoRoot, input.target)) ?? "";
      const missionIdx = state.missions.findIndex(
        (m) => m.branch === input.target && m.status !== "merged" && m.status !== "abandoned",
      );
      const mission = missionIdx !== -1 ? state.missions[missionIdx] : undefined;

      if (mission?.kind === "artifact" && caller.isTower && input.status === "clean" && input.merge === "merge") {
        if (!input.acceptanceTip || input.acceptanceTip !== tip || mission.completionTip !== tip) {
          throw new Error(
            `Artifact acceptance requires acceptance_tip matching completionTip and branch tip (${tip.slice(0, 7)}).`,
          );
        }
      }

      const existingByReviewer = this.readReviews(input.target).filter((r) => r.reviewer === caller.name);
      const round = existingByReviewer.length + 1;
      if (round > MAX_REVIEW_ROUNDS) {
        throw new Error(`Exceeded maximum ${String(MAX_REVIEW_ROUNDS)} review rounds for ${caller.name}.`);
      }

      const date = new Date().toISOString();
      const fileName = `review-${slugifyTitle(input.target)}-${slugifyTitle(caller.name)}-r${String(round)}.md`;
      const content = [
        "---",
        `reviewer: ${caller.name}`,
        `target: ${input.target}`,
        `round: ${String(round)}`,
        `status: ${input.status}`,
        `merge: ${input.merge}`,
        `reviewedCommit: ${tip}`,
        `date: ${date}`,
        ...(mission ? [`mission: ${mission.id}`] : []),
        "---",
        "",
        "## Decision",
        "",
        input.decision,
        "",
        "## Findings",
        "",
        input.findings,
        "",
        ...(input.checks && input.checks.length > 0
          ? ["## Checks", "", ...input.checks.map((c) => `- [x] ${c}`), ""]
          : []),
      ].join("\n");
      writeFileSync(join(this.reviewsDir, fileName), content, "utf8");

      const recipients: string[] = [];
      if (input.status === "clean") {
        this.writeInboxFile({
          from: caller.name,
          to: "tower",
          subject: `[review-clean] ${input.target} (r${String(round)})`,
          scope: mission?.id,
          action: "review-result",
          body: `${input.decision}\n\nFindings:\n${input.findings}`,
        });
        recipients.push("tower");
      } else {
        if (mission && mission.status === "completed") {
          const nextMissions = [...state.missions];
          nextMissions[missionIdx] = { ...mission, status: "active" };
          this.writeState({ ...state, missions: nextMissions });
          this.writeMissionFile(nextMissions[missionIdx]!);
        }
        if (mission?.owner && mission.status !== "merged" && mission.status !== "abandoned") {
          this.writeInboxFile({
            from: caller.name,
            to: mission.owner,
            subject: `[review-${input.status}] ${input.target} (r${String(round)})`,
            scope: mission.id,
            action: "review-result",
            body: `${input.decision}\n\nFindings:\n${input.findings}`,
          });
          recipients.push(mission.owner);
        }
        this.writeInboxFile({
          from: caller.name,
          to: "tower",
          subject: `[review-${input.status}] ${input.target} (r${String(round)})`,
          scope: mission?.id,
          action: "review-result",
          body: `${input.decision}\n\nFindings:\n${input.findings}`,
        });
        recipients.push("tower");
      }

      this.appendActivity(`TowerReview ${fileName} status=${input.status} merge=${input.merge}`);
      return `Review recorded: ${fileName}\nRecipients notified: ${recipients.join(", ")}\nGate: ${input.status === "clean" && input.merge === "merge" ? "merge-ready at tip " + tip.slice(0, 7) : "not approved for merge"}`;
    });
  }

  async fileFinding(
    callerName: string,
    input: {
      readonly type: TowerFindingType;
      readonly title: string;
      readonly severity?: TowerFindingSeverity;
      readonly summary: string;
      readonly location?: string;
      readonly details: string;
      readonly suggestedFix: string;
    },
  ): Promise<string> {
    return this.withLock(async () => {
      this.ensureDirs();
      const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
      const fileName = `${stamp}-${slugifyTitle(callerName)}-${input.type}-${slugifyTitle(input.title)}.md`;
      const content = [
        `# [${input.type}] ${input.title}`,
        "",
        `- Author: ${callerName}`,
        `- Severity: ${input.severity ?? "medium"}`,
        ...(input.location ? [`- Location: ${input.location}`] : []),
        "",
        "## Summary",
        "",
        input.summary,
        "",
        "## Details",
        "",
        input.details,
        "",
        "## Suggested Fix",
        "",
        input.suggestedFix,
        "",
      ].join("\n");
      writeFileSync(join(this.findingsDir, fileName), content, "utf8");
      this.writeInboxFile({
        from: callerName,
        to: "tower",
        subject: `[finding:${input.type}] ${input.title}`,
        action: "finding",
        body: `${input.summary}\n\nFile: .tower/comms/findings/${fileName}`,
      });
      this.appendActivity(`TowerFinding ${fileName} by ${callerName}`);
      return `Finding filed: .tower/comms/findings/${fileName}`;
    });
  }

  async observeMission(
    state: TowerState,
    mission: TowerMission,
    getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown",
  ) {
    const baseTip = (await revParse(this.repoRoot, state.base)) ?? "";
    const headTip = (await revParse(this.repoRoot, "HEAD")) ?? "";
    const checkedOutBranch = await currentBranch(this.repoRoot);
    const baseDirtyFiles = await dirtyFiles(this.repoRoot);
    const exists = await branchExists(this.repoRoot, mission.branch);
    let branch: TowerMissionGitObservations["branch"];
    if (exists) {
      const tip = (await revParse(this.repoRoot, mission.branch)) ?? "";
      const baseIsAncestor = await isAncestor(this.repoRoot, state.base, mission.branch);
      const diffBase = await this.diffBaseForMission(state, mission);
      const changedFiles = await changedFilesBetween(this.repoRoot, diffBase, mission.branch);
      const mergeTouchedFiles = await changedFilesBetween(this.repoRoot, state.base, mission.branch);
      branch = { tip, baseIsAncestor, diffBase, changedFiles, mergeTouchedFiles };
    }
    const observations: TowerMissionGitObservations = {
      baseTip,
      headTip,
      checkedOutBranch,
      baseDirtyFiles,
      branch,
    };
    const workers: TowerMissionWorkerRuntime[] = state.roster.agents
      .filter((a) => a.missionId === mission.id && a.diedAt === undefined)
      .map((a) => ({
        agentId: a.agentId,
        name: a.name,
        status: getWorkerStatus(a.agentId),
      }));
    const reviews = this.readReviews(mission.branch);
    return evaluateMissionGate({ state, mission, reviews, workers, observations });
  }

  async rebaseMission(
    missionId: string,
    getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown",
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const idx = state.missions.findIndex((m) => m.id === missionId);
      if (idx === -1) throw new Error(`Mission "${missionId}" not found.`);
      const mission = state.missions[idx]!;
      const busyWorkers = state.roster.agents.filter(
        (a) => a.missionId === mission.id && a.diedAt === undefined && getWorkerStatus(a.agentId) === "busy",
      );
      if (busyWorkers.length > 0) {
        throw new Error(
          `Cannot rebase ${mission.id}: worker(s) ${busyWorkers.map((w) => w.name).join(", ")} are mid-turn.`,
        );
      }

      return this.withBranchLease(mission.branch, async () => {
        const worktreeAbs = join(this.repoRoot, mission.worktree);
        await ensureWorktree(this.repoRoot, worktreeAbs, mission.branch);
        const res = await rebaseWorktreeOnto(worktreeAbs, state.base);
        if (!res.ok) {
          if (res.isConflict) {
            const nextMissions = [...state.missions];
            nextMissions[idx] = {
              ...mission,
              status: "blocked",
              blockers: [
                ...mission.blockers,
                `Rebase conflict onto ${state.base}: ${res.conflictFiles.join(", ") || res.error}`,
              ],
            };
            this.writeState({ ...state, missions: nextMissions });
            this.writeMissionFile(nextMissions[idx]!);
          }
          throw new Error(
            res.isConflict
              ? `Rebase conflicted (${res.conflictFiles.join(", ") || "unmerged paths"}) and was aborted; mission ${mission.id} marked blocked.`
              : res.error,
          );
        }

        const nextMissions = [...state.missions];
        nextMissions[idx] = {
          ...mission,
          lastRebase: { fromCommit: res.fromCommit, toCommit: res.toCommit },
        };
        this.writeState({ ...state, missions: nextMissions });
        this.appendActivity(
          `TowerRebase ${mission.id} (${mission.branch}) onto ${state.base} (${res.fromCommit.slice(0, 7)} -> ${res.toCommit.slice(0, 7)})`,
        );
        return mission.kind === "artifact"
          ? `Rebased ${mission.id} onto ${state.base}. Artifact missions require fresh TowerComplete and TowerReview acceptance at ${res.toCommit.slice(0, 7)}.`
          : `Rebased ${mission.id} onto ${state.base} (${res.fromCommit.slice(0, 7)} -> ${res.toCommit.slice(0, 7)}). Clean rebase waives re-review for build missions.`;
      });
    });
  }

  async mergeBranch(
    branch: string,
    getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown",
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const idx = state.missions.findIndex(
        (m) => m.branch === branch && m.status !== "merged" && m.status !== "abandoned",
      );
      if (idx === -1) {
        throw new Error(`No open mission found for branch "${branch}".`);
      }
      const mission = state.missions[idx]!;
      return this.withBranchLease(branch, async () => {
        const gate = await this.observeMission(state, mission, getWorkerStatus);
        if (!gate.ready) {
          throw new Error(gate.blocks.map((b) => b.message).join("\n"));
        }

        let mergeCommit = "";
        if (!gate.noop) {
          const merged = await mergeBranchNoFf(
            this.repoRoot,
            mission.branch,
            `Merge ${mission.branch} (${mission.id}: ${mission.title})`,
          );
          if (!merged.ok) {
            throw new Error(`Git merge conflict/failure (aborted cleanly): ${merged.error}`);
          }
          mergeCommit = merged.commit;
        }

        const nextMissions = [...state.missions];
        nextMissions[idx] = { ...mission, status: "merged" };
        const updatedState = { ...state, missions: nextMissions };
        this.writeState(updatedState);
        this.writeMissionFile(nextMissions[idx]!);
        this.appendActivity(
          `TowerMerge ${mission.id} (${mission.branch})${gate.noop ? " [survey no-op]" : ` -> ${mergeCommit.slice(0, 7)}`}`,
        );

        const openSiblings = nextMissions
          .filter((m) => m.status !== "merged" && m.status !== "abandoned" && m.kind !== "survey")
          .map((m) => m.branch);
        const conflicting = gate.noop
          ? []
          : await listConflictingBranches(this.repoRoot, state.base, openSiblings);
        const allClosed = nextMissions.every(
          (m) => m.status === "merged" || m.status === "abandoned",
        );

        const lines = [
          gate.noop
            ? `Survey mission ${mission.id} closed (zero-diff no-op).`
            : `Merged ${mission.id} (${mission.branch}) into ${state.base} (${mergeCommit.slice(0, 7)}).`,
        ];
        if (conflicting.length > 0) {
          lines.push(`Conflicting sibling branches needing rebase: ${conflicting.join(", ")}`);
        }
        if (allClosed) {
          lines.push("All missions are now closed. Workspace is ready for TowerTeardown.");
        }
        return lines.join("\n");
      });
    });
  }

  async teardown(
    options: { readonly force?: boolean; readonly exclude?: readonly string[]; readonly dryRun?: boolean },
    isAgentRunning: (agentId: KimiSubagentId) => boolean,
  ): Promise<string> {
    return this.withLock(async () => {
      const state = this.readState();
      if (!state) throw new Error("Tower is not initialized.");
      const excluded = new Set(options.exclude ?? []);
      const registered = await listWorktrees(this.repoRoot);
      const lines: string[] = [];

      for (const mission of state.missions) {
        const wtName = basename(mission.worktree);
        const wtAbs = resolve(this.repoRoot, mission.worktree);
        if (!registered.has(wtAbs) && !existsSync(wtAbs)) {
          lines.push(`${mission.worktree}: already removed`);
          continue;
        }
        const liveAgent = state.roster.agents.find(
          (a) => a.missionId === mission.id && a.diedAt === undefined && isAgentRunning(a.agentId),
        );
        if (liveAgent) {
          lines.push(`${mission.worktree}: kept (live agent: ${liveAgent.name})`);
          continue;
        }
        if (excluded.has(wtName) || excluded.has(mission.worktree)) {
          lines.push(`${mission.worktree}: kept (excluded)`);
          continue;
        }
        const dirty = existsSync(wtAbs) ? await dirtyFiles(wtAbs) : [];
        if (dirty.length > 0 && !options.force) {
          lines.push(`${mission.worktree}: kept (uncommitted changes)`);
          continue;
        }
        if (options.dryRun) {
          lines.push(`${mission.worktree}: would remove${dirty.length > 0 ? " (force)" : ""}`);
          continue;
        }
        await removeWorktree(this.repoRoot, wtAbs, options.force === true);
        lines.push(`${mission.worktree}: removed`);
      }

      if (!options.dryRun) {
        this.appendActivity("TowerTeardown completed");
      }
      return lines.length > 0 ? lines.join("\n") : "No mission worktrees to tear down.";
    });
  }

  async readStatus(
    callerName: string,
    active: boolean,
    limit: number,
    getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown",
  ): Promise<string> {
    const state = this.readState();
    if (!state) {
      if (this.isStateLost()) {
        return active
          ? "Tower mode: ON\nTower state was lost: .tower/comms/state.json is missing while .tower/ survives."
          : "Tower mode: OFF";
      }
      return active ? "Tower mode: ON\nTower is not initialized." : "Tower mode: OFF";
    }

    const missions = state.missions.slice(-limit).reverse();
    const roster = state.roster.agents.slice(-limit).reverse();
    const openMissions = state.missions.filter(
      (m) => m.status !== "merged" && m.status !== "abandoned",
    );
    const gateLines: string[] = [];
    for (const m of openMissions.slice(-limit)) {
      const gate = await this.observeMission(state, m, getWorkerStatus);
      gateLines.push(
        gate.ready
          ? `  ${m.id} ${m.branch} — READY${gate.noop ? " (zero-diff no-op)" : ""}`
          : `  ${m.id} ${m.branch} — BLOCKED: ${gate.blocks.map((b) => b.reason).join(", ")}`,
      );
    }
    const awaitingSpawn = state.missions
      .filter((m) => m.status === "planned" && !m.owner)
      .slice(-limit)
      .map((m) => `  ${m.id} ${m.title} (${m.branch})`);

    return [
      active ? "Tower status — ON" : "Tower mode: OFF",
      `Base: ${state.base} (mode: ${state.mode}) · You are: ${callerName}`,
      ...(state.recoveredAt ? [`State recoveredAt: ${state.recoveredAt}`] : []),
      "Missions:",
      ...(missions.length > 0
        ? missions.map(
            (m) => `  ${m.id} ${m.title} — ${m.status} · owner ${m.owner ?? "—"} · ${m.branch} · kind ${m.kind}`,
          )
        : ["  (none)"]),
      "Roster:",
      ...(roster.length > 0
        ? roster.map((a) => `  ${a.name} (${a.kind}) — ${a.missionId ?? a.reviewTarget ?? "?"} · ${a.agentId}${a.diedAt ? ` · died ${a.deathStatus ?? "unknown"}` : ""}`)
        : ["  (none)"]),
      "Review gate:",
      ...(gateLines.length > 0 ? gateLines : ["  (no open missions)"]),
      ...(awaitingSpawn.length > 0 ? ["Awaiting spawn:", ...awaitingSpawn] : []),
      `Inbox: ${String(this.countUnreadInbox(state, callerName))} unread message(s)`,
      "Recent activity:",
      ...(this.recentActivity(limit).length > 0
        ? this.recentActivity(limit).map((l) => `  ${l}`)
        : ["  (empty)"]),
    ].join("\n");
  }

  private buildStateView(state: TowerState, includeClosed: boolean) {
    const openMissions = state.missions.filter(
      (m) => m.status !== "merged" && m.status !== "abandoned",
    );
    const openMissionIds = new Set(openMissions.map((m) => m.id));
    const missions = includeClosed ? state.missions : openMissions;
    const agents = includeClosed
      ? state.roster.agents
      : state.roster.agents.filter(
          (a) => !a.diedAt || (a.missionId !== undefined && openMissionIds.has(a.missionId)),
        );
    return {
      base: state.base,
      mode: state.mode,
      ...(state.recoveredAt ? { recoveredAt: state.recoveredAt } : {}),
      missions,
      roster: { agents },
      missionCounts: {
        total: state.missions.length,
        open: openMissions.length,
        closed: state.missions.length - openMissions.length,
      },
      rosterCounts: {
        total: state.roster.agents.length,
        shown: agents.length,
      },
    };
  }

  async readStructuredMissions(options: {
    readonly callerName: string;
    readonly includeClosed?: boolean;
  }) {
    const state = this.readState();
    if (!state) throw new Error("Tower is not initialized.");
    return {
      ...this.buildStateView(state, options.includeClosed === true),
      caller: options.callerName,
    };
  }

  async readStructuredGate(options: {
    readonly missionId?: string;
    readonly getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown";
  }) {
    const state = this.readState();
    if (!state) throw new Error("Tower is not initialized.");
    if (options.missionId !== undefined) {
      const mission = state.missions.find((m) => m.id === options.missionId);
      if (!mission) throw new Error(`Unknown mission "${options.missionId}".`);
      return this.observeMission(state, mission, options.getWorkerStatus);
    }
    const openMissions = state.missions.filter(
      (m) => m.status !== "merged" && m.status !== "abandoned",
    );
    return Promise.all(openMissions.map((m) => this.observeMission(state, m, options.getWorkerStatus)));
  }

  async readStructuredStatus(options: {
    readonly callerName: string;
    readonly active: boolean;
    readonly includeClosed?: boolean;
    readonly getWorkerStatus: (agentId: KimiSubagentId) => "idle" | "busy" | "unknown";
  }) {
    const state = this.readState();
    if (!state) {
      return {
        initialized: false,
        ...(this.isStateLost() ? { stateLost: true } : {}),
        active: options.active,
        caller: options.callerName,
        missions: [],
        roster: { agents: [] },
        missionCounts: { total: 0, open: 0, closed: 0 },
        rosterCounts: { total: 0, shown: 0 },
        gate: [],
        inbox: { unread: 0, total: 0 },
        recentActivity: [],
      };
    }

    const view = this.buildStateView(state, options.includeClosed === true);
    const openMissions = state.missions.filter(
      (m) => m.status !== "merged" && m.status !== "abandoned",
    );
    const gate = await Promise.all(
      openMissions.map((m) => this.observeMission(state, m, options.getWorkerStatus)),
    );
    const visibleInbox = this.readAllInbox().filter((item) =>
      this.isVisibleTo(item, options.callerName),
    );
    const unread = this.countUnreadInbox(state, options.callerName);

    return {
      initialized: true,
      active: options.active,
      caller: options.callerName,
      ...view,
      gate,
      inbox: { unread, total: visibleInbox.length },
      recentActivity: this.recentActivity(DEFAULT_INBOX_LIMIT),
    };
  }

  private formatMissionView(m: TowerMission): string {
    return [
      `${m.id} (${m.kind}) — ${m.title}`,
      `Status: ${m.status} · Owner: ${m.owner ?? "unassigned"} · Branch: ${m.branch}`,
      `Scope: ${m.scope.join(", ")}`,
      `Tasks:\n${m.tasks.map((t) => `  [${t.done ? "x" : t.dropped ? "-" : " "}] ${t.text}`).join("\n") || "  (none)"}`,
      ...(m.blockers.length > 0 ? [`Blockers:\n${m.blockers.map((b) => `  - ${b}`).join("\n")}`] : []),
      ...(m.notes.length > 0 ? [`Notes:\n${m.notes.map((n) => `  - ${n}`).join("\n")}`] : []),
    ].join("\n");
  }
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 48);
}

function unquote(value: string): string {
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value;
    }
  }
  return value;
}

function parseFrontmatter(raw: string): {
  readonly meta: Record<string, string>;
  readonly body: string;
} {
  if (!raw.startsWith("---\n")) return { meta: {}, body: raw.trim() };
  const end = raw.indexOf("\n---\n", 4);
  if (end === -1) return { meta: {}, body: raw.trim() };
  const header = raw.slice(4, end);
  const body = raw.slice(end + 5).trim();
  const meta: Record<string, string> = {};
  for (const line of header.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { meta, body };
}
