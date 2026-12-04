import { type EditorDocument, type UiEditorService } from "@harness/ui-editor";
import { TabDescriptor, type TabInstance, type UiTabsService } from "@harness/ui-workbench";
import { variant } from "@harness/variants";
import { onScopeDispose, watch } from "vue";

@variant("harness:web:file-editor")
export class FileEditorTabDescriptor extends TabDescriptor {
  static readonly kind: string = "file-editor";
  declare readonly documentId: number;
  declare readonly name: string;

  constructor(input?: { documentId: number; name: string; pinned?: boolean }) {
    super(input);
  }

  get key(): string {
    return `file:${this.documentId}`;
  }

  get defaultTitle(): string {
    return this.name;
  }

  get documentIds(): readonly number[] {
    return [this.documentId];
  }
}

@variant("harness:web:diff-editor")
export class DiffEditorTabDescriptor extends FileEditorTabDescriptor {
  static override readonly kind = "diff-editor";
  declare readonly originalDocumentId: number;

  constructor(input?: {
    originalDocumentId: number;
    documentId: number;
    name: string;
    pinned?: boolean;
  }) {
    super(input);
  }

  override get key(): string {
    return `diff:${this.originalDocumentId}:${this.documentId}`;
  }

  override get documentIds(): readonly number[] {
    return [this.originalDocumentId, this.documentId];
  }
}

export async function openFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: { root: string; relativePath: string; preview?: boolean },
): Promise<void> {
  const opening = editor.openDocument(input.root, input.relativePath, { preview: input.preview });
  const root = input.root.replace(/\/+$/, "");
  const relativePath = input.relativePath.replace(/^\/+/, "");
  const path = relativePath ? `${root}/${relativePath}` : root;
  const doc = editor.getDocument(path) ?? (await opening);
  const tab = tabs.open(
    new FileEditorTabDescriptor({
      documentId: doc.id,
      name: doc.name,
      pinned: input.preview === false,
    }),
  );
  bindFileEditorTab(tabs, editor, tab, doc);
}

export async function openDiffEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: {
    original: { root: string; relativePath: string };
    modified: { root: string; relativePath: string };
    title?: string;
    preserveFocus?: boolean;
    preview?: boolean;
  },
): Promise<void> {
  const [original, modified] = await Promise.all([
    editor.openDocument(input.original.root, input.original.relativePath),
    editor.openDocument(input.modified.root, input.modified.relativePath),
  ]);
  for (const doc of [original, modified]) {
    if (doc.error) throw new Error(doc.error);
    if (doc.binary || doc.tooLarge) throw new Error(`Cannot compare text document: ${doc.path}`);
  }
  const tab = tabs.open(
    new DiffEditorTabDescriptor({
      originalDocumentId: original.id,
      documentId: modified.id,
      name: input.title ?? `${original.name} ↔ ${modified.name}`,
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
    watch(
      () => [documents.some((item) => editor.isDirty(item)), doc.name] as const,
      ([dirty, name]) => {
        const title =
          tab.descriptor instanceof DiffEditorTabDescriptor ? tab.descriptor.defaultTitle : name;
        tab.title = dirty ? `● ${title}` : title;
        tab.dirty = dirty;
      },
      { immediate: true },
    );
    onScopeDispose(() => {
      for (const item of documents) {
        if (editor.getDocument(item.path) !== item || editor.isDirty(item)) continue;
        const hasOtherView = [...tabs.tabs.values()].some(
          (other) =>
            other !== tab &&
            other.descriptor instanceof FileEditorTabDescriptor &&
            other.descriptor.documentIds.includes(item.id),
        );
        if (!hasOtherView) editor.closeDocument(item.path);
      }
    });
  });
}
