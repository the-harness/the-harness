import { optionalInject } from "@harness/di";
import { FsPath, OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { EditorDocument, UiEditorService } from "@harness/ui-editor";
import {
  TabDescriptor,
  type OpenTabOptions,
  type TabInstance,
  type UiTabsService,
} from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { onScopeDispose, watch } from "vue";
import { resourceUriForPath } from "../resource-uri.ts";

function assertValidTabPath(path: unknown, label: string): void {
  if (!(path instanceof FsPath)) {
    throw new Error(`${label} is missing a valid FsPath`);
  }
  if (path instanceof OsFsPath && !OsFsPath.schema().safeParse(path).success) {
    throw new Error(`${label} has an invalid OsFsPath`);
  }
}

export function resolveEditorTabDocument(
  editor: UiEditorService,
  path: FsPath | undefined,
  documentId: number,
): EditorDocument | undefined {
  if (path !== undefined) return editor.getDocument(path);
  return editor.getDocumentById(documentId);
}

@variant("harness:web:file-editor")
export class FileEditorTabDescriptor extends TabDescriptor {
  static readonly kind: string = "file-editor";
  declare readonly documentId: number;
  declare readonly path?: FsPath;
  declare readonly name?: string;

  constructor(input?: {
    documentId: number;
    path?: FsPath;
    name?: string;
    pinned?: boolean;
  }) {
    super(input);
  }

  override validate(): void {
    assertValidTabPath(this.path, "File editor tab descriptor");
  }

  get key(): string {
    return this.path ? `file:${this.path.key}` : `file:${this.documentId}`;
  }

  get defaultTitle(): string {
    return this.name ?? this.path?.basename ?? "(untitled)";
  }

  get documentIds(): readonly number[] {
    return [this.documentId];
  }

  get paths(): readonly FsPath[] {
    return this.path ? [this.path] : [];
  }
}

@variant("harness:web:diff-editor")
export class DiffEditorTabDescriptor extends FileEditorTabDescriptor {
  static override readonly kind = "diff-editor";
  declare readonly originalDocumentId: number;
  declare readonly originalPath?: FsPath;

  constructor(input?: {
    originalDocumentId: number;
    originalPath?: FsPath;
    documentId: number;
    path?: FsPath;
    name?: string;
    pinned?: boolean;
  }) {
    super(input);
  }

  override validate(): void {
    super.validate();
    assertValidTabPath(this.originalPath, "Diff editor tab descriptor original path");
  }

  override get key(): string {
    if (this.originalPath && this.path) {
      return `diff:${this.originalPath.key}:${this.path.key}`;
    }
    return `diff:${this.originalDocumentId}:${this.documentId}`;
  }

  override get defaultTitle(): string {
    if (this.name) return this.name;
    if (this.originalPath && this.path) {
      return `${this.originalPath.basename ?? "(unknown)"} ↔ ${this.path.basename ?? "(unknown)"}`;
    }
    return super.defaultTitle;
  }

  override get documentIds(): readonly number[] {
    return [this.originalDocumentId, this.documentId];
  }

  override get paths(): readonly FsPath[] {
    return [this.originalPath, this.path].filter((p): p is FsPath => p !== undefined);
  }
}

export interface OpenFileEditorTabInput {
  readonly path: FsPath;
  readonly preview?: boolean;
}

export type OpenDiffEditorTabSide = FsPath | { readonly path: FsPath };

export interface OpenDiffEditorTabInput {
  readonly original: OpenDiffEditorTabSide;
  readonly modified: OpenDiffEditorTabSide;
  readonly title?: string;
  readonly preserveFocus?: boolean;
  readonly preview?: boolean;
}

function resolveSidePath(side: OpenDiffEditorTabSide): FsPath {
  return side instanceof FsPath ? side : side.path;
}

export async function openFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: OpenFileEditorTabInput,
  options?: OpenTabOptions,
): Promise<TabInstance<FileEditorTabDescriptor>> {
  const targetPath = input.path;
  const opening = editor.openDocument(targetPath, { preview: input.preview });
  const doc = editor.getDocument(targetPath) ?? (await opening);
  const tab = tabs.open(
    new FileEditorTabDescriptor({
      documentId: doc.id,
      path: doc.path,
      name: doc.name,
      pinned: input.preview === false,
    }),
    options,
  );
  bindFileEditorTab(tabs, editor, tab, doc);
  return tab;
}

export async function openDiffEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: OpenDiffEditorTabInput,
): Promise<void> {
  const originalPath = resolveSidePath(input.original);
  const modifiedPath = resolveSidePath(input.modified);
  const [original, modified] = await Promise.all([
    editor.openDocument(originalPath),
    editor.openDocument(modifiedPath),
  ]);
  for (const doc of [original, modified]) {
    if (doc.error) throw new Error(doc.error);
    if (doc.binary || doc.tooLarge) {
      throw new Error(`Cannot compare text document: ${doc.displayPath}`);
    }
  }
  const tab = tabs.open(
    new DiffEditorTabDescriptor({
      originalDocumentId: original.id,
      originalPath: original.path,
      documentId: modified.id,
      path: modified.path,
      ...(input.title !== undefined ? { name: input.title } : {}),
      pinned: input.preview === false,
    }),
    { preserveFocus: input.preserveFocus },
  );
  bindFileEditorTab(tabs, editor, tab, modified, [original, modified]);
}

export function bindFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  tab: TabInstance<FileEditorTabDescriptor>,
  doc: EditorDocument,
  documents: readonly EditorDocument[] = [doc],
): void {
  tabs.runOnce(tab, "file-editor", () => {
    const gateway = optionalInject(UiGatewayService);
    watch(
      () => [doc.path, gateway?.defaultHarnessId.value] as const,
      ([path, defaultHarnessId]) => {
        tab.resource = { uri: resourceUriForPath(path, defaultHarnessId) };
      },
      { immediate: true },
    );
    watch(
      () => [documents.some((item) => editor.isDirty(item.path)), doc.name, tab.descriptor.defaultTitle] as const,
      ([dirty, name, descriptorTitle]) => {
        const title =
          tab.descriptor instanceof DiffEditorTabDescriptor ? descriptorTitle : name;
        tab.title = dirty ? `● ${title}` : title;
        tab.dirty = dirty;
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      for (const item of documents) {
        if (editor.getDocument(item.path) !== item || editor.isDirty(item.path)) continue;
        const hasOtherView = [...tabs.tabs.values()].some(
          (other) =>
            other !== tab &&
            other.descriptor instanceof FileEditorTabDescriptor &&
            (other.descriptor.paths.length > 0
              ? other.descriptor.paths.some((p) => p.equals(item.path))
              : other.descriptor.documentIds.includes(item.id)),
        );
        if (!hasOtherView) editor.closeDocument(item.path);
      }
    });
  });
}
