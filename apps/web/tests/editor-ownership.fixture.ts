import { FsService, OsFsPath, type FsWatchEvent } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiEditorService, type EditorDocument } from "@harness/ui-editor";
import { Scope } from "@harness/di";
import { UiConfigService } from "@harness/ui-config";
declare global {
  interface Window {
    ownershipFile(operation: string, root: string, path: string, content?: string): Promise<any>;
  }
}
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");
const localHarnessId = "local" as HarnessId;
const toOsPath = (raw: string) => OsFsPath.create({ harnessId: localHarnessId, path: raw });

let activeRoot = "";
const toRelative = (fullPath: string): string => {
  const clean = activeRoot.replace(/\/+$/, "");
  return fullPath.startsWith(`${clean}/`) ? fullPath.slice(clean.length + 1) : fullPath.replace(/^\/+/, "");
};

const watchListeners = new Set<(event: FsWatchEvent<OsFsPath>) => void>();
let renameGate: Promise<void> | undefined;

class FixtureConfig extends UiConfigService {
  constructor() { return { get: () => undefined } as unknown as FixtureConfig; }
}
const scope = Scope.createRoot();
scope.provideAll([
  FsService,
  [UiConfigService, FixtureConfig as unknown as typeof UiConfigService],
  UiEditorService,
]);
scope.setup(() => {
  scope.get(FsService).useProvider({
    type: OsFsPath,
    capabilities: () => ({ read: true, write: true, watch: true, listDir: true }),
    stat: async (path) => {
      const res = await window.ownershipFile("read", activeRoot, toRelative(path.path));
      return { type: "file", size: res.size, mtimeMs: res.mtimeMs, writable: true };
    },
    read: async (path) => {
      const res = await window.ownershipFile("read", activeRoot, toRelative(path.path));
      const bytes = encoder.encode(res.content);
      return { bytes, size: res.size, mtimeMs: res.mtimeMs, tooLarge: false };
    },
    write: async (path, bytes) => {
      const res = await window.ownershipFile("write", activeRoot, toRelative(path.path), decoder.decode(bytes));
      return { size: res.size, mtimeMs: res.mtimeMs };
    },
    rename: async (from, to) => {
      if (renameGate) await renameGate;
      await window.ownershipFile("rename", activeRoot, toRelative(from.path), toRelative(to.path));
      return { path: to };
    },
    async *watch(_targets, signal) {
      const queue: FsWatchEvent<OsFsPath>[] = [];
      let wake: (() => void) | undefined;
      const listener = (event: FsWatchEvent<OsFsPath>) => {
        queue.push(event);
        wake?.();
        wake = undefined;
      };
      watchListeners.add(listener);
      const onAbort = () => { wake?.(); wake = undefined; };
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      } finally {
        watchListeners.delete(listener);
        signal?.removeEventListener("abort", onAbort);
      }
    },
  });
});

export function externalChange(root: string) {
  const path = toOsPath(root).join("final/child.txt");
  for (const listener of watchListeners) {
    listener({ type: "change", path });
  }
}

export async function renameWorkingCopy(root: string) {
  activeRoot = root;
  await scope.ready();
  const editor = scope.get(UiEditorService);
  const rootPath = toOsPath(root);
  const doc = await editor.openDocument(rootPath.join("before/child.txt"));
  if (doc.error) throw new Error(doc.error);
  const version = doc.mtimeMs;
  editor.updateContent(doc.path, "unsaved edit");
  const registry = editor.documents as Map<string, typeof doc>;
  registry.clear();
  registry.delete(doc.key);
  registry.set("injected", doc);
  const protectedRegistry = editor.getDocument(doc.path) === doc && !registry.has("injected");
  await editor.renamePath(rootPath.join("before"), rootPath.join("after"));
  const movedPath = rootPath.join("after/child.txt");
  const preserved = editor.getDocument(movedPath) === doc
    && editor.getDocumentById(doc.id) === doc
    && doc.content === "unsaved edit" && doc.mtimeMs === version;
  await editor.saveDocument(doc.path);
  return {
    protectedRegistry,
    preserved,
    path: doc.path instanceof OsFsPath ? doc.path.relativeTo(rootPath) : doc.displayPath,
    saved: doc.savedContent,
  };
}

export async function operationGuards(root: string) {
  const editor = scope.get(UiEditorService);
  const rootPath = toOsPath(root);
  const release = Promise.withResolvers<void>();
  renameGate = release.promise;
  try {
    const moving = editor.renamePath(rootPath.join("after"), rootPath.join("final"));
    const opening = editor.openDocument(rootPath.join("after/new.txt")).then(() => false, () => true);
    const saving = editor.saveDocument(rootPath.join("after/child.txt")).then(() => false, () => true);
    release.resolve();
    await moving;
    return { openRejected: await opening, saveRejected: await saving };
  } finally {
    renameGate = undefined;
  }
}

let retired: EditorDocument;
let active: EditorDocument;

export function retirementState() { return { retired: retired.content, active: active.content }; }

export async function retiredListener(root: string) {
  const rootPath = toOsPath(root);
  const finalPath = rootPath.join("final/child.txt");
  const beforeBase = watchListeners.size;
  const child = scope.createChild();
  child.provide(UiEditorService);
  await child.ready();
  try {
    const editor = child.get(UiEditorService);
    retired = await editor.openDocument(finalPath);
    active = scope.get(UiEditorService).getDocument(finalPath)!;
    const before = watchListeners.size - beforeBase;
    child.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { before, after: watchListeners.size - beforeBase };
  } finally {
    child.dispose();
  }
}
