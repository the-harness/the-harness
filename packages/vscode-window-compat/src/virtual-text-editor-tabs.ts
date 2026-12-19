import { useService } from "@harness/ui-di";
import {
  ensureMonacoWorkers,
  fileEditorModel,
  type EditorDocument,
  type UiEditorService,
} from "@harness/ui-editor";
import { TabContext, TabDescriptor, type UiTabsService, type OpenTabOptions } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import type { UiFileIconsService } from "@harness/ui-file-icons";
import { variant } from "@harness/variants";
import { TextDocumentData, Uri, type TextDocumentSnapshot } from "@harness/vscode-types";
import * as monaco from "monaco-editor";
import { defineComponent, h, onBeforeUnmount, onMounted, onScopeDispose, ref, watch } from "vue";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import type { VscodeTextEditor } from "./index.ts";

export type VirtualDiffSide =
  | { readonly kind: "file"; readonly uri: TextDocumentSnapshot["uri"] }
  | {
      readonly kind: "virtual";
      readonly documentId: string;
      readonly snapshot: TextDocumentSnapshot;
    };

export type ResolvedVirtualDiffSide =
  | { readonly kind: "file"; readonly doc: EditorDocument; readonly uri: TextDocumentSnapshot["uri"] }
  | {
      readonly kind: "virtual";
      readonly documentId: string;
      readonly snapshot: TextDocumentSnapshot;
    };

@variant("harness:vscode:virtual-text-editor")
export class VirtualTextEditorTab extends TabDescriptor {
  declare readonly label?: string;
  declare readonly owner: string;
  declare readonly documentId: string;
  declare readonly resource: TextDocumentSnapshot["uri"];

  constructor(input?: {
    label?: string;
    owner: string;
    documentId: string;
    resource: TextDocumentSnapshot["uri"];
  }) {
    super(input);
  }

  get key(): string {
    return virtualTabKey(this.owner, this.documentId);
  }

  get defaultTitle(): string {
    return (
      this.label ??
      this.resource.path?.split("/").filter(Boolean).at(-1) ??
      Uri.from(this.resource).toString()
    );
  }
}

@variant("harness:vscode:virtual-diff-editor")
export class VirtualDiffEditorTab extends TabDescriptor {
  declare readonly label: string;
  declare readonly owner: string;
  declare readonly diffKey: string;
  declare readonly original: TextDocumentSnapshot["uri"];
  declare readonly modified: TextDocumentSnapshot["uri"];

  constructor(input?: {
    label: string;
    owner: string;
    diffKey: string;
    original: TextDocumentSnapshot["uri"];
    modified: TextDocumentSnapshot["uri"];
  }) {
    super(input);
  }

  get key(): string {
    return `virtual-diff:${JSON.stringify([this.owner, this.diffKey])}`;
  }

  get defaultTitle(): string {
    return this.label;
  }
}

type Entry = {
  readonly document: TextDocumentData;
  readonly model: monaco.editor.ITextModel;
  readonly views: Map<
    string,
    {
      editor?: VscodeTextEditor;
      monaco?: monaco.editor.IStandaloneCodeEditor;
      ready: PromiseWithResolvers<VscodeTextEditor>;
    }
  >;
  readonly diffViews: Set<string>;
  onClose?: () => void;
};

type DiffSideBinding =
  | { readonly kind: "file"; readonly doc: EditorDocument; readonly uri: TextDocumentSnapshot["uri"] }
  | { readonly kind: "virtual"; readonly entryKey: string; readonly documentId: string };

type DiffEntry = {
  readonly left: DiffSideBinding;
  readonly right: DiffSideBinding;
  readonly views: Map<
    string,
    {
      editor?: VscodeTextEditor;
      monaco?: monaco.editor.IStandaloneDiffEditor;
      ready: PromiseWithResolvers<VscodeTextEditor | undefined>;
    }
  >;
};

function virtualTabKey(owner: string, documentId: string): string {
  return `virtual:${JSON.stringify([owner, documentId])}`;
}

