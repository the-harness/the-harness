import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { afterAll, describe, expect, it } from "vite-plus/test";
import * as teamMod from "../../packages/agent-team/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as archiveMod from "../../packages/session-archive/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessionMod from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";

const tempDirs: string[] = [];

afterAll(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function createDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-agent-team-rehydrate-"));
  tempDirs.push(dir);
  return join(dir, "state.db");
}

function createHostScope(dbPath: string): di.Scope {
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqliteMod.SqliteService, { path: dbPath }),
    sessionMod.SessionManager,
    digestMod.SessionDigestStore,
    archiveMod.SessionArchiveService,
  ]);
  return root;
}

function createSessionScope(host: di.Scope, id: SessionId): di.Scope {
  const scope = host.createChild();
  scope.provideAll([
    di.createDescriptor(digestMod.SessionDigestService, { id }),
    teamMod.AgentTeamService,
  ]);
  return scope;
}

describe("AgentTeamService member rehydration", () => {
  it("rehydrates active team members across server restarts and skips archived members", async () => {
    const dbPath = createDbPath();
    const rootId = brand<SessionId>("team-root-1");
    let workerId: SessionId;
    let archivedWorkerId: SessionId;
    let grandchildId: SessionId;

    // First boot: spawn direct children + a grandchild, then archive one child.
    const host1 = createHostScope(dbPath);
    try {
      await host1.ready();
      const sessions1 = host1.get(sessionMod.SessionManager);
      const digestStore1 = host1.get(digestMod.SessionDigestStore);
      const archives1 = host1.get(archiveMod.SessionArchiveService);
      await sessions1.create(rootId);

      const rootSession1 = createSessionScope(host1, rootId);
      await rootSession1.ready();
      const rootTeam1 = rootSession1.get(teamMod.AgentTeamService);

      const worker = await rootTeam1.spawn({ name: "worker-a" });
      workerId = worker.id;
      const archivedWorker = await rootTeam1.spawn({ name: "worker-archived" });
      archivedWorkerId = archivedWorker.id;

      // Simulate grandchild spawned by worker-a with the same teamRootId.
      const workerSession1 = createSessionScope(host1, workerId);
      await workerSession1.ready();
      const workerTeam1 = workerSession1.get(teamMod.AgentTeamService);
      expect(workerTeam1.teamRootId).toBe(rootId);
      expect(workerTeam1.sessionName).toBe("worker-a");
      const grandchild = await workerTeam1.spawn({ name: "sub-reviewer" });
      grandchildId = grandchild.id;

      archives1.archive(archivedWorkerId);
      await digestStore1.flush();
      await host1.get(sqliteMod.SqliteService).flush();
    } finally {
      host1.dispose();
    }

    // Second boot: fresh Scope against the same SQLite DB must restore active members.
    const host2 = createHostScope(dbPath);
    try {
      await host2.ready();
      const rootSession2 = createSessionScope(host2, rootId);
      await rootSession2.ready();
      const rootTeam2 = rootSession2.get(teamMod.AgentTeamService);

      const members = rootTeam2.sessions();
      const byName = new Map(members.map((m) => [m.name, m.id]));

      expect(byName.get("coordinator")).toBe(rootId);
      expect(byName.get("worker-a")).toBe(workerId!);
      expect(byName.get("sub-reviewer")).toBe(grandchildId!);
      expect(byName.has("worker-archived")).toBe(false);

      expect(rootTeam2.get("worker-a")?.id).toBe(workerId!);
      expect(rootTeam2.get("sub-reviewer")?.id).toBe(grandchildId!);
      expect(rootTeam2.get("worker-archived")).toBeUndefined();
    } finally {
      host2.dispose();
    }
  });
});
