import { Uri, type UriComponents } from "@harness/vscode-types";
import { shallowReactive, shallowRef, type ShallowRef } from "vue";
import { workspaceTargetKey } from "../workspace-uri.ts";

export interface FileDecoration {
  readonly badge?: string;
  readonly tooltip?: string;
  readonly color?: string | { readonly id: string };
  readonly propagate?: boolean;
}

const MAX_BATCH_SIZE = 256;

type Provider = {
  sessionId: string;
  generation: number;
  // Per-URI reactive cells so updating one file never invalidates unrelated file computeds.
  refs: Map<string, ShallowRef<FileDecoration | undefined>>;
  requested: Map<string, Uri>;
  pendingBatch: Map<string, Uri>;
  batchScheduled: boolean;
  // Ancestor dir key ("scheme://authority/path") -> map of descendant key -> FileDecoration.
  propagatedByDir: Map<string, Map<string, FileDecoration>>;
  dirRefs: Map<string, ShallowRef<FileDecoration | undefined>>;
  propagatedAncestors: Map<string, readonly string[]>;
};

function dirKey(uri: Uri, path: string): string {
  return `${workspaceTargetKey(uri)}:${path}`;
}

function ancestorDirKeys(uri: Uri): string[] {
  const path = uri.path.replace(/\/$/, "");
  const keys: string[] = [];
  let slash = path.lastIndexOf("/");
  while (slash >= 0) {
    const dirPath = slash === 0 ? "/" : path.slice(0, slash);
    keys.push(dirKey(uri, dirPath));
    if (slash === 0) break;
    slash = path.lastIndexOf("/", slash - 1);
  }
  return keys;
}

function makeProvider(sessionId: string): Provider {
  return {
    sessionId,
    generation: 0,
    refs: new Map(),
    requested: new Map(),
    pendingBatch: new Map(),
    batchScheduled: false,
    propagatedByDir: new Map(),
    dirRefs: new Map(),
    propagatedAncestors: new Map(),
  };
}