function sideTitle(side: ResolvedVirtualDiffSide): string {
  if (side.kind === "file") return side.doc.name;
  return (
    side.snapshot.uri.path?.split("/").filter(Boolean).at(-1) ??
    Uri.from(side.snapshot.uri).toString()
  );
}

export class VirtualTextEditorTabs {
  private readonly entries = new Map<string, Entry>();
  private readonly diffEntries = new Map<string, DiffEntry>();
  private readonly tabs: UiTabsService;
  private readonly editorService: UiEditorService;

  constructor(
    tabs: UiTabsService,
    editorService: UiEditorService,
    attach: (
      document: TextDocumentData,
      editor: monaco.editor.IStandaloneCodeEditor,
    ) => { editor: VscodeTextEditor; dispose(): void },
    fileIcons?: Pick<UiFileIconsService, "getIconClass">,
  ) {
    this.tabs = tabs;
    this.editorService = editorService;
    const entries = this.entries;
    const diffEntries = this.diffEntries;
    tabs.useRenderer({
      descriptor: VirtualTextEditorTab,
      icon: "i-codicon-lock",
      component: defineComponent({
        setup() {
          const { descriptor, tab } = useService(TabContext) as TabContext<VirtualTextEditorTab>;
          const themeService = useService(UiThemeService);
          const theme = () =>
            activeContributions.value?.themeName ??
            (themeService.theme.value === "dark" ? "vs-dark" : "vs");
          const container = ref<HTMLElement>();
          let editor: monaco.editor.IStandaloneCodeEditor | undefined;
          let dispose: (() => void) | undefined;
          const entry = entries.get(descriptor.key);
          onMounted(() => {
            const currentEntry = entries.get(descriptor.key);
            if (!currentEntry || !container.value) {
              if (!currentEntry) queueMicrotask(() => tabs.close(tab.tabId));
              return;
            }
            let view = currentEntry.views.get(tab.tabId);
            if (!view) {
              view = { ready: Promise.withResolvers<VscodeTextEditor>() };
              currentEntry.views.set(tab.tabId, view);
            }
            editor = monaco.editor.create(container.value, {
              model: currentEntry.model,
              readOnly: true,
              automaticLayout: true,
              theme: theme(),
              minimap: { enabled: false },
            });
            view.monaco = editor;
            const mounted = attach(currentEntry.document, editor);
            dispose = mounted.dispose;
            view.editor = mounted.editor;
            view.ready.resolve(mounted.editor);
          });
          watch(theme, (value) => monaco.editor.setTheme(value));
          onBeforeUnmount(() => {
            const view = entries.get(descriptor.key)?.views.get(tab.tabId);
            if (view) {
              view.editor = undefined;
              view.monaco = undefined;
              view.ready = Promise.withResolvers<VscodeTextEditor>();
            }
            dispose?.();
            editor?.dispose();
          });
          return () =>
            h("div", {
              ref: container,
              class: "virtual-text-editor",
              style: { width: "100%", height: "100%" },
            });
        },
      }),
    });

    tabs.useRenderer({
      descriptor: VirtualDiffEditorTab,
      icon: (descriptor) => {
        const path = descriptor.modified.path || descriptor.original.path;
        return (path && fileIcons?.getIconClass(path)) || "i-codicon-diff";
      },
      component: defineComponent({
        setup() {
          const { descriptor, tab } = useService(TabContext) as TabContext<VirtualDiffEditorTab>;
          const themeService = useService(UiThemeService);
          const theme = () =>
            activeContributions.value?.themeName ??
            (themeService.theme.value === "dark" ? "vs-dark" : "vs");
          const container = ref<HTMLElement>();
          let diff: monaco.editor.IStandaloneDiffEditor | undefined;
          let disposeRight: (() => void) | undefined;
          let layoutObserver: ResizeObserver | undefined;
          const initialEntry = diffEntries.get(descriptor.key);

          if (initialEntry?.right.kind === "file") {
            const rightDoc = initialEntry.right.doc;
            watch(
              () => editorService.isDirty(rightDoc.path),
              (dirty) => {
                tab.dirty = dirty;
              },
              { immediate: true },
            );
          }

          onMounted(() => {
            const entry = diffEntries.get(descriptor.key);
            if (!entry || !container.value) {
              if (!entry) queueMicrotask(() => tabs.close(tab.tabId));
              return;
            }
            let view = entry.views.get(tab.tabId);
            if (!view) {
              view = { ready: Promise.withResolvers<VscodeTextEditor | undefined>() };
              entry.views.set(tab.tabId, view);
            }
            const resolveModel = (side: DiffSideBinding): monaco.editor.ITextModel | undefined =>
              side.kind === "file"
                ? editorService[fileEditorModel](side.doc, monaco)
                : entries.get(side.entryKey)?.model;
            const originalModel = resolveModel(entry.left);
            const modifiedModel = resolveModel(entry.right);
            if (!originalModel || !modifiedModel) return;

            monaco.editor.setTheme(theme());
            diff = monaco.editor.createDiffEditor(container.value, {
              automaticLayout: true,
              originalEditable: false,
              readOnly: entry.right.kind === "virtual",
              renderSideBySide: true,
              ignoreTrimWhitespace: true,
              renderIndicators: true,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              theme: theme(),
            });
            for (const model of new Set([originalModel, modifiedModel])) {
              const listener = model.onWillDispose(() => diff?.setModel(null));
              diff.onDidDispose(() => listener.dispose());
            }
            diff.setModel({ original: originalModel, modified: modifiedModel });
            if (typeof ResizeObserver !== "undefined") {
              layoutObserver = new ResizeObserver(() => {
                const el = container.value;
                if (!el?.isConnected) return;
                if (el.clientWidth > 0 && el.clientHeight > 0) diff?.layout();
              });
              layoutObserver.observe(container.value);
            }
            view.monaco = diff;
            const modifiedEditor = diff.getModifiedEditor();
            if (entry.right.kind === "file") {
              const rightDoc = entry.right.doc;
              modifiedEditor.addCommand(
                monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
                () => void editorService.saveDocument(rightDoc.path),
              );
              disposeRight = editorService.notifyEditorMounted(
                rightDoc.path,
                modifiedEditor,
                tab.tabId,
              );
              view.ready.resolve(undefined);
            } else {
              const rightEntry = entries.get(entry.right.entryKey);
              if (rightEntry) {
                const mounted = attach(rightEntry.document, modifiedEditor);
                disposeRight = mounted.dispose;
                view.editor = mounted.editor;
                view.ready.resolve(mounted.editor);
              } else {
                view.ready.resolve(undefined);
              }
            }
          });
          watch(theme, (value) => monaco.editor.setTheme(value));
          onBeforeUnmount(() => {
            layoutObserver?.disconnect();
            layoutObserver = undefined;
            const view = diffEntries.get(descriptor.key)?.views.get(tab.tabId);
            if (view) {
              view.editor = undefined;
              view.monaco = undefined;
            }
            disposeRight?.();
            diff?.dispose();
          });
          return () =>
            h("div", {
              ref: container,
              class: "virtual-diff-editor",
              style: { width: "100%", height: "100%" },
            });
        },
      }),
    });
  }

