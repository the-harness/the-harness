import { inject, optionalInject } from "@harness/di";
import type { FsPath } from "@harness/fs";
import {
  UiEditorService,
  FileEditorTabDescriptor,
  DiffEditorTabDescriptor,
  openDiffEditorTab,
  openFileEditorTab,
  type EditorDocument,
} from "@harness/ui-editor";
import { type OpenTabOptions, UiTabsService } from "@harness/ui-tabs";
import { UiFileIconsService } from "@harness/ui-file-icons";
import { UiNotificationService } from "@harness/ui-notifications";
import * as monaco from "monaco-editor";
import { SnippetController2 } from "monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2.js";
import {
  computed,
  nextTick,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  unref,
  watch,
  type ComputedRef,
  type ShallowRef,
} from "vue";
import {
  TabGroupsData,
  TextEditorSelectionChangeKind,
  type TextDocumentData,
  type TextDocumentSnapshot,
  Uri,
  type ResolvedTextEditorOptions,
  type SnippetString,
  type SnippetTextEdit,
  type TabGroupsSnapshot,
  type TextEditorOptions,
  type WindowState,
} from "@harness/vscode-types";
import {
  EventEmitter,
  Position,
  Range,
  Selection,
  VscodeTextDocument,
  VscodeWorkspaceCompatService,
  type Disposable,
} from "@harness/vscode-workspace-compat";
import {
  VirtualDiffEditorTab,
  VirtualTextEditorTab,
  VirtualTextEditorTabs,
  type ResolvedVirtualDiffSide,
  type VirtualDiffSide,
} from "./virtual-text-editor-tabs.ts";
export type { VirtualDiffSide } from "./virtual-text-editor-tabs.ts";
import { applyEditorOptions, observeEditorOptions, readEditorOptions } from "./editor-options.ts";

export interface TextEditorDecorationType extends Disposable {
  readonly key: string;
}

export interface DecorationRenderOptions {
  backgroundColor?: string | { id: string };
  color?: string | { id: string };
  border?: string;
  borderColor?: string | { id: string };
  borderStyle?: string;
  borderWidth?: string;
  borderRadius?: string;
  fontStyle?: string;
  fontWeight?: string;
  textDecoration?: string;
  cursor?: string;
  opacity?: string;
  isWholeLine?: boolean;
  light?: DecorationRenderOptions;
  dark?: DecorationRenderOptions;
}

export interface TextEditorEdit {
  replace(location: Range | Position, value: string): void;
  insert(location: Position, value: string): void;
  delete(location: Range): void;
  setEndOfLine(endOfLine: 1 | 2): void;
}

export interface DecorationOptions {
  readonly range: Range;
  readonly hoverMessage?:
    | string
    | { value: string; isTrusted?: boolean }
    | readonly { value: string; isTrusted?: boolean }[];
}

export interface TextDocumentShowOptions {
  readonly label?: string;
  readonly viewColumn?: number;
  readonly preserveFocus?: boolean;
  readonly preview?: boolean;
  readonly selection?: Range;
}

function toMonacoRange(range: Range): monaco.IRange {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}
function fromMonacoRange(range: monaco.IRange): Range {
  return new Range(
    new Position(range.startLineNumber - 1, range.startColumn - 1),
    new Position(range.endLineNumber - 1, range.endColumn - 1),
  );
}
function fromMonacoSelection(selection: monaco.Selection): Selection {
  return new Selection(
    new Position(selection.selectionStartLineNumber - 1, selection.selectionStartColumn - 1),
    new Position(selection.positionLineNumber - 1, selection.positionColumn - 1),
  );
}

function selectionChangeKind(source: string): TextEditorSelectionChangeKind | undefined {
  switch (source) {
    case "keyboard":
      return TextEditorSelectionChangeKind.Keyboard;
    case "mouse":
      return TextEditorSelectionChangeKind.Mouse;
    case "api":
    case "code.jump":
    case "code.navigation":
      return TextEditorSelectionChangeKind.Command;
  }
  return undefined;
}

export interface TextEditorDiffChange {
  readonly original: { readonly startLineNumber: number; readonly endLineNumberExclusive: number };
  readonly modified: { readonly startLineNumber: number; readonly endLineNumberExclusive: number };
  readonly kind: number;
}

export interface TextEditorDiffInformation {
  readonly documentVersion: number;
  readonly original?: Uri;
  readonly modified: Uri;
  readonly changes: readonly TextEditorDiffChange[];
  readonly isStale: boolean;
}

function toLineRange(startLineNumber: number, endLineNumber: number) {
  if (endLineNumber === 0) {
    const line = startLineNumber + 1;
    return { startLineNumber: line, endLineNumberExclusive: line };
  }
  return { startLineNumber, endLineNumberExclusive: endLineNumber + 1 };
}

function toDiffChanges(lineChanges: readonly monaco.editor.ILineChange[] | null): TextEditorDiffChange[] {
  if (!lineChanges) return [];
  return lineChanges.map((change) => ({
    original: toLineRange(change.originalStartLineNumber, change.originalEndLineNumber),
    modified: toLineRange(change.modifiedStartLineNumber, change.modifiedEndLineNumber),
    kind:
      change.originalEndLineNumber === 0
        ? 1
        : change.modifiedEndLineNumber === 0
          ? 2
          : 3,
  }));
}

export class VscodeTextEditor {
  private readonly decorationIds = new Map<string, string[]>();
  private readonly readonlySource: ShallowRef<boolean>;
  private diffSource?: {
    readonly original?: Uri;
    readonly diffEditor: monaco.editor.IStandaloneDiffEditor;
  };

  constructor(
    private readonly documentSource: TextDocumentData | ComputedRef<TextDocumentData>,
    private readonly editor: monaco.editor.IStandaloneCodeEditor,
    private readonly decorationOptions: (key: string) => DecorationRenderOptions | undefined = () => undefined,
    private readonly readViewColumn: () => number | undefined = () => undefined,
    readonlySource = shallowRef(
      editor.getOption(monaco.editor.EditorOption.readOnly),
    ),
  ) {
    this.readonlySource = readonlySource;
  }