export function createMainThreadFileDecorations(
  executeCommand: (sessionId: string, command: string, args: unknown[]) => Promise<unknown>,
) {
  const providers = shallowReactive(new Map<string, Provider>());

  function getOrCreateRef(map: Map<string, ShallowRef<FileDecoration | undefined>>, key: string) {
    let cell = map.get(key);
    if (!cell) {
      cell = shallowRef<FileDecoration | undefined>(undefined);
      map.set(key, cell);
    }
    return cell;
  }

  function updatePropagated(provider: Provider, key: string, uri: Uri, value: FileDecoration | undefined): void {
    const prevAncestors = provider.propagatedAncestors.get(key);
    if (prevAncestors) {
      for (const ancestor of prevAncestors) {
        const bucket = provider.propagatedByDir.get(ancestor);
        if (!bucket) continue;
        bucket.delete(key);
        const dirCell = provider.dirRefs.get(ancestor);
        if (bucket.size === 0) {
          provider.propagatedByDir.delete(ancestor);
          if (dirCell) dirCell.value = undefined;
        } else if (dirCell) {
          const first = bucket.values().next().value;
          dirCell.value = first
            ? { color: first.color, badge: "•", tooltip: "Contains emphasized items" }
            : undefined;
        }
      }
      provider.propagatedAncestors.delete(key);
    }

    if (!value?.propagate) return;
    const ancestors = ancestorDirKeys(uri);
    if (ancestors.length === 0) return;
    provider.propagatedAncestors.set(key, ancestors);
    for (const ancestor of ancestors) {
      let bucket = provider.propagatedByDir.get(ancestor);
      if (!bucket) {
        bucket = new Map();
        provider.propagatedByDir.set(ancestor, bucket);
      }
      bucket.set(key, value);
      const dirCell = provider.dirRefs.get(ancestor);
      if (dirCell) {
        const first = bucket.values().next().value;
        dirCell.value = first
          ? { color: first.color, badge: "•", tooltip: "Contains emphasized items" }
          : undefined;
      }
    }
  }

  function applyDecoration(provider: Provider, key: string, uri: Uri, raw: unknown): void {
    const value = (raw as FileDecoration | null) ?? undefined;
    const cell = provider.refs.get(key);
    if (cell) cell.value = value;
    else provider.refs.set(key, shallowRef(value));
    updatePropagated(provider, key, uri, value);
  }

  function flushBatch(id: string, provider: Provider, generation: number): void {
    provider.batchScheduled = false;
    if (providers.get(id) !== provider || provider.generation !== generation) {
      provider.pendingBatch.clear();
      return;
    }
    const entries = [...provider.pendingBatch.entries()];
    provider.pendingBatch.clear();
    if (entries.length === 0) return;
    const localId = id.slice(provider.sessionId.length + 1);
    for (let i = 0; i < entries.length; i += MAX_BATCH_SIZE) {
      const slice = entries.slice(i, i + MAX_BATCH_SIZE);
      void executeCommand(provider.sessionId, `__fileDeco.provideBatch.${localId}`, [
        slice.map(([, uri]) => uri.toJSON()),
      ])
        .then((results) => {
          if (providers.get(id) !== provider || provider.generation !== generation) return;
          if (!Array.isArray(results)) return;
          for (let j = 0; j < slice.length; j++) {
            const [key, uri] = slice[j]!;
            applyDecoration(provider, key, uri, results[j]);
          }
        })
        .catch(() => {});
    }
  }

  function enqueueDecoration(id: string, provider: Provider, uri: Uri, generation: number): void {
    const key = uri.toString();
    provider.requested.set(key, uri);
    provider.pendingBatch.set(key, uri);
    if (!provider.batchScheduled) {
      provider.batchScheduled = true;
      queueMicrotask(() => flushBatch(id, provider, generation));
    }
  }

  function clear(): void {
    for (const [id, provider] of providers) {
      providers.set(id, makeProvider(provider.sessionId));
    }
  }

  function handle(sessionId: string, method: string, args: unknown[], foreground = true): boolean {
    const id = `${sessionId}:${String(args[0])}`;
    // Provider IDs are local to the extension host.
    if (method === "window.registerFileDecorationProvider") {
      providers.set(id, makeProvider(sessionId));
      return true;
    }
    if (method === "window.unregisterFileDecorationProvider") {
      providers.delete(id);
      return true;
    }
    if (method === "window.changeFileDecorations") {
      const provider = providers.get(id);
      if (!provider || !foreground) return true;
      const changed = args[1] as UriComponents[] | undefined;
      if (changed && changed.length > 0) {
        // Incremental invalidation: only re-fetch URIs that actually changed.
        const gen = provider.generation;
        for (const comp of changed) {
          const uri = Uri.from(comp);
          const key = uri.toString();
          if (provider.requested.has(key) || provider.refs.has(key)) {
            enqueueDecoration(id, provider, uri, gen);
          }
        }
        return true;
      }
      // Full invalidation: bump generation and re-fetch previously requested URIs in place.
      provider.generation++;
      provider.pendingBatch.clear();
      provider.batchScheduled = false;
      const gen = provider.generation;
      for (const uri of [...provider.requested.values()]) {
        enqueueDecoration(id, provider, uri, gen);
      }
      return true;
    }
    return false;
  }

  function readDecoration(uri: Uri, directory: boolean): FileDecoration | undefined {
    const key = uri.toString();
    const dKey = directory ? dirKey(uri, uri.path.replace(/\/$/, "") || "/") : "";
    for (const [id, provider] of providers) {
      const cell = getOrCreateRef(provider.refs, key);
      if (!provider.requested.has(key)) {
        enqueueDecoration(id, provider, uri, provider.generation);
      }
      if (cell.value) return cell.value;
      if (directory) {
        let dirCell = provider.dirRefs.get(dKey);
        if (!dirCell) {
          const first = provider.propagatedByDir.get(dKey)?.values().next().value;
          dirCell = shallowRef<FileDecoration | undefined>(
            first ? { color: first.color, badge: "•", tooltip: "Contains emphasized items" } : undefined,
          );
          provider.dirRefs.set(dKey, dirCell);
        }
        if (dirCell.value) return dirCell.value;
      }
    }
  }

  async function getDecoration(uri: Uri): Promise<FileDecoration | undefined> {
    for (const [id, provider] of providers) {
      const value = await executeCommand(
        provider.sessionId,
        `__fileDeco.provide.${id.slice(provider.sessionId.length + 1)}`,
        [uri.toJSON()],
      );
      if (value) return value as FileDecoration;
    }
  }
  return { providers, handle, getDecoration, readDecoration, clear };
}
