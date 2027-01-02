import { FsPath, OsFsPath } from "@harness/fs";
import type { UiTabsService } from "@harness/ui-tabs";
import { ExtensibleVariants } from "@harness/variants";
import type { EditorDraftRecord, EditorDraftStore } from "./draft-store.ts";
import { DiffEditorTabDescriptor, FileEditorTabDescriptor } from "./tabs/FileEditorTab.ts";
import type { EditorDocument } from "./types.ts";

export function remapFsPath(candidate: FsPath, from: FsPath, to: FsPath): FsPath | undefined {
  if (from instanceof OsFsPath && to instanceof OsFsPath) {
    if (!(candidate instanceof OsFsPath)) return undefined;
    if (!candidate.isWithin(from)) return undefined;
    const rel = candidate.relativeTo(from);
    if (rel === undefined) return undefined;
    if (rel === "") return to;
    return to.join(...rel.split("/"));
  }
  return candidate.equals(from) ? to : undefined;
}

export function pathsOverlap(a: FsPath, b: FsPath): boolean {
  return a.isWithin(b) || b.isWithin(a);
}

export function isSameExactLocation(a: FsPath, b: FsPath): boolean {
  if (a instanceof OsFsPath && b instanceof OsFsPath) {
    return a.harnessId === b.harnessId && a.executorId === b.executorId && a.path === b.path;
  }
  return a.equals(b);
}

export function buildDraftRecord(doc: EditorDocument): EditorDraftRecord {
  return {
    key: doc.key,
    path: ExtensibleVariants.serialize(doc.path),
    content: doc.content,
    savedContent: doc.savedContent,
    ...(doc.version !== undefined ? { savedVersion: doc.version } : {}),
    mtimeMs: doc.mtimeMs,
    updatedAt: Date.now(),
  };
}

export async function migrateUnopenedDraftsForRename(
  drafts: EditorDraftStore,
  from: FsPath,
  actualTo: FsPath,
  migratedDraftOldKeys: ReadonlySet<string>,
): Promise<void> {
  const allDrafts = await drafts.loadAll();
  for (const draft of allDrafts) {
    if (migratedDraftOldKeys.has(draft.key)) continue;
    let draftPath: unknown;
    try {
      draftPath = ExtensibleVariants.deserialize(draft.path);
    } catch {
      continue;
    }
    if (!(draftPath instanceof FsPath)) continue;
    const remapped = remapFsPath(draftPath, from, actualTo);
    if (!remapped) continue;
    await drafts.rename(draft.key, remapped.key, ExtensibleVariants.serialize(remapped));
  }
}

export function migrateTabsForRename(
  tabs: UiTabsService | undefined,
  from: FsPath,
  to: FsPath,
): void {
  if (!tabs) return;
  for (const tab of Array.from(tabs.tabs.values())) {
    if (tab.descriptor instanceof DiffEditorTabDescriptor) {
      const nextOriginal = tab.descriptor.originalPath
        ? remapFsPath(tab.descriptor.originalPath, from, to)
        : undefined;
      const nextModified = tab.descriptor.path
        ? remapFsPath(tab.descriptor.path, from, to)
        : undefined;
      if (!nextOriginal && !nextModified) continue;
      const originalPath = nextOriginal ?? tab.descriptor.originalPath;
      const modifiedPath = nextModified ?? tab.descriptor.path;
      tabs.updateDescriptor(
        tab.tabId,
        DiffEditorTabDescriptor.create({
          originalDocumentId: tab.descriptor.originalDocumentId,
          originalPath,
          documentId: tab.descriptor.documentId,
          path: modifiedPath,
          ...(tab.descriptor.name !== undefined ? { name: tab.descriptor.name } : {}),
          pinned: tab.descriptor.pinned,
        }),
      );
      continue;
    }

    if (tab.descriptor instanceof FileEditorTabDescriptor && tab.descriptor.path) {
      const nextPath = remapFsPath(tab.descriptor.path, from, to);
      if (!nextPath) continue;
      tabs.updateDescriptor(
        tab.tabId,
        FileEditorTabDescriptor.create({
          documentId: tab.descriptor.documentId,
          path: nextPath,
          name: nextPath.basename ?? "(unknown)",
          pinned: tab.descriptor.pinned,
        }),
      );
    }
  }
}
