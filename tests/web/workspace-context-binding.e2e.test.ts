import { brand } from "@harness/brand";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("restores missing workspace bindings without preparing another preset and retains saved context", async () => {
  const modules = await createHarnessModules();
  const directory = mkdtempSync(join(tmpdir(), "workspace-binding-"));
  const load = <T>(path: string) => modules.load<T>(path);
  const di = await load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts");
  const { SessionManager } = await load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts");
  const { SessionDigestStore, SessionDigestService } = await load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts");
  const { WorkspaceCatalog } = await load<typeof import("../../packages/workspace-catalog/src/index.ts")>("/packages/workspace-catalog/src/index.ts");
  const { AgentPresetRegistry } = await load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts");
  const setups = await load<typeof import("../../packages/agent-preset/src/setups.ts")>("/packages/agent-preset/src/setups.ts");
  const { Context } = await load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
  const { LinkedTree } = await load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts");
  const { UserMessage, TextBlock } = await load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts");
  const { SqliteService } = await load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts");
  const { HarnessIdentityService } = await load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts");
  const { OsFsPath } = await load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts");
  const { brand } = await load<typeof import("../../packages/brand/src/index.ts")>("/packages/brand/src/index.ts");
  const savedId = brand<import("../../packages/session-manager/src/types.ts").SessionId>("saved");
  const newId = brand<import("../../packages/session-manager/src/types.ts").SessionId>("new");
  const removedId = brand<import("../../packages/workspace-catalog/src/types.ts").WorkspaceId>("removed");
  const otherId = brand<import("../../packages/workspace-catalog/src/types.ts").WorkspaceId>("other");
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
    await modules.close();
  }
}, 30_000);
