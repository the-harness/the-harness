import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("publishes newly archived sessions to live SessionArchiveService subscribers without throwing", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "session-archive-live-sync-"));
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");

  try {
    const [web, sessions, archiveMod, workspaces, fsMod, identityMod, digest, digestTypes] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-archive/src/index.ts")>(
        "/packages/session-archive/src/index.ts",
      ),
      modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>(
        "/packages/workspace-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      modules.load<typeof import("../../packages/harness-identity/src/index.ts")>(
        "/packages/harness-identity/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/types.ts")>(
        "/packages/session-digest/src/types.ts",
      ),
    ]);

    const root = web.createServerScope();
    try {
      await root.ready();
      const selfId = root.get(identityMod.HarnessIdentityService).id;
      const ws = {
        id: "ws-archive-sync" as never,
        name: "Archive Sync",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: workDir })] }],
      };
      root.get(workspaces.WorkspaceCatalog).host.items.push(ws);

      const sm = root.get(sessions.SessionManager);
      const archiveSvc = root.get(archiveMod.SessionArchiveService);

      const sessionId = "sess-archive-live-sync" as never;
      root
        .get(digest.SessionDigestStore)
        .get(sessionId)
        .set(digestTypes.sessionWorkspaceIdField, ws.id);
      await sm.create({ id: sessionId });
      await sm.sessions.get(sessionId)!.scope.ready();

      const frames: unknown[] = [];
      const unsubscribe = archiveSvc.host.subscribe((frame) => {
        frames.push(frame);
      });
      try {
        await archiveSvc.refresh();
        expect(archiveSvc.host.items).toEqual([]);

        archiveSvc.archive(sessionId);
        await expect
          .poll(() => archiveSvc.host.items.map((item) => item.id))
          .toEqual([sessionId]);
        expect(frames.length).toBeGreaterThan(0);

        await archiveSvc.unarchive(sessionId);
        await expect.poll(() => archiveSvc.host.items.length).toBe(0);
        expect(sm.sessions.has(sessionId)).toBe(true);

        await sm.remove(sessionId);
        expect(sm.sessions.has(sessionId)).toBe(false);
      } finally {
        unsubscribe();
      }
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