  private ensureEntry(
    owner: string,
    documentId: string,
    snapshot: TextDocumentSnapshot,
    onClose: () => void,
  ): Entry {
    const key = virtualTabKey(owner, documentId);
    let entry = this.entries.get(key);
    if (!entry) {
      ensureMonacoWorkers();
      const uri = monaco.Uri.from(snapshot.uri);
      const model =
        monaco.editor.getModel(uri) ??
        monaco.editor.createModel(snapshot.text, snapshot.languageId, uri);
      if (model.getValue() !== snapshot.text) model.setValue(snapshot.text);
      entry = {
        document: new TextDocumentData(snapshot),
        model,
        views: new Map(),
        diffViews: new Set(),
        onClose,
      };
      this.entries.set(key, entry);
    } else {
      entry.onClose = onClose;
      this.update(owner, documentId, snapshot);
    }
    return entry;
  }

  private releaseEntry(key: string): void {
    const entry = this.entries.get(key);
    if (!entry || entry.views.size > 0 || entry.diffViews.size > 0) return;
    this.entries.delete(key);
    entry.document.update({ ...entry.document.toJSON(), isClosed: true });
    entry.model.dispose();
    entry.onClose?.();
  }

  show(
    owner: string,
    documentId: string,
    snapshot: TextDocumentSnapshot,
    onClose: () => void,
    label?: string,
    options?: OpenTabOptions,
  ) {
    const descriptor = new VirtualTextEditorTab({
      owner,
      documentId,
      resource: snapshot.uri,
      label,
    });
    const entry = this.ensureEntry(owner, documentId, snapshot, onClose);
    const existing = this.tabs.groups.value
      .find((group) => group.id === options?.groupId)
      ?.tabIds.map((id) => this.tabs.get(id))
      .find((tab) => tab?.descriptor.key === descriptor.key);
    if (existing) {
      const existingView = entry.views.get(existing.tabId);
      if (existingView) {
        existing.resource = { uri: Uri.from(snapshot.uri).toString(), owner };
        if (!options?.preserveFocus) this.tabs.reveal(existing.tabId);
        if (label) existing.title = label;
        return existingView.editor ? Promise.resolve(existingView.editor) : existingView.ready.promise;
      }
      this.tabs.close(existing.tabId);
    }
    const tab = this.tabs.open(descriptor, { ...options, reuseExisting: false });
    tab.resource = { uri: Uri.from(snapshot.uri).toString(), owner };
    let view = entry.views.get(tab.tabId);
    if (!view) {
      view = { ready: Promise.withResolvers<VscodeTextEditor>() };
      entry.views.set(tab.tabId, view);
    }
    const activeView = view;
    tab.scope.run(() =>
      onScopeDispose(() => {
        entry.views.delete(tab.tabId);
        activeView.ready.reject(new Error("Virtual document closed before its editor opened"));
        this.releaseEntry(descriptor.key);
      }),
    );
    return activeView.editor ? Promise.resolve(activeView.editor) : activeView.ready.promise;
  }

