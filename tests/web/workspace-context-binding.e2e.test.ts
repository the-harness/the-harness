import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { AgentPresetRegistry } from "../../packages/agent-preset/src/index.ts";
import * as setups from "../../packages/agent-preset/src/setups.ts";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import { brand } from "../../packages/brand/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import { OsFsPath } from "../../packages/fs/src/index.ts";
import { HarnessIdentityService } from "../../packages/harness-identity/src/index.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import { TextBlock, UserMessage } from "../../packages/llm/src/index.ts";
import { SessionDigestService, SessionDigestStore } from "../../packages/session-digest/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { WorkspaceCatalog } from "../../packages/workspace-catalog/src/index.ts";
import type { WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";

it("restores missing workspace bindings without preparing another preset and retains saved context", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workspace-binding-"));
  const savedId = brand<SessionId>("saved");
  const newId = brand<SessionId>("new");
  const removedId = brand<WorkspaceId>("removed");
  const otherId = brand<WorkspaceId>("other");
  const prepare = vi.fn();
  const setup = vi.fn();
  const create = async () => {
    const root = di.Scope.createRoot();
    root.provideAll([di.createDescriptor(SqliteService, { path: join(directory, "chat.db") }), HarnessIdentityService, WorkspaceCatalog, SessionManager, SessionDigestStore, AgentPresetRegistry, LinkedTree]);
    root.setup(() => {
      di.inject(AgentPresetRegistry).usePreset({ id: "unrelated", name: "Unrelated", prepare, setup } as never);
      di.inject(SessionManager).hooks.setup.use(({ id }, next) => {
        di.useServices([di.createDescriptor(SessionDigestService, { id }), Context]);
        di.useSetup(() => {
          if (di.trackSetupDependency(() => di.inject(SessionManager).sessions.get(id)?.draft !== false)) return;
          setups.useAgentPresetSetup();
        });
        next();
      });
      setups.useAgentPresetPrepareHook();
    });
    await root.ready();
    return root;
  };
  let root = await create();
  try {
    const harnessId = root.get(HarnessIdentityService).id;
    root.get(WorkspaceCatalog).host.items.push({
      id: otherId,
      name: "Other",
      executors: [{ folders: [OsFsPath.create({ harnessId, path: tmpdir() })] }],
      defaultPresetId: brand<AgentPresetId>("unrelated"),
    });
    root.get(SessionDigestStore).initSession(savedId, removedId);
    await root.get(SessionManager).create({ id: savedId });
    const context = root.get(SessionManager).sessions.get(savedId)!.scope.get(Context);
    context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: "saved transcript" })] }));
    context.commit();
    await root.get(SqliteService).flush();
    const firstDb = root.get(SqliteService);
    root.dispose();
    await firstDb.close();
    root = await create();
    const session = root.get(SessionManager).sessions.get(savedId)!.scope;
    await session.ready();
    const entries = [];
    for await (const entry of session.get(Context).readBackward()) entries.push(entry);
    expect(entries).toHaveLength(1);
    expect(prepare).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
    expect(root.get(WorkspaceCatalog).resolve(removedId)?.id).toBe("other");
    expect(root.get(WorkspaceCatalog).resolveBinding(removedId)).toBeUndefined();
    expect(root.get(WorkspaceCatalog).resolveBinding(undefined)?.id).toBe("other");
    await root.get(SessionManager).create({ id: newId, draft: true });
    expect(prepare).toHaveBeenCalled();
  } finally {
    const db = root.get(SqliteService);
    root.dispose();
    await db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
