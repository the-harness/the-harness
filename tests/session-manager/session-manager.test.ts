import { brand } from "@harness/brand";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type SessionManagerModule = typeof import("../../packages/session-manager/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ReactivityModule = typeof import("reactivity");

let harness: HarnessModules;
let di: DiModule;
let sessionManager: SessionManagerModule;
let sqlite: SqliteModule;
let reactivity: ReactivityModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [di, sessionManager, sqlite, reactivity] = await Promise.all([
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<SessionManagerModule>("/packages/session-manager/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ReactivityModule>("reactivity"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

async function createManager() {
  const disposed: string[] = [];
  let setups = 0;
  class Probe {
    readonly id: string;
    constructor(id: string) {
      this.id = id;
      reactivity.onScopeDispose(() => disposed.push(id));
    }
  }
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    sessionManager.SessionManager,
  ]);
  const manager = root.get(sessionManager.SessionManager);
  root.run(() =>
    manager.hooks.setup.use(({ id }, next) => {
      di.useSetup(() => {
        setups += 1;
        di.useServices([di.createDescriptor(Probe, id)]);
        di.inject(Probe);
      });
      next();
    }),
  );
  await root.ready();
  const create = (id: string) => manager.create({ id: brand<SessionId>(id), draft: true });
  return { root, manager, create, disposed, setups: () => setups, Probe };
}

describe("session manager scopes", () => {
  it("creates a session scope once and runs the session setups with its id", async () => {
    const { root, manager, create, setups, Probe } = await createManager();
    try {
      await create("a");
      const scope = manager.sessions.get(brand<SessionId>("a"))?.scope!;
      expect(scope.id).toBe("session:a");
      expect(scope.get(Probe).id).toBe("a");
      await create("a");
      expect(manager.sessions.get(brand<SessionId>("a"))?.scope).toBe(scope);
      expect(setups()).toBe(1);
    } finally {
      root.dispose();
    }
  });

  it("releases a session scope exactly once and ignores unknown ids", async () => {
    const { root, manager, create, disposed } = await createManager();
    try {
      await create("b");
      const scope = manager.sessions.get(brand<SessionId>("b"))?.scope!;
      manager.remove(brand<SessionId>("b"));
      manager.remove(brand<SessionId>("b"));
      manager.remove(brand<SessionId>("unknown"));
      expect(scope.isDisposed).toBe(true);
      expect(manager.sessions.get(brand<SessionId>("b"))?.scope).toBeUndefined();
      expect(disposed).toEqual(["b"]);
    } finally {
      root.dispose();
    }
  });

  it("disposes every remaining session when the owning scope is disposed", async () => {
    const { root, manager, create, disposed } = await createManager();
    await create("e");
    await create("e2");
    root.dispose();
    expect(disposed.slice().sort()).toEqual(["e", "e2"]);
    expect(manager.sessions.get(brand<SessionId>("e"))?.scope).toBeUndefined();
  });

  it("removes the catalog row when session setup fails before mounting", async () => {
    const { root, manager } = await createManager();
    const sqliteService = root.get(sqlite.SqliteService);
    try {
      root.run(() => {
        manager.hooks.setup.use(({ id }, next) => {
          if (id === "setup-failure") throw new Error("session setup failed");
          next();
        });
      });
      await expect(
        manager.create({ id: brand<SessionId>("setup-failure"), draft: true }),
      ).rejects.toThrow("session setup failed");
      const rows = await sqliteService.read<{ id: string }>(
        "SELECT id FROM session_catalog WHERE id = ?",
        "setup-failure",
      );
      expect(rows).toEqual([]);
      expect(manager.sessions.size).toBe(0);
    } finally {
      root.dispose();
    }
  });
});
