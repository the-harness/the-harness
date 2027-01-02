import { inject } from "@harness/di";
import type { FsPath } from "@harness/fs";
import { UiEditorService } from "@harness/ui-editor";
import type * as monaco from "monaco-editor";
import { computed, markRaw, onScopeDispose, ref, shallowRef, watch } from "vue";
import "./style.css";

// Numeric values from monaco-editor enums to avoid statically importing the editor bundle.
const TRACKED_RANGE_NEVER_GROWS_WHEN_TYPING_AT_EDGES = 1 as monaco.editor.TrackedRangeStickiness;
const MOUSE_TARGET_GUTTER_GLYPH_MARGIN = 2 as monaco.editor.MouseTargetType;
const KEY_CODE_F9 = 67 as monaco.KeyCode;

export interface FileBreakpoint {
  readonly id: string;
  readonly path: FsPath;
  readonly line: number;
  readonly column: number;
  readonly enabled: boolean;
  readonly condition?: string;
  readonly hitCondition?: string;
  readonly logMessage?: string;
}

function breakpointsEqual(
  a: readonly FileBreakpoint[],
  b: readonly FileBreakpoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.id !== right.id ||
      left.path.key !== right.path.key ||
      left.line !== right.line ||
      left.column !== right.column ||
      left.enabled !== right.enabled ||
      left.condition !== right.condition ||
      left.hitCondition !== right.hitCondition ||
      left.logMessage !== right.logMessage
    ) {
      return false;
    }
  }
  return true;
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
    for (const value of values) next.set(value.id, { ...value, path: markRaw(value.path) });
    const updated = [...next.values()];
    if (!breakpointsEqual(updated, this.values.value)) this.values.value = updated;
  }

  remove(ids: readonly string[]): void {
    const next = this.values.value.filter((value) => !ids.includes(value.id));
    if (next.length !== this.values.value.length) this.values.value = next;
  }

  toggle(path: FsPath, line: number): void {
    const existing = this.values.value.filter(
      (value) => value.path.equals(path) && value.line === line,
    );
    if (existing.length) this.remove(existing.map((value) => value.id));
    else {
      this.upsert([
        {
          id: crypto.randomUUID(),
          path,
          line,
          column: 1,
          enabled: true,
        },
      ]);
    }
  }

  private mount(path: FsPath, editor: monaco.editor.IStandaloneCodeEditor): () => void {
    const document = this.files.getDocument(path);
    const currentPath = () => document?.path ?? path;
    const supported = () => this.languages.value.has(editor.getModel()?.getLanguageId() ?? "");
    const canToggle = (line: number) =>
      supported() ||
      this.values.value.some(
        (value) => value.path.equals(currentPath()) && value.line === line,
      );
    const collection = editor.createDecorationsCollection();
    const lineCount = ref(editor.getModel()?.getLineCount() ?? 0);
    let rendered: readonly FileBreakpoint[] = [];
    const render = () => {
      const activePath = currentPath();
      rendered = this.values.value.filter(
        (value) =>
          value.path.equals(activePath) &&
          value.line > 0 &&
          value.line <= lineCount.value,
      );
      editor.updateOptions({ glyphMargin: supported() || rendered.length > 0 });
      collection.set(
        rendered.map((value) => {
          const type = value.logMessage === undefined ? "breakpoint" : "logpoint";
          const label = value.enabled
            ? type[0]!.toUpperCase() + type.slice(1)
            : `Disabled ${type}`;
          const location = `line ${value.line}${value.column > 1 ? `, column ${value.column}` : ""}`;
          return {
            range: {
              startLineNumber: value.line,
              startColumn: value.column,
              endLineNumber: value.line,
              endColumn: value.column,
            },
            options: {
              glyphMarginClassName: `harness-breakpoint${value.enabled ? "" : " disabled"}${type === "logpoint" ? " logpoint" : ""}`,
              glyphMarginHoverMessage: {
                value: [
                  `${label} at ${location}`,
                  ...[
                    value.condition && `Condition: ${value.condition}`,
                    value.hitCondition && `Hit count: ${value.hitCondition}`,
                    value.logMessage && `Log message: ${value.logMessage}`,
                  ].filter((detail): detail is string => Boolean(detail))
                    .map((detail) => detail.replace(/[\\`*_{}[\]()#+!~>]/g, "\\$&")),
                ].join("\n\n"),
              },
              stickiness: TRACKED_RANGE_NEVER_GROWS_WHEN_TYPING_AT_EDGES,
            },
          };
        }),
      );
    };
    const stop = watch(
      () => [this.values.value, this.languages.value, currentPath().key, lineCount.value],
      render,
      { immediate: true },
    );
    const stopRename = watch(currentPath, (next, previous) => {
      if (next.equals(previous)) return;
      this.upsert(
        this.values.value
          .filter((value) => value.path.equals(previous))
          .map((value) => ({ ...value, path: next })),
      );
    });
    const mouse = editor.onMouseDown((event) => {
      if (
        !event.event.leftButton ||
        event.target.type !== MOUSE_TARGET_GUTTER_GLYPH_MARGIN ||
        !event.target.position
      ) {
        return;
      }
      const line = event.target.position.lineNumber;
      if (canToggle(line)) this.toggle(currentPath(), line);
    });
    const language = editor.onDidChangeModelLanguage(render);
    const modelContent = editor.onDidChangeModelContent(() => {
      lineCount.value = editor.getModel()?.getLineCount() ?? 0;
    });
    const content = collection.onDidChange(() => {
      const ranges = collection.getRanges();
      this.upsert(
        rendered.flatMap((value, index) => {
          const range = ranges[index];
          if (!range) return [];
          const column = value.column > 1 ? range.startColumn : 1;
          return range.startLineNumber !== value.line || column !== value.column
            ? [{ ...value, line: range.startLineNumber, column }]
            : [];
        }),
      );
    });
    const action = editor.addAction({
      id: "harness.breakpoints.toggle",
      label: "Toggle Breakpoint",
      keybindings: [KEY_CODE_F9],
      run: () => {
        const position = editor.getPosition();
        if (position && canToggle(position.lineNumber)) {
          this.toggle(currentPath(), position.lineNumber);
        }
      },
    });
    return () => {
      stop();
      stopRename();
      mouse.dispose();
      language.dispose();
      modelContent.dispose();
      content.dispose();
      action.dispose();
      collection.clear();
    };
  }
}