  showDiff(
    owner: string,
    original: ResolvedVirtualDiffSide,
    modified: ResolvedVirtualDiffSide,
    title: string | undefined,
    onCloseVirtual: (documentId: string, uri: TextDocumentSnapshot["uri"]) => void,
    options?: OpenTabOptions,
  ): Promise<VscodeTextEditor | undefined> {
    const originalUri = original.kind === "file" ? original.uri : original.snapshot.uri;
    const modifiedUri = modified.kind === "file" ? modified.uri : modified.snapshot.uri;
    const diffKey = `${Uri.from(originalUri).toString()}->${Uri.from(modifiedUri).toString()}`;
    const label = title || `${sideTitle(original)} ↔ ${sideTitle(modified)}`;
    const descriptor = new VirtualDiffEditorTab({
      owner,
      diffKey,
      original: originalUri,
      modified: modifiedUri,
      label,
    });

    const bindSide = (side: ResolvedVirtualDiffSide): DiffSideBinding => {
      if (side.kind === "file") return side;
      const entryKey = virtualTabKey(owner, side.documentId);
      this.ensureEntry(owner, side.documentId, side.snapshot, () =>
        onCloseVirtual(side.documentId, side.snapshot.uri),
      );
      return { kind: "virtual", entryKey, documentId: side.documentId };
    };

    const left = bindSide(original);
    const right = bindSide(modified);
    let diffEntry = this.diffEntries.get(descriptor.key);
    if (!diffEntry) {
      diffEntry = { left, right, views: new Map() };
      this.diffEntries.set(descriptor.key, diffEntry);
    }

    const existing = [...this.tabs.tabs.values()].find(
      (tab) => tab.descriptor.key === descriptor.key,
    );
    if (existing) {
      const existingView = diffEntry.views.get(existing.tabId);
      if (existingView) {
        if (!options?.preserveFocus) this.tabs.reveal(existing.tabId);
        if (title) existing.title = title;
        return existingView.monaco ? Promise.resolve(existingView.editor) : existingView.ready.promise;
      }
      this.tabs.close(existing.tabId);
    }

    const tab = this.tabs.open(descriptor, { ...options, reuseExisting: false });
    tab.resource =
      modified.kind === "file"
        ? { uri: Uri.from(modifiedUri).toString() }
        : { uri: Uri.from(modifiedUri).toString(), owner };
    let view = diffEntry.views.get(tab.tabId);
    if (!view) {
      view = { ready: Promise.withResolvers<VscodeTextEditor | undefined>() };
      diffEntry.views.set(tab.tabId, view);
    }
    const activeView = view;
    if (left.kind === "virtual") this.entries.get(left.entryKey)?.diffViews.add(tab.tabId);
    if (right.kind === "virtual") this.entries.get(right.entryKey)?.diffViews.add(tab.tabId);
    const current = diffEntry;
    tab.scope.run(() =>
      onScopeDispose(() => {
        current.views.delete(tab.tabId);
        activeView.ready.resolve(undefined);
        if (!current.views.size) this.diffEntries.delete(descriptor.key);
        if (left.kind === "virtual") {
          this.entries.get(left.entryKey)?.diffViews.delete(tab.tabId);
          this.releaseEntry(left.entryKey);
        }
        if (right.kind === "virtual") {
          this.entries.get(right.entryKey)?.diffViews.delete(tab.tabId);
          this.releaseEntry(right.entryKey);
        }
      }),
    );
    return activeView.monaco ? Promise.resolve(activeView.editor) : activeView.ready.promise;
  }

