import { brand } from "@harness/brand";
import { describe, expect, it } from "vite-plus/test";
import * as teamMod from "../../packages/agent-team/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessionMod from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as runtimeMod from "../../packages/session-runtime/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";

describe("AgentTeamService disposal order", () => {
  it("disposes a child member scope cleanly when the root session scope is already disposed", async () => {
    const scopes = new Map<SessionId, di.Scope>();
    class FakeSessionRuntimeManager {
      scopeOf(id: SessionId): di.Scope | undefined {
        return scopes.get(id);
      }
      async acquire(id: SessionId): Promise<{ scope: di.Scope; [Symbol.dispose](): void }> {
        return {
          scope: scopes.get(id) ?? host,
          [Symbol.dispose]() {},
        };
      }
    }
    Object.setPrototypeOf(
      FakeSessionRuntimeManager.prototype,
      runtimeMod.SessionRuntimeManager.prototype,
    );
    Object.setPrototypeOf(FakeSessionRuntimeManager, runtimeMod.SessionRuntimeManager);

    const host = di.Scope.createRoot();
    host.provideAll([
      di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
      sessionMod.SessionManager,
      digestMod.SessionDigestStore,
      [
        runtimeMod.SessionRuntimeManager,
        FakeSessionRuntimeManager as unknown as typeof runtimeMod.SessionRuntimeManager,
      ],
    ]);

    try {
      await host.ready();
      const sessions = host.get(sessionMod.SessionManager);
      const rootId = brand<SessionId>("team-root-dispose-order");
      await sessions.create(rootId);

      const rootScope = host.createChild(`session:${rootId}`);
      scopes.set(rootId, rootScope);
      rootScope.provideAll([
        di.createDescriptor(digestMod.SessionDigestService, { id: rootId }),
        teamMod.AgentTeamService,
      ]);
      await rootScope.ready();

      const child = await rootScope.get(teamMod.AgentTeamService).spawn({ name: "worker-1" });
      const childScope = host.createChild(`session:${child.id}`);
      scopes.set(child.id, childScope);
      childScope.provideAll([
        di.createDescriptor(digestMod.SessionDigestService, { id: child.id }),
        teamMod.AgentTeamService,
      ]);
      await childScope.ready();

      // Simulate server shutdown / Vite restart disposing the root session scope while
      // SessionRuntimeManager.scopeOf(rootId) still returns the disposed scope reference.
      rootScope.dispose();
      expect(rootScope.isDisposed).toBe(true);
      expect(() => childScope.dispose()).not.toThrow();
    } finally {
      host.dispose();
    }
  });
});
