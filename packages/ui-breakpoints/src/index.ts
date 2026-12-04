import { inject } from "@harness/di";
import { UiEditorService } from "@harness/ui-editor";
import * as monaco from "monaco-editor";
import { computed, onScopeDispose, shallowRef, watch } from "vue";
import "./style.css";

export interface FileBreakpoint {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly enabled: boolean;
  readonly condition?: string;
  readonly hitCondition?: string;
  readonly logMessage?: string;
}

export class UiBreakpointsService {
  private readonly files = inject(UiEditorService);
  private readonly values = shallowRef<readonly FileBreakpoint[]>([]);
  private readonly languages = shallowRef<ReadonlySet<string>>(new Set());
  readonly breakpoints = computed(() => this.values.value);

  constructor() {
    onScopeDispose(
      this.files.registerEditorHook((path, editor) =>
        this.mount(path, editor as monaco.editor.IStandaloneCodeEditor),
      ),
    );
  }

  setSupportedLanguages(languages: readonly string[]): void {
    this.languages.value = new Set(languages);
  }

  upsert(values: readonly FileBreakpoint[]): void {
    const next = new Map(this.values.value.map((value) => [value.id, value]));
    for (const value of values) next.set(value.id, { ...value });
    const updated = [...next.values()];
    if (JSON.stringify(updated) !== JSON.stringify(this.values.value)) this.values.value = updated;
  }

  remove(ids: readonly string[]): void {
    const next = this.values.value.filter((value) => !ids.includes(value.id));
    if (next.length !== this.values.value.length) this.values.value = next;
  }

  toggle(path: string, line: number): void {
    const existing = this.values.value.filter((value) => value.path === path && value.line === line);
    if (existing.length) this.remove(existing.map((value) => value.id));
    else this.upsert([{ id: crypto.randomUUID(), path, line, column: 1, enabled: true }]);
  }

  private mount(path: string, editor: monaco.editor.IStandaloneCodeEditor): () => void {
    const document = this.files.getDocument(path);
    const currentPath = () => document?.path ?? path;
    const supported = () => this.languages.value.has(editor.getModel()?.getLanguageId() ?? "");
    const collection = editor.createDecorationsCollection();
    let rendered: readonly FileBreakpoint[] = [];
    const render = () => {
      const lineCount = editor.getModel()?.getLineCount() ?? 0;
      rendered = this.values.value.filter(
        (value) => value.path === currentPath() && value.line > 0 && value.line <= lineCount,
      );
      editor.updateOptions({ glyphMargin: supported() || rendered.length > 0 });
      collection.set(
        rendered.map((value) => ({
          range: new monaco.Range(value.line, 1, value.line, 1),
          options: {
            glyphMarginClassName: value.enabled
              ? "harness-breakpoint"
              : "harness-breakpoint disabled",
            glyphMarginHoverMessage: {
              value: `${value.enabled ? "Breakpoint" : "Disabled breakpoint"} at line ${value.line}`,
            },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
      );
    };
    const stop = watch(
      () => [this.values.value, this.languages.value, currentPath()],
      render,
      { immediate: true },
    );
    const stopRename = watch(currentPath, (next, previous) => {
      this.upsert(
        this.values.value
          .filter((value) => value.path === previous)
          .map((value) => ({ ...value, path: next })),
      );
    });
    const mouse = editor.onMouseDown((event) => {
      if (
        !supported() ||
        !event.event.leftButton ||
        event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        !event.target.position
      ) {
        return;
      }
      this.toggle(currentPath(), event.target.position.lineNumber);
    });
    const language = editor.onDidChangeModelLanguage(render);
    const content = collection.onDidChange(() => {
      const ranges = collection.getRanges();
      this.upsert(
        rendered.flatMap((value, index) => {
          const line = ranges[index]?.startLineNumber;
          return line !== undefined && line !== value.line ? [{ ...value, line }] : [];
        }),
      );
    });
    const action = editor.addAction({
      id: "harness.breakpoints.toggle",
      label: "Toggle Breakpoint",
      keybindings: [monaco.KeyCode.F9],
      run: () => {
        const position = editor.getPosition();
        if (supported() && position) this.toggle(currentPath(), position.lineNumber);
      },
    });
    return () => {
      stop();
      stopRename();
      mouse.dispose();
      language.dispose();
      content.dispose();
      action.dispose();
      collection.clear();
    };
  }
}