  /** @internal */
  get id(): string {
    return this.editor.getId();
  }

  get isReadonly(): boolean {
    return this.readonlySource.value;
  }

  async runAction(id: string, args?: unknown): Promise<void> {
    await this.editor.getAction(id)?.run(args);
  }

  get isFocused(): boolean {
    return this.editor.hasTextFocus();
  }

  get document(): TextDocumentData {
    return unref(this.documentSource);
  }

  get selection(): Selection {
    const selection = this.editor.getSelection();
    return selection
      ? fromMonacoSelection(selection)
      : new Selection(new Position(0, 0), new Position(0, 0));
  }
  set selection(value: Selection) {
    this.selections = [value];
  }
  get selections(): readonly Selection[] {
    return (this.editor.getSelections() ?? []).map(fromMonacoSelection);
  }
  set selections(values: readonly Selection[]) {
    if (!values.length) throw new Error("selections must not be empty");
    this.editor.setSelections(
      values.map((selection) => ({
        selectionStartLineNumber: selection.anchor.line + 1,
        selectionStartColumn: selection.anchor.character + 1,
        positionLineNumber: selection.active.line + 1,
        positionColumn: selection.active.character + 1,
      })),
    );
  }
  get visibleRanges(): readonly Range[] {
    return this.editor.getVisibleRanges().map(fromMonacoRange);
  }
  get viewColumn(): number | undefined {
    return this.readViewColumn();
  }
  /** @internal */
  setDiffSource(
    source: { readonly original?: Uri; readonly diffEditor: monaco.editor.IStandaloneDiffEditor } | undefined,
  ): void {
    this.diffSource = source;
  }
  get diffInformation(): readonly TextEditorDiffInformation[] | undefined {
    if (!this.diffSource) return undefined;
    return [
      {
        documentVersion: this.document.version,
        original: this.diffSource.original,
        modified: this.document.uri,
        changes: toDiffChanges(this.diffSource.diffEditor.getLineChanges()),
        isStale: false,
      },
    ];
  }
  get options(): ResolvedTextEditorOptions {
    return readEditorOptions(this.editor);
  }
  set options(value: TextEditorOptions) {
    applyEditorOptions(this.editor, value);
  }

  async insertSnippet(
    snippet: SnippetString,
    location?: Position | Range | readonly Position[] | readonly Range[],
    options: { undoStopBefore?: boolean; undoStopAfter?: boolean } = {},
  ): Promise<boolean> {
    const model = this.editor.getModel();
    if (!model || this.editor.getOption(monaco.editor.EditorOption.readOnly)) return false;
    if (typeof snippet?.value !== "string") throw new TypeError("Invalid snippet");
    if (location !== undefined) {
      const locations: readonly (Position | Range)[] = Array.isArray(location)
        ? location
        : [location as Position | Range];
      if (!locations.length) return false;
      const ranges = locations.map((value) =>
        model.validateRange(
          toMonacoRange(
            Range.isRange(value)
              ? Range.of(value)
              : new Range(Position.of(value), Position.of(value)),
          ),
        ),
      );
      const sorted = [...ranges].sort(monaco.Range.compareRangesUsingStarts);
      for (let i = 1; i < sorted.length; i++) {
        if (monaco.Range.areIntersecting(sorted[i - 1]!, sorted[i]!))
          throw new Error("Overlapping ranges are not allowed");
      }
      this.editor.setSelections(ranges.map((range) => monaco.Selection.fromRange(range, monaco.SelectionDirection.RTL)));
    }
    const controller = SnippetController2.get(this.editor);
    if (!controller) throw new Error("Snippet controller is unavailable");
    controller.insert(snippet.value, options);
    return true;
  }

  applySnippetEdits(edits: readonly SnippetTextEdit[]): boolean {
    const model = this.editor.getModel();
    if (!model || this.editor.getOption(monaco.editor.EditorOption.readOnly) || !edits.length)
      return false;
    const prepared = [];
    for (const edit of edits) {
      if (typeof edit.snippet?.value !== "string" || edit.keepWhitespace) return false;
      const range = toMonacoRange(edit.range);
      if (![range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn]
        .every((value) => Number.isInteger(value) && value > 0)) return false;
      const valid = model.validateRange(range);
      if (!monaco.Range.equalsRange(range, valid)) return false;
      prepared.push({ range: valid, template: edit.snippet.value });
    }
    prepared.sort((a, b) => monaco.Range.compareRangesUsingStarts(a.range, b.range));
    for (let i = 1; i < prepared.length; i++)
      if (monaco.Range.areIntersecting(prepared[i - 1]!.range, prepared[i]!.range) ||
        monaco.Range.equalsRange(prepared[i - 1]!.range, prepared[i]!.range)) return false;
    const controller = SnippetController2.get(this.editor);
    if (!controller) return false;
    this.editor.focus();
    controller.insert(prepared, { undoStopBefore: true, undoStopAfter: true });
    return true;
  }

  async edit(
    callback: (editBuilder: TextEditorEdit) => void,
    options: { undoStopBefore?: boolean; undoStopAfter?: boolean } = {},
  ): Promise<boolean> {
    const model = this.editor.getModel();
    if (!model || this.editor.getOption(monaco.editor.EditorOption.readOnly)) return false;
    const version = model.getVersionId();
    const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
    let endOfLine: 1 | 2 | undefined;
    let active = true;
    const add = (range: Range, text: string) => {
      if (!active) throw new Error("Edit builder can only be used during the callback");
      edits.push({ range: toMonacoRange(range), text, forceMoveMarkers: true });
    };
    try {
      callback({
        replace: (location, text) =>
          add(location instanceof Position ? new Range(location, location) : location, text),
        insert: (location, text) => add(new Range(location, location), text),
        delete: (range) => add(range, ""),
        setEndOfLine: (value) => {
          if (!active) throw new Error("Edit builder can only be used during the callback");
          if (value !== 1 && value !== 2) throw new Error("Invalid end of line sequence");
          endOfLine = value;
        },
      });
    } finally {
      active = false;
    }
    if (model !== this.editor.getModel() || model.getVersionId() !== version) return false;
    const ranges = edits
      .map((edit) => model.validateRange(edit.range))
      .sort(monaco.Range.compareRangesUsingStarts);
    for (let i = 1; i < ranges.length; i++) {
      if (monaco.Range.areIntersecting(ranges[i - 1]!, ranges[i]!))
        throw new Error("Overlapping ranges are not allowed");
    }
    if (options.undoStopBefore !== false) this.editor.pushUndoStop();
    const applied = !edits.length || this.editor.executeEdits("vscode-compat", edits);
    if (applied && endOfLine)
      model.pushEOL(
        endOfLine === 2 ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
      );
    if (options.undoStopAfter !== false) this.editor.pushUndoStop();
    return applied;
  }

