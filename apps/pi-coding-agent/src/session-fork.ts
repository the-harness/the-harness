import { Context } from "@harness/context";
import type { Scope } from "@harness/di";
import type { SessionCatalog } from "./session-catalog.ts";
import { isSessionFile, loadPiSession } from "./session-import.ts";

export async function forkStartupSession(
  root: Scope,
  catalog: SessionCatalog,
  cwd: string,
  reference: string,
  id: string = crypto.randomUUID(),
): Promise<string> {
  if (await catalog.get(id)) throw new Error(`Session already exists with id '${id}'`);

  if (!(await catalog.owns(reference)) && isSessionFile(reference, cwd)) {
    const branchId = crypto.randomUUID();
    const scope = root.createChild({ id: branchId });
    try {
      const imported = await loadPiSession(reference, cwd);
      scope.provide(Context);
      await scope.ready();
      const context = scope.get(Context);
      context.pending.messages.push(...imported.messages);
      context.batch();
      await catalog.createFork({
        id,
        cwd,
        parent: imported.path,
        name: imported.name,
        provider: imported.model?.provider,
        model: imported.model?.model,
        thinking: imported.thinking,
        tree: {
          branchId,
          leafId: imported.leafId,
          entries: imported.transcript.entries,
          nativeToPi: imported.transcript.nativeToPi,
          checkpoints: [],
          importedEntryIds: imported.transcript.entries.map(({ id }) => id),
        },
      });
    } finally {
      scope.dispose();
    }
  } else {
    const source = await catalog.resolve(reference, cwd);
    const tree = await catalog.getTree(source.id);
    const scope = root.createChild({ id: tree?.branchId ?? source.id });
    try {
      scope.provide(Context);
      await scope.ready();
      const branchId = await scope.get(Context).clone();
      await catalog.createFork({
        id,
        cwd,
        parent: source.id,
        name: source.name ?? undefined,
        provider: source.model_provider ?? undefined,
        model: source.model_id ?? undefined,
        thinking: source.thinking ?? undefined,
        tree: {
          branchId,
          leafId: tree?.leafId ?? null,
          entries: tree?.entries ?? [],
          nativeToPi: tree?.nativeToPi ?? [],
          checkpoints: [],
          importedEntryIds: tree?.importedEntryIds ?? [],
        },
      });
    } finally {
      scope.dispose();
    }
  }
  return id;
}
