import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as archiveMod from "../../packages/session-archive/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as digestTypes from "../../packages/session-digest/src/types.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("publishes newly archived sessions to live SessionArchiveService subscribers without throwing", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "session-archive-live-sync-"));
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });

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
    rmSync(workDir, { recursive: true, force: true });
  }
});