  revealRange(range: Range, revealType = 0): void {
    const converted = toMonacoRange(range);
    if (revealType === 1) this.editor.revealRangeInCenter(converted);
    else if (revealType === 2) this.editor.revealRangeInCenterIfOutsideViewport(converted);
    else if (revealType === 3) this.editor.revealRangeAtTop(converted);
    else this.editor.revealRange(converted);
  }
  focus(): void {
    this.editor.focus();
  }

  clearDecoration(key: string): void {
    this.editor.deltaDecorations(this.decorationIds.get(key) ?? [], []);
    this.decorationIds.delete(key);
  }

  setDecorations(
    decorationType: TextEditorDecorationType,
    rangesOrOptions: readonly (Range | DecorationOptions)[],
  ): void {
    const options = this.decorationOptions(decorationType.key);
    const next = this.editor.deltaDecorations(
      this.decorationIds.get(decorationType.key) ?? [],
      rangesOrOptions.map((item) => {
        const range = "range" in item ? item.range : item;
        const hover = "range" in item ? item.hoverMessage : undefined;
        return {
          range: toMonacoRange(range),
          options: {
            isWholeLine: options?.isWholeLine,
            className: options?.isWholeLine ? decorationType.key : undefined,
            inlineClassName: options?.isWholeLine ? undefined : decorationType.key,
            hoverMessage:
              typeof hover === "string"
                ? { value: hover }
                : Array.isArray(hover)
                  ? [...hover]
                  : (hover as { value: string; isTrusted?: boolean } | undefined),
          },
        };
      }),
    );
    this.decorationIds.set(decorationType.key, next);
  }
}

export class VscodeWindowCompatService {
  private readonly notifications = inject(UiNotificationService);
  private readonly editorService = inject(UiEditorService);
  private readonly workspaceCompat = inject(VscodeWorkspaceCompatService);
  private readonly tabs = inject(UiTabsService);
  private readonly fileIcons = optionalInject(UiFileIconsService);
  private readonly editorInstances = shallowReactive(
    new Map<
      monaco.editor.IStandaloneCodeEditor,
      { source: EditorDocument | TextDocumentData; wrapped: VscodeTextEditor }
    >(),
  );
  private readonly activeEditor = shallowRef<VscodeTextEditor>();
  private readonly virtualTabs = new VirtualTextEditorTabs(
    this.tabs,
    this.editorService,
    (document, editor) => this.attachEditor(document, document, editor),
    this.fileIcons,
    (modifiedEditor, diffEditor, original) => this.attachDiffSource(modifiedEditor, diffEditor, original),
  );
  private virtualDocumentResolver?: (
    uri: Uri,
  ) => Promise<{ owner: string; documentId: string; snapshot: TextDocumentSnapshot } | undefined>;
  private readonly diffInformationEmitter = new EventEmitter<{
    readonly textEditor: VscodeTextEditor;
    readonly diffInformation: readonly TextEditorDiffInformation[] | undefined;
  }>();
  private readonly activeEditorEmitter = new EventEmitter<VscodeTextEditor | undefined>();
  private readonly visibleEditorsEmitter = new EventEmitter<readonly VscodeTextEditor[]>();
  private readonly selectionEmitter = new EventEmitter<{
    textEditor: VscodeTextEditor;
    selections: readonly Selection[];
    kind?: TextEditorSelectionChangeKind;
  }>();
  private readonly visibleRangesEmitter = new EventEmitter<{
    textEditor: VscodeTextEditor;
    visibleRanges: readonly Range[];
  }>();
  private readonly decorationTypes = new Map<string, DecorationRenderOptions>();
  private readonly viewColumnEmitter = new EventEmitter<{ textEditor: VscodeTextEditor; viewColumn: number | undefined }>();
  private readonly optionsEmitter = new EventEmitter<{
    textEditor: VscodeTextEditor;
    options: ResolvedTextEditorOptions;
  }>();
  private readonly pendingEditors = new Set<(error: Error) => void>();
  private decorationCounter = 0;
  private lastActiveTabGroupId: string | undefined;
  private readonly stateValue = shallowRef<WindowState>(
    Object.freeze({
      focused: typeof document !== "undefined" && document.hasFocus(),
      active: typeof document !== "undefined",
    }),
  );
  private readonly stateEmitter = new EventEmitter<WindowState>();
  readonly windowState = computed(() => this.stateValue.value);
  readonly onDidChangeWindowState = this.stateEmitter.event;
  readonly tabGroups = new TabGroupsData((kind, ids, preserveFocus) =>
    kind === "tabs" ? this.closeTabs(ids, preserveFocus) : this.closeTabGroups(ids, preserveFocus),
  );
  readonly tabGroupsSnapshot = computed<TabGroupsSnapshot>(() => {
    const groups = this.tabs.groups.value.filter(
      (group) => group.tabIds.length > 0 || !group.hasForeignPanels,
    );
    if (!groups.length) {
      const group = this.tabs.groups.value.find((group) => group.isActive) ?? this.tabs.groups.value[0];
      if (group) groups.push(group);
    }
    groups.sort((left, right) => {
      const a = this.tabs.groupBounds(left.id);
      const b = this.tabs.groupBounds(right.id);
      return a && b ? a.top - b.top || a.left - b.left : 0;
    });
    const active =
      groups.find((group) => group.isActive) ??
      groups.find((group) => group.id === this.lastActiveTabGroupId) ??
      groups[0];
    if (active) this.lastActiveTabGroupId = active.id;
    return {
      groups: groups.map((group, index) => ({
        id: group.id,
        viewColumn: index + 1,
        isActive: group === active,
        tabs: group.tabIds.flatMap((id) => {
          const tab = this.tabs.get(id);
          if (!tab) return [];
          const doc =
            tab.descriptor instanceof FileEditorTabDescriptor
              ? tab.descriptor.path
                ? this.editorService.getDocument(tab.descriptor.path)
                : this.editorService.getDocumentById(tab.descriptor.documentId)
              : undefined;
          const original =
            tab.descriptor instanceof DiffEditorTabDescriptor
              ? tab.descriptor.originalPath
                ? this.editorService.getDocument(tab.descriptor.originalPath)
                : this.editorService.getDocumentById(tab.descriptor.originalDocumentId)
              : undefined;
          return [
            {
              id,
              label: original ? tab.title : doc?.name ?? tab.title,
              input:
                tab.descriptor instanceof VirtualDiffEditorTab
                  ? {
                      kind: "textDiff" as const,
                      original: tab.descriptor.original,
                      modified: tab.descriptor.modified,
                    }
                  : tab.descriptor instanceof VirtualTextEditorTab
                    ? { kind: "text" as const, uri: tab.descriptor.resource }
                  : original && doc
                    ? {
                        kind: "textDiff" as const,
                        original: this.workspaceCompat.toUri(original.path).toJSON(),
                        modified: this.workspaceCompat.toUri(doc.path).toJSON(),
                      }
                    : doc
                      ? { kind: "text" as const, uri: this.workspaceCompat.toUri(doc.path).toJSON() }
                      : { kind: "unknown" as const },
              isActive: group.activeTabId === id,
              isDirty: tab.dirty || (doc !== undefined && this.editorService.isDirty(doc.path)),
              isPinned: group.pinnedTabIds.includes(id),
              isPreview: doc !== undefined && this.editorService.previewPath.value === doc.key,
            },
          ];
        }),
      })),
    };
  });
  readonly onDidChangeActiveTextEditor = this.activeEditorEmitter.event;
  readonly onDidChangeVisibleTextEditors = this.visibleEditorsEmitter.event;
  readonly onDidChangeTextEditorSelection = this.selectionEmitter.event;
  readonly onDidChangeTextEditorViewColumn = this.viewColumnEmitter.event;
  readonly onDidChangeTextEditorOptions = this.optionsEmitter.event;
  readonly onDidChangeTextEditorVisibleRanges = this.visibleRangesEmitter.event;
  readonly onDidChangeTextEditorDiffInformation = this.diffInformationEmitter.event;
  readonly visibleTextEditors: ComputedRef<readonly VscodeTextEditor[]> = computed(() =>
    [...this.editorInstances.values()].map(({ wrapped }) => wrapped),
  );
  readonly activeTextEditor: ComputedRef<VscodeTextEditor | undefined> = computed(
    () => this.activeEditor.value,
  );