  getEditor(tabId: string): monaco.editor.IStandaloneCodeEditor | undefined {
    for (const entry of this.entries.values()) {
      const editor = entry.views.get(tabId)?.monaco;
      if (editor) return editor;
    }
    for (const entry of this.diffEntries.values()) {
      const editor = entry.views.get(tabId)?.monaco?.getModifiedEditor();
      if (editor) return editor;
    }
    return undefined;
  }

  update(owner: string, documentId: string, snapshot: TextDocumentSnapshot): void {
    const entry = this.entries.get(virtualTabKey(owner, documentId));
    if (!entry || entry.document.version >= snapshot.version) return;
    // An in-flight content snapshot can still carry the previous language.
    entry.document.update({ ...snapshot, languageId: entry.document.languageId });
    if (entry.model.getValue() !== snapshot.text) entry.model.setValue(snapshot.text);
  }

  setLanguage(owner: string, documentId: string, languageId: string): void {
    const entry = this.entries.get(virtualTabKey(owner, documentId));
    if (!entry || entry.document.languageId === languageId) return;
    entry.document.update({ ...entry.document.toJSON(), languageId });
    monaco.editor.setModelLanguage(entry.model, languageId);
  }

  close(owner: string, documentId?: string): void {
    for (const tab of this.tabs.tabs.values()) {
      const descriptor = tab.descriptor;
      if (
        descriptor instanceof VirtualTextEditorTab &&
        descriptor.owner === owner &&
        (documentId === undefined || descriptor.documentId === documentId)
      ) {
        this.tabs.close(tab.tabId);
      } else if (descriptor instanceof VirtualDiffEditorTab && descriptor.owner === owner) {
        const entry = this.diffEntries.get(descriptor.key);
        const matchesDoc =
          documentId === undefined ||
          (entry?.left.kind === "virtual" && entry.left.documentId === documentId) ||
          (entry?.right.kind === "virtual" && entry.right.documentId === documentId);
        if (matchesDoc) this.tabs.close(tab.tabId);
      }
    }
  }
}
