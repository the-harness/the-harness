import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("registers SessionInteractionService requests under the bare sessionId instead of CurrentScope id", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "user-interaction-session-id-"));
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");

  try {
    const [web, sessions, workspaces, fsMod, identityMod, digest, digestTypes, interactionMod] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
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
      modules.load<typeof import("../../packages/user-interaction/src/index.ts")>(
        "/packages/user-interaction/src/index.ts",
      ),
    ]);

    const root = web.createServerScope();
    try {
      await root.ready();
      const selfId = root.get(identityMod.HarnessIdentityService).id;
      const ws = {
        id: brand<WorkspaceId>("ws-interaction"),
        name: "Interaction WS",
        executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: workDir })] }],
      };
      root.get(workspaces.WorkspaceCatalog).host.items.push(ws);

      const sm = root.get(sessions.SessionManager);
      const sessionId = brand<SessionId>("bare-session-id-123");
      root
        .get(digest.SessionDigestStore)
        .get(sessionId)
        .set(digestTypes.sessionWorkspaceIdField, ws.id);
      await sm.create({ id: sessionId });
      const session = sm.sessions.get(sessionId)!;
      await session.scope.ready();

      const host = root.get(interactionMod.InteractionHostService);
      const sessionInteraction = session.scope.get(interactionMod.SessionInteractionService);

      const pendingPromise = sessionInteraction.request(
        interactionMod.UserInputInteraction.create({
          questions: [
            {
              id: "approve",
              header: "Plan Approval",
              question: "Approve this plan?",
              options: [{ label: "Approve", description: "Proceed" }],
            },
          ],
        }),
      );

      const entries = host.active.items.get(sessionId) ?? [];
      expect(entries).toHaveLength(1);
      expect(entries[0]!.sessionId).toBe(sessionId);
      expect(host.active.items.get(brand<SessionId>(`session:${sessionId}`))).toBeUndefined();

      host.resolve(entries[0]!.id, { status: "submitted", data: { answers: { approve: "Approve" } } });
      const result = await pendingPromise;
      expect(result.status).toBe("submitted");
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
    rmSync(workDir, { recursive: true, force: true });
  }
});
