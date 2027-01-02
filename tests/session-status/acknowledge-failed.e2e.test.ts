import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it, vi } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as web from "../../apps/web/src/server/scope.ts";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as modelMod from "../../packages/model-selection/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as statusNode from "../../packages/session-status/src/index.ts";
import * as status from "../../packages/session-status/src/types.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
it("clears failed session status on acknowledge and keeps it cleared across reload", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "session-status-ack-failed-"));
  vi.stubEnv("HARNESS_DATA_DIR", directory);
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {

    const sessionId = brand<SessionId>("ack-failed-status");
    const runtime = web.createServerScope();
    const database = runtime.get(sqlite.SqliteService);
    try {
      await runtime.ready();
      const manager = runtime.get(sessions.SessionManager);
      await manager.create({ id: sessionId });
      const session = manager.sessions.get(sessionId)!;
      await session.scope.ready();
      const model = session.scope.get(modelMod.ModelSelectionService);
      vi.spyOn(model, "stream").mockImplementation(async function* () {
        throw new Error("boom");
      });

      await session.scope.get(agentLoop.AgentLoop).run();

      const host = runtime.get(statusNode.SessionStatusHostService);
      expect(host.active.items.get(sessionId)).toBeInstanceOf(status.FailedSessionStatus);
      expect(session.scope.get(contextMod.Context).state.get(agentLoop.StopField)).toBeDefined();

      await host.acknowledge(sessionId);
      expect(host.active.items.get(sessionId)).toBeUndefined();
      expect(session.scope.get(contextMod.Context).state.get(agentLoop.StopField)).toBeDefined();
      await database.flush();
    } finally {
      runtime.dispose();
      await database.close();
    }

    const reloaded = web.createServerScope();
    const reloadedDb = reloaded.get(sqlite.SqliteService);
    try {
      await reloaded.ready();
      const reloadedSession = reloaded.get(sessions.SessionManager).sessions.get(sessionId);
      expect(reloadedSession).toBeDefined();
      await reloadedSession!.scope.ready();
      const host = reloaded.get(statusNode.SessionStatusHostService);
      expect(host.active.items.get(sessionId)).toBeUndefined();
    } finally {
      reloaded.dispose();
      await reloadedDb.close();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
