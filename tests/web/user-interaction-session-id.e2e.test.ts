import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import * as web from "../../apps/web/src/server/scope.ts";
import * as fsMod from "../../packages/fs/src/index.ts";
import * as identityMod from "../../packages/harness-identity/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as digestTypes from "../../packages/session-digest/src/types.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as interactionMod from "../../packages/user-interaction/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("registers SessionInteractionService requests under the bare sessionId instead of CurrentScope id", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "user-interaction-session-id-"));
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });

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
    rmSync(workDir, { recursive: true, force: true });
  }
});