  constructor() {
    this.editorService.registerEditorHook((path, editor) =>
      this.registerMonacoEditor(path, editor as monaco.editor.IStandaloneCodeEditor),
    );
    this.editorService.registerDiffHook((modifiedEditor, source) =>
      this.attachDiffSource(
        modifiedEditor,
        source.diffEditor,
        source.originalPath ? this.workspaceCompat.toUri(source.originalPath) : undefined,
      ),
    );
    watch(this.tabGroupsSnapshot, (snapshot) => this.tabGroups.update(snapshot), {
      immediate: true,
      flush: "sync",
    });
    watch(
      () => this.visibleTextEditors.value.map((textEditor) => ({ textEditor, viewColumn: textEditor.viewColumn })),
      (next, previous) => {
        for (const entry of next) {
          const before = previous?.find((item) => item.textEditor === entry.textEditor);
          if (before?.viewColumn !== undefined && before.viewColumn !== entry.viewColumn) this.viewColumnEmitter.fire(entry);
        }
      },
      { flush: "post" },
    );
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      const update = (patch: Partial<WindowState>) => {
        const next = Object.freeze({ ...this.stateValue.value, ...patch });
        if (
          next.focused === this.stateValue.value.focused &&
          next.active === this.stateValue.value.active
        )
          return;
        this.stateValue.value = next;
        this.stateEmitter.fire(next);
      };
      const focus = () => update({ focused: document.hasFocus() });
      let idleIntervals = 0;
      let inactiveTimer: ReturnType<typeof setTimeout> | undefined;
      const activity = () => {
        idleIntervals = 0;
        if (inactiveTimer) clearTimeout(inactiveTimer);
        inactiveTimer = undefined;
        update({ active: true });
      };
      const interval = setInterval(() => {
        if (++idleIntervals === 2)
          inactiveTimer = setTimeout(() => update({ active: false }), 10_000);
      }, 30_000);
      window.addEventListener("focus", focus);
      window.addEventListener("blur", focus);
      for (const event of ["touchstart", "mousedown", "keydown"])
        document.addEventListener(event, activity, { capture: true, passive: true });
      onScopeDispose(() => {
        clearInterval(interval);
        if (inactiveTimer) clearTimeout(inactiveTimer);
        window.removeEventListener("focus", focus);
        window.removeEventListener("blur", focus);
        for (const event of ["touchstart", "mousedown", "keydown"])
          document.removeEventListener(event, activity, true);
      });
    }
    onScopeDispose(() => {
      for (const reject of this.pendingEditors) reject(new Error("Editor service disposed"));
      this.pendingEditors.clear();
      this.activeEditorEmitter.dispose();
      this.visibleEditorsEmitter.dispose();
      this.selectionEmitter.dispose();
      this.visibleRangesEmitter.dispose();
      this.optionsEmitter.dispose();
      this.stateEmitter.dispose();
      this.tabGroups.dispose();
    });
  }

  private workspaceFileEditors(): Map<string, VscodeTextDocument> {
    const documents = new Map<string, VscodeTextDocument>();
    for (const { descriptor } of this.tabs.tabs.values()) {
      if (!(descriptor instanceof FileEditorTabDescriptor)) continue;
      const file = descriptor.path
        ? this.editorService.getDocument(descriptor.path)
        : this.editorService.getDocumentById(descriptor.documentId);
      if (!file || file.binary || file.tooLarge) continue;
      const uri = this.workspaceCompat.toUri(file.path);
      const key = file.path.key;
      if (documents.has(key) || !this.workspaceCompat.getWorkspaceFolder(uri)) continue;
      const document = this.workspaceCompat.getTextDocument(file.path);
      if (document) {
        documents.set(key, document);
        documents.set(uri.toString(), document);
      }
    }
    return documents;
  }

  async saveFileEditor(uri: Uri): Promise<Uri | undefined> {
    if (uri.scheme !== "file" && uri.scheme !== "harness-fs") return undefined;
    const resolved = this.workspaceCompat.resolveOsFsPath(uri);
    const editors = this.workspaceFileEditors();
    const document = (resolved ? editors.get(resolved.key) : undefined) ?? editors.get(uri.toString());
    if (await document?.save()) return uri;
    return undefined;
  }

  async saveAllFileEditors(): Promise<boolean> {
    const dirty = [...this.editorService.documents.values()]
      .filter(
        (document) =>
          !document.binary &&
          !document.tooLarge &&
          this.workspaceCompat.getWorkspaceFolder(this.workspaceCompat.toUri(document.path)) &&
          this.editorService.isDirty(document.path),
      )
      .flatMap((document) => this.workspaceCompat.getTextDocument(document.path) ?? []);
    const saved = await Promise.all(dirty.map((document) => document.save()));
    return saved.every(Boolean);
  }

  async closeTabs(ids: readonly string[], preserveFocus = false): Promise<boolean> {
    const activeGroup = this.tabGroupsSnapshot.value.groups.find((group) => group.isActive)?.id;
    let allClosed = true;
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (!tab) {
        allClosed = false;
        continue;
      }
      const documents =
        tab.descriptor instanceof FileEditorTabDescriptor
          ? tab.descriptor instanceof DiffEditorTabDescriptor &&
              (tab.descriptor.originalPath || tab.descriptor.path)
            ? [
                tab.descriptor.originalPath
                  ? this.editorService.getDocument(tab.descriptor.originalPath)
                  : this.editorService.getDocumentById(tab.descriptor.originalDocumentId),
                tab.descriptor.path
                  ? this.editorService.getDocument(tab.descriptor.path)
                  : this.editorService.getDocumentById(tab.descriptor.documentId),
              ].filter((doc): doc is EditorDocument => doc !== undefined)
            : tab.descriptor.path
              ? [this.editorService.getDocument(tab.descriptor.path)].filter(
                  (doc): doc is EditorDocument => doc !== undefined,
                )
              : tab.descriptor.documentIds.flatMap(
                  (docId) => this.editorService.getDocumentById(docId) ?? [],
                )
          : [];
      const discarded = documents.filter(
        (doc) =>
          this.editorService.isDirty(doc.path) &&
          ![...this.tabs.tabs.values()].some(
            (item) =>
              item !== tab &&
              item.descriptor instanceof FileEditorTabDescriptor &&
              (item.descriptor.paths.length > 0
                ? item.descriptor.paths.some((p) => p.equals(doc.path))
                : item.descriptor.documentIds.includes(doc.id)),
          ),
      );
      if (discarded.length || (!documents.length && tab.dirty)) {
        if (
          typeof window === "undefined" ||
          !window.confirm(
            `Discard unsaved changes in ${discarded.map((doc) => doc.name).join(", ") || tab.descriptor.defaultTitle}?`,
          )
        ) {
          allClosed = false;
          continue;
        }
      }
      this.tabs.close(id);
      for (const doc of discarded) this.editorService.closeDocument(doc.path);
      if (this.tabs.get(id)) allClosed = false;
    }
    if (preserveFocus && activeGroup) this.tabs.focusGroup(activeGroup);
    return allClosed;
  }

  async closeTabGroups(ids: readonly string[], preserveFocus = false): Promise<boolean> {
    const activeGroup = this.tabGroupsSnapshot.value.groups.find((group) => group.isActive)?.id;
    let allClosed = true;
    for (const id of ids) {
      const group = this.tabs.groups.value.find((candidate) => candidate.id === id);
      if (!group) {
        allClosed = false;
        continue;
      }
      if (!(await this.closeTabs(group.tabIds, preserveFocus))) {
        allClosed = false;
        continue;
      }
      if (!group.hasForeignPanels) this.tabs.closeGroup(id);
    }
    if (preserveFocus && activeGroup) this.tabs.focusGroup(activeGroup);
    return allClosed;
  }

  registerMonacoEditor(path: FsPath, editor: monaco.editor.IStandaloneCodeEditor): () => void {
    const source = this.editorService.getDocument(path);
    if (!source) throw new Error(`No text document for editor: ${path.display}`);
    const document = computed(
      () =>
        this.workspaceCompat.getTextDocument(source.path) ??
        new VscodeTextDocument(source, this.editorService, (p) => this.workspaceCompat.toUri(p)),
    );
    const model = editor.getModel();
    if (model) this.workspaceCompat.setModelDocumentUri(model, this.workspaceCompat.toUri(source.path));
    const mounted = this.attachEditor(source, document, editor);
    const opener = monaco.editor.registerEditorOpener({
      openCodeEditor: async (from, resource, target) => {
        if (from !== editor || (resource.scheme !== "file" && resource.scheme !== "harness-fs")) {
          return false;
        }
        const uri = Uri.from(resource);
        if (!this.workspaceCompat.getWorkspaceFolder(uri)) return false;
        const selection =
          target &&
          fromMonacoRange(
            monaco.Range.isIRange(target) ? target : monaco.Range.fromPositions(target),
          );
        try {
          await this.showTextDocument(uri, { selection });
        } catch (error) {
          this.notifications.error(error instanceof Error ? error.message : String(error));
        }
        return true;
      },
    });
    const stopPathWatch = watch(
      () => source.key,
      () => {
        if (model) this.workspaceCompat.setModelDocumentUri(model, this.workspaceCompat.toUri(source.path));
        if (this.editorInstances.get(editor)?.wrapped !== mounted.editor) return;
        this.visibleEditorsEmitter.fire(this.visibleTextEditors.value);
        if (this.activeEditor.value === mounted.editor) this.activeEditorEmitter.fire(mounted.editor);
      },
      { flush: "post" },
    );
    return () => {
      opener.dispose();
      stopPathWatch();
      mounted.dispose();
      if (model && ![...this.editorInstances.keys()].some((view) => view.getModel() === model)) {
        this.workspaceCompat.setModelDocumentUri(model, undefined);
      }
    };
  }

  private attachEditor(
    source: EditorDocument | TextDocumentData,
    document: TextDocumentData | ComputedRef<TextDocumentData>,
    editor: monaco.editor.IStandaloneCodeEditor,
  ) {
    const readonlySource = shallowRef(editor.getOption(monaco.editor.EditorOption.readOnly));
    const readonlyOptions = editor.onDidChangeConfiguration(() => {
      readonlySource.value = editor.getOption(monaco.editor.EditorOption.readOnly);
    });
    const wrapped = new VscodeTextEditor(
      document,
      editor,
      (key) => this.decorationTypes.get(key),
      () => this.tabGroupsSnapshot.value.groups.find((group) =>
        group.tabs.some((tab) => (this.editorService.getEditorView(tab.id) ?? this.virtualTabs.getEditor(tab.id)) === editor),
      )?.viewColumn,
      readonlySource,
    );
    this.editorInstances.set(editor, { source, wrapped });
    this.visibleEditorsEmitter.fire(this.visibleTextEditors.value);
    const activate = () => {
      if (this.activeEditor.value === wrapped) return;
      this.activeEditor.value = wrapped;
      this.activeEditorEmitter.fire(wrapped);
    };
    if (this.tabs.groups.value.some((group) => group.isActive && group.activeTabId &&
      (this.editorService.getEditorView(group.activeTabId) ?? this.virtualTabs.getEditor(group.activeTabId)) === editor)) activate();
    const focus = editor.onDidFocusEditorText(activate);
    const editorOptions = observeEditorOptions(editor, (options) => {
      this.optionsEmitter.fire({ textEditor: wrapped, options });
    });
    let previousSelections = editor.getSelections() ?? [];
    const selection = editor.onDidChangeCursorSelection((event) => {
      const selections = [event.selection, ...event.secondarySelections];
      if (monaco.Selection.selectionsArrEqual(previousSelections, selections)) return;
      previousSelections = selections;
      this.selectionEmitter.fire({
        textEditor: wrapped,
        selections: selections.map(fromMonacoSelection),
        kind: selectionChangeKind(event.source),
      });
    });
    let previousRanges = JSON.stringify(wrapped.visibleRanges);
    const updateVisibleRanges = () => {
      const visibleRanges = wrapped.visibleRanges;
      const key = JSON.stringify(visibleRanges);
      if (key === previousRanges) return;
      previousRanges = key;
      this.visibleRangesEmitter.fire({ textEditor: wrapped, visibleRanges });
    };
    const scroll = editor.onDidScrollChange(updateVisibleRanges);
    const layout = editor.onDidLayoutChange(updateVisibleRanges);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      focus.dispose();
      selection.dispose();
      editorOptions.dispose();
      readonlyOptions.dispose();
      scroll.dispose();
      layout.dispose();
      if (this.editorInstances.get(editor)?.wrapped !== wrapped) return;
      this.editorInstances.delete(editor);
      this.visibleEditorsEmitter.fire(this.visibleTextEditors.value);
      if (this.activeEditor.value === wrapped) {
        this.activeEditor.value = undefined;
        this.activeEditorEmitter.fire(undefined);
        void nextTick(() => {
          const visible = [...this.editorInstances].filter(([item]) =>
            item.getContainerDomNode().checkVisibility(),
          );
          const focused = visible.find(([item]) => item.hasTextFocus());
          const replacement =
            focused ??
            visible.find(([, registration]) => registration.wrapped === this.activeEditor.value) ??
            visible.find(([, registration]) => registration.source === source) ??
            visible[0];
          const next = replacement?.[1].wrapped;
          if (this.activeEditor.value !== next) {
            this.activeEditor.value = next;
            this.activeEditorEmitter.fire(next);
          }
          if (replacement && !focused) replacement[0].focus();
        });
      }
    };
    return { editor: wrapped, dispose };
  }

  async showVirtualTextDocument(
    owner: string,
    documentId: string,
    snapshot: TextDocumentSnapshot,
    options: TextDocumentShowOptions | number,
    preserveFocus: boolean,
    onClose: () => void,
  ): Promise<VscodeTextEditor> {
    const focusedElement = globalThis.document.activeElement;
    const showOptions = typeof options === "number" ? { viewColumn: options, preserveFocus } : options;
    const editor = await this.virtualTabs.show(
      owner,
      documentId,
      snapshot,
      onClose,
      showOptions.label,
      this.placement(showOptions.viewColumn, showOptions.preserveFocus),
    );
    const revealed = this.revealEditor(editor, showOptions);
    if (showOptions.preserveFocus && focusedElement instanceof HTMLElement) focusedElement.focus();
    return revealed;
  }

  async showVirtualDiff(
    owner: string,
    original: VirtualDiffSide,
    modified: VirtualDiffSide,
    title: string | undefined,
    options: TextDocumentShowOptions | number = {},
    onCloseVirtual: (documentId: string, uri: TextDocumentSnapshot["uri"]) => void = () => {},
  ): Promise<void> {
    const focusedElement = globalThis.document.activeElement;
    const showOptions = typeof options === "number" ? { viewColumn: options } : options;
    const resolveSide = async (side: VirtualDiffSide): Promise<ResolvedVirtualDiffSide> => {
      if (side.kind === "virtual") return side;
      const uri = Uri.from(side.uri);
      const doc = await this.workspaceCompat.openTextDocument(uri);
      const source = this.editorService.getDocument(doc.fsPath);
      if (!source) throw new Error(`Cannot compare text document: ${uri.toString()}`);
      return { kind: "file", doc: source, uri: side.uri };
    };
    const [left, right] = await Promise.all([resolveSide(original), resolveSide(modified)]);
    const editor = await this.virtualTabs.showDiff(
      owner,
      left,
      right,
      title,
      onCloseVirtual,
      { ...this.placement(showOptions.viewColumn, showOptions.preserveFocus), keepMounted: false },
    );
    if (editor) this.revealEditor(editor, showOptions);
    if (showOptions.preserveFocus && focusedElement instanceof HTMLElement) focusedElement.focus();
  }

  updateVirtualTextDocument(
    owner: string,
    documentId: string,
    snapshot: TextDocumentSnapshot,
  ): void {
    this.virtualTabs.update(owner, documentId, snapshot);
  }

  setVirtualTextDocumentLanguage(owner: string, documentId: string, languageId: string): void {
    this.virtualTabs.setLanguage(owner, documentId, languageId);
  }

  closeVirtualTextDocuments(owner: string, documentId?: string): void {
    this.virtualTabs.close(owner, documentId);
  }

  private placement(viewColumn?: number, preserveFocus?: boolean): OpenTabOptions {
    const keepMounted = Boolean(preserveFocus);
    const groups = this.tabGroupsSnapshot.value.groups;
    const active = groups.find((group) => group.isActive) ?? groups[0];
    if (viewColumn === -2 && active) {
      const beside = groups[groups.indexOf(active) + 1];
      return { groupId: beside?.id ?? this.tabs.splitGroup(active.id, "right"), preserveFocus, reuseExisting: false, keepMounted };
    }
    const group = viewColumn && viewColumn > 0 ? groups[Math.min(viewColumn, groups.length) - 1] : active;
    if (viewColumn && viewColumn > groups.length && group) {
      return { groupId: this.tabs.splitGroup(group.id!, "right"), preserveFocus, reuseExisting: false, keepMounted };
    }
    return { groupId: group?.id, preserveFocus, reuseExisting: false, keepMounted };
  }

  async showTextDocument(
    documentOrUri: VscodeTextDocument | Uri,
    options: TextDocumentShowOptions | number = {},
    preserveFocus = false,
  ): Promise<VscodeTextEditor> {
    const focusedElement = globalThis.document.activeElement;
    const document = documentOrUri instanceof VscodeTextDocument
      ? documentOrUri : await this.workspaceCompat.openTextDocument(documentOrUri);
    const showOptions = typeof options === "number" ? { viewColumn: options, preserveFocus } : options;
    const source = this.editorService.getDocument(document.fsPath);
    if (!source) throw new Error(`Cannot show text document: ${document.uri.toString()}`);
    const placement = this.placement(showOptions.viewColumn, showOptions.preserveFocus);
    const group = this.tabs.groups.value.find((item) => item.id === placement.groupId);
    const candidate = group?.tabIds
      .map((id) => this.tabs.get(id))
      .find(
        (tab) =>
          tab?.descriptor instanceof FileEditorTabDescriptor &&
          !(tab.descriptor instanceof DiffEditorTabDescriptor) &&
          (tab.descriptor.path
            ? tab.descriptor.path.equals(source.path)
            : tab.descriptor.documentId === source.id),
      );
    const stale =
      candidate !== undefined &&
      candidate.resource === undefined &&
      this.editorService.getEditorView(candidate.tabId) === undefined;
    if (stale) this.tabs.close(candidate.tabId);
    const existing = stale ? undefined : candidate;
    const tab = existing ?? await openFileEditorTab(this.tabs, this.editorService, {
      path: source.path, preview: showOptions.preview, defaultEditor: true,
    }, placement);
    if (existing && showOptions.preview === false) this.editorService.pinDocument(source.path);
    if (existing && !showOptions.preserveFocus) this.tabs.reveal(tab.tabId);
    const find = () => {
      const view = this.editorService.getEditorView(tab.tabId);
      return view && this.editorInstances.get(view)?.wrapped;
    };
    const editor = find() ?? await new Promise<VscodeTextEditor>((resolve, reject) => {
      const fail = (error: Error) => { subscription.dispose(); this.pendingEditors.delete(fail); reject(error); };
      const subscription = this.onDidChangeVisibleTextEditors(() => {
        const opened = find();
        if (opened) { subscription.dispose(); this.pendingEditors.delete(fail); resolve(opened); }
      });
      this.pendingEditors.add(fail);
    });
    const revealed = this.revealEditor(editor, showOptions);
    if (showOptions.preserveFocus && focusedElement instanceof HTMLElement) focusedElement.focus();
    return revealed;
  }

  private revealEditor(editor: VscodeTextEditor, showOptions: TextDocumentShowOptions): VscodeTextEditor {
    if (showOptions.selection) {
      editor.selection = new Selection(showOptions.selection.start, showOptions.selection.end);
      editor.revealRange(showOptions.selection);
    }
    if (!showOptions.preserveFocus) editor.focus();
    return editor;
  }

  registerVirtualDocumentResolver(
    resolver: (
      uri: Uri,
    ) => Promise<{ owner: string; documentId: string; snapshot: TextDocumentSnapshot } | undefined>,
  ): () => void {
    this.virtualDocumentResolver = resolver;
    return () => {
      if (this.virtualDocumentResolver === resolver) {
        this.virtualDocumentResolver = undefined;
      }
    };
  }

  private attachDiffSource(
    modifiedEditor: monaco.editor.IStandaloneCodeEditor,
    diffEditor: monaco.editor.IStandaloneDiffEditor,
    original?: Uri,
  ): () => void {
    const entry = this.editorInstances.get(modifiedEditor);
    if (!entry) return () => {};
    const wrapped = entry.wrapped;
    wrapped.setDiffSource({ original, diffEditor });
    this.diffInformationEmitter.fire({
      textEditor: wrapped,
      diffInformation: wrapped.diffInformation,
    });
    const listener = diffEditor.onDidUpdateDiff(() => {
      this.diffInformationEmitter.fire({
        textEditor: wrapped,
        diffInformation: wrapped.diffInformation,
      });
    });
    return () => {
      listener.dispose();
      wrapped.setDiffSource(undefined);
      this.diffInformationEmitter.fire({
        textEditor: wrapped,
        diffInformation: undefined,
      });
    };
  }

  async showDiff(
    original: Uri,
    modified: Uri,
    title?: string,
    options: TextDocumentShowOptions = {},
  ): Promise<void> {
    const isFileSide = (uri: Uri) => uri.scheme === "file" || uri.scheme === "harness-fs";
    if (!isFileSide(original) || !isFileSide(modified)) {
      const resolver = this.virtualDocumentResolver;
      if (!resolver) {
        throw new Error("File comparisons require workspace file URIs");
      }
      let owner: string | undefined;
      const resolveVirtualOrFileSide = async (uri: Uri): Promise<VirtualDiffSide> => {
        if (isFileSide(uri)) return { kind: "file", uri: uri.toJSON() };
        const resolved = await resolver(uri);
        if (!resolved) {
          throw new Error(`Cannot compare virtual URI: ${uri.toString()}`);
        }
        owner ??= resolved.owner;
        return {
          kind: "virtual",
          documentId: resolved.documentId,
          snapshot: resolved.snapshot,
        };
      };
      const [left, right] = await Promise.all([
        resolveVirtualOrFileSide(original),
        resolveVirtualOrFileSide(modified),
      ]);
      await this.showVirtualDiff(owner ?? "virtual", left, right, title, options);
      return;
    }
    const documents = await Promise.all([
      this.workspaceCompat.openTextDocument(original),
      this.workspaceCompat.openTextDocument(modified),
    ]);
    const [left, right] = documents.map((doc) => this.editorService.getDocument(doc.fsPath)!);
    const findEditor = () => {
      const tab = [...this.tabs.tabs.values()].find((item) =>
        item.descriptor instanceof DiffEditorTabDescriptor &&
        (item.descriptor.originalPath
          ? item.descriptor.originalPath.equals(left!.path)
          : item.descriptor.originalDocumentId === left!.id) &&
        (item.descriptor.path
          ? item.descriptor.path.equals(right!.path)
          : item.descriptor.documentId === right!.id),
      );
      const view = tab && this.editorService.getEditorView(tab.tabId);
      return view && this.editorInstances.get(view)?.wrapped;
    };
    const open = () => openDiffEditorTab(this.tabs, this.editorService, {
      original: { path: left!.path }, modified: { path: right!.path }, title,
      preserveFocus: options.preserveFocus, preview: options.preview,
    });
    if (options.preserveFocus) {
      await open();
      const mounted = findEditor();
      if (mounted) this.revealEditor(mounted, options);
      return;
    }
    const existing = findEditor();
    let rejectOpen: ((error: Error) => void) | undefined;
    const ready = existing ? Promise.resolve(existing) : new Promise<VscodeTextEditor>((resolve, reject) => {
      const fail = (error: Error) => {
        subscription.dispose();
        this.pendingEditors.delete(fail);
        reject(error);
      };
      const subscription = this.onDidChangeVisibleTextEditors(() => {
        const editor = findEditor();
        if (!editor) return;
        subscription.dispose();
        this.pendingEditors.delete(fail);
        resolve(editor);
      });
      rejectOpen = fail;
      this.pendingEditors.add(fail);
    });
    const opening = open().catch((error) => {
      rejectOpen?.(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
    const [, editor] = await Promise.all([opening, ready]);
    this.revealEditor(editor, options);
  }

  createTextEditorDecorationType(options: DecorationRenderOptions): TextEditorDecorationType {
    const key = `vscode-compat-dec-${++this.decorationCounter}`;
    this.decorationTypes.set(key, options);
    const style = typeof document === "undefined" ? undefined : document.createElement("style");
    const css = (value: DecorationRenderOptions) => {
      const properties = {
        color: "color",
        backgroundColor: "background-color",
        border: "border",
        borderColor: "border-color",
        borderWidth: "border-width",
        borderStyle: "border-style",
        borderRadius: "border-radius",
        fontStyle: "font-style",
        fontWeight: "font-weight",
        textDecoration: "text-decoration",
        cursor: "cursor",
        opacity: "opacity",
      } as const;
      return Object.entries(properties)
        .flatMap(([name, property]) => {
          const raw = value[name as keyof typeof properties];
          return raw === undefined
            ? []
            : [
                `${property}:${typeof raw === "object" ? `var(--vscode-${raw.id.replaceAll(".", "-")})` : raw}`,
              ];
        })
        .join(";");
    };
    if (style) {
      style.textContent = `.${key}{${css(options)}}.monaco-editor.vs .${key}{${css(options.light ?? {})}}.monaco-editor.vs-dark .${key}{${css(options.dark ?? {})}}`;
      document.head.appendChild(style);
    }
    return {
      key,
      dispose: () => {
        if (!this.decorationTypes.delete(key)) return;
        for (const { wrapped } of this.editorInstances.values()) wrapped.clearDecoration(key);
        style?.remove();
      },
    };
  }
}

export { VirtualTextEditorTab, VirtualTextEditorTabs } from "./virtual-text-editor-tabs.ts";
