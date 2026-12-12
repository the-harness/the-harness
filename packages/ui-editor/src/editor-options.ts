import * as monaco from "monaco-editor";

export function resolveEditorOptions(
  values: Record<string, unknown>,
): monaco.editor.IStandaloneEditorConstructionOptions {
  const get = <T>(name: string, fallback: T): T =>
    (values[name] as T | undefined) ?? fallback;
  const colorDecorators = get<string | boolean>("defaultColorDecorators", true);
  return {
    fontSize: get("fontSize", 13),
    fontFamily: get("fontFamily", monaco.editor.EditorOptions.fontFamily.defaultValue),
    lineHeight: get("lineHeight", 0),
    cursorStyle: get<monaco.editor.IEditorOptions["cursorStyle"]>("cursorStyle", "line"),
    cursorBlinking: get<monaco.editor.IEditorOptions["cursorBlinking"]>("cursorBlinking", "blink"),
    renderWhitespace: get<monaco.editor.IEditorOptions["renderWhitespace"]>("renderWhitespace", "selection"),
    renderLineHighlight: get<monaco.editor.IEditorOptions["renderLineHighlight"]>("renderLineHighlight", "line"),
    lineNumbers: get<monaco.editor.IEditorOptions["lineNumbers"]>("lineNumbers", "on"),
    minimap: { enabled: get("minimap.enabled", true) },
    linkedEditing: get("linkedEditing", false),
    tabSize: get("tabSize", 2),
    insertSpaces: get("insertSpaces", true),
    autoIndent: get<monaco.editor.IEditorOptions["autoIndent"]>("autoIndent", "full"),
    wordWrap: get<monaco.editor.IEditorOptions["wordWrap"]>("wordWrap", "off"),
    wordWrapColumn: get("wordWrapColumn", 80),
    defaultColorDecorators: colorDecorators !== "never" && colorDecorators !== false,
    quickSuggestions: get<monaco.editor.IEditorOptions["quickSuggestions"]>("quickSuggestions", {
      other: "on",
      comments: "off",
      strings: "off",
    }),
    unicodeHighlight: {
      ambiguousCharacters: get("unicodeHighlight.ambiguousCharacters", true),
      invisibleCharacters: get("unicodeHighlight.invisibleCharacters", true),
    },
  };
}
