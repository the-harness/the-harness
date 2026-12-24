import { DiagnosticSeverity, DocumentHighlightKind, TreeItemCollapsibleState } from "./enums.ts";
import { MarkdownString, SnippetString, TextEdit, type Command } from "./editing.ts";
import { Position, Range } from "./geometry.ts";
import { Uri } from "./uri.ts";

export class ThemeColor {
  constructor(readonly id: string) {
  }
}

export class TimelineItem {
  label?: string;
  resourceUri?: Uri;
  timestamp: number;
  id?: string;
  iconPath?: Uri | { light: Uri; dark: Uri } | ThemeIcon;
  description?: string;
  command?: Command;
  contextValue?: string;
  tooltip?: string | MarkdownString;
  accessibilityInformation?: { label: string; role?: string };

  constructor(label: string, timestamp: number);
  constructor(resourceUri: Uri, timestamp: number);
  constructor(labelOrUri: string | Uri, timestamp: number) {
    if (Uri.isUri(labelOrUri)) this.resourceUri = labelOrUri;
    else this.label = labelOrUri;
    this.timestamp = timestamp;
  }
}

export class ThemeIcon {
  static readonly File = new ThemeIcon("file");
  static readonly Folder = new ThemeIcon("folder");
  constructor(readonly id: string, readonly color?: ThemeColor) {
  }
}

export class Location {
  range!: Range;
  constructor(public uri: Uri, rangeOrPosition: Range | Position) {
    if (rangeOrPosition == null) return;
    this.range = Range.isRange(rangeOrPosition)
      ? Range.of(rangeOrPosition)
      : new Range(rangeOrPosition, rangeOrPosition);
  }
}

export interface LocationLink {
  originSelectionRange?: Range;
  targetUri: Uri;
  targetRange: Range;
  targetSelectionRange?: Range;
}

export type MarkedString = string | { language: string; value: string };

export class Hover {
  contents: (MarkdownString | MarkedString)[];
  range?: Range;
  constructor(
    contents: MarkdownString | MarkedString | (MarkdownString | MarkedString)[],
    range?: Range,
  ) {
    this.contents = Array.isArray(contents) ? contents : [contents];
    this.range = range;
  }
}

export class VerboseHover extends Hover {
  constructor(
    contents: MarkdownString | MarkedString | (MarkdownString | MarkedString)[],
    range?: Range,
    public canIncreaseVerbosity?: boolean,
    public canDecreaseVerbosity?: boolean,
  ) {
    super(contents, range);
  }
}

export interface CompletionItemLabel {
  label: string;
  detail?: string;
  description?: string;
}

export class CompletionItem {
  tags?: readonly number[];
  detail?: string;
  documentation?: string | MarkdownString;
  insertText?: string | SnippetString;
  range?: Range | { inserting: Range; replacing: Range };
  sortText?: string;
  filterText?: string;
  preselect?: boolean;
  commitCharacters?: string[];
  keepWhitespace?: boolean;
  textEdit?: TextEdit;
  additionalTextEdits?: TextEdit[];
  command?: Command;
  constructor(public label: string | CompletionItemLabel, public kind?: number) {
  }
}

export class CompletionList<T extends CompletionItem = CompletionItem> {
  isIncomplete: boolean;
  constructor(public items: T[] = [], isIncomplete = false) {
    this.isIncomplete = isIncomplete;
  }
}

export class DiagnosticRelatedInformation {
  constructor(public location: Location, public message: string) {
  }
}

export class Diagnostic {
  range: Range;
  message: string;
  severity: number;
  source?: string;
  code?: string | number | { value: string | number; target: Uri };
  tags?: readonly number[];
  relatedInformation?: DiagnosticRelatedInformation[];
  constructor(range: Range, message: string, severity: number = DiagnosticSeverity.Error) {
    if (!Range.isRange(range)) throw new TypeError("range must be set");
    if (!message) throw new TypeError("message must be set");
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

export class CodeLens {
  constructor(public range: Range, public command?: Command) {
  }
  get isResolved(): boolean {
    return !!this.command;
  }
}

export class CallHierarchyItem {
  tags?: number[];
  detail?: string;
  uri: Uri;
  range: Range;
  selectionRange: Range;

  constructor(
    public kind: number,
    public name: string,
    detail: string,
    uri: Uri,
    range: Range,
    selectionRange: Range,
  ) {
    this.detail = detail;
    this.uri = uri;
    this.range = range;
    this.selectionRange = selectionRange;
  }
}

export class TypeHierarchyItem {
  tags?: number[];
  detail?: string;
  uri: Uri;
  range: Range;
  selectionRange: Range;

  constructor(
    public kind: number,
    public name: string,
    detail: string,
    uri: Uri,
    range: Range,
    selectionRange: Range,
  ) {
    this.detail = detail;
    this.uri = uri;
    this.range = range;
    this.selectionRange = selectionRange;
  }
}

export class CallHierarchyIncomingCall {
  from: CallHierarchyItem;
  fromRanges: Range[];

  constructor(item: CallHierarchyItem, fromRanges: Range[]) {
    this.from = item;
    this.fromRanges = fromRanges;
  }
}

export class CallHierarchyOutgoingCall {
  to: CallHierarchyItem;
  fromRanges: Range[];

  constructor(item: CallHierarchyItem, fromRanges: Range[]) {
    this.to = item;
    this.fromRanges = fromRanges;
  }
}

export class LinkedEditingRanges {

  constructor(readonly ranges: Range[], readonly wordPattern?: RegExp) {
  }
}

export class DocumentHighlight {
  constructor(public range: Range, public kind: number = DocumentHighlightKind.Text) {
  }
}

export class MultiDocumentHighlight {
  constructor(public uri: Uri, public highlights: DocumentHighlight[]) {
  }
}

export class DocumentSymbol {
  name: string;
  detail: string;
  kind: number;
  tags?: readonly number[];
  range: Range;
  selectionRange: Range;
  children: DocumentSymbol[] = [];
  constructor(name: string, detail: string, kind: number, range: Range, selectionRange: Range) {
    if (!name) throw new Error("name must not be empty");
    if (!range.contains(selectionRange))
      throw new Error("selectionRange must be contained in range");
    this.name = name;
    this.detail = detail;
    this.kind = kind;
    this.range = range;
    this.selectionRange = selectionRange;
  }
}

export class SymbolInformation {
  tags?: readonly number[];
  containerName: string;
  location: Location;
  constructor(name: string, kind: number, containerName: string, location: Location);
  constructor(name: string, kind: number, range: Range, uri?: Uri, containerName?: string);
  constructor(
    public name: string,
    public kind: number,
    containerOrRange: string | Range,
    locationOrUri?: Location | Uri,
    containerName = "",
  ) {
    if (typeof containerOrRange === "string") {
      this.containerName = containerOrRange;
      this.location = locationOrUri as Location;
    } else {
      this.containerName = containerName;
      this.location = new Location(locationOrUri as Uri, containerOrRange);
    }
  }
}

export class DocumentLink {
  tooltip?: string;
  constructor(public range: Range, public target?: Uri) {
  }
}

export class Color {
  constructor(readonly red: number, readonly green: number, readonly blue: number, readonly alpha: number) {
  }
}

export class ColorInformation {
  constructor(public range: Range, public color: Color) {
  }
}

export class ColorPresentation {
  textEdit?: TextEdit;
  additionalTextEdits?: TextEdit[];
  constructor(public label: string) {
  }
}

export class InlayHintLabelPart {
  tooltip?: string | MarkdownString;
  location?: Location;
  command?: Command;
  constructor(public value: string) {
  }
}

export class InlayHint {
  textEdits?: TextEdit[];
  tooltip?: string | MarkdownString;
  paddingLeft?: boolean;
  paddingRight?: boolean;
  constructor(public position: Position, public label: string | InlayHintLabelPart[], public kind?: number) {
  }
}

export class FoldingRange {
  constructor(public start: number, public end: number, public kind?: number) {
  }
}

export class SelectionRange {
  range: Range;
  parent?: SelectionRange;
  constructor(range: Range, parent?: SelectionRange) {
    if (parent && !parent.range.contains(range)) throw new Error("parent range must contain range");
    this.range = range;
    this.parent = parent;
  }
}

export class ParameterInformation {
  constructor(public label: string | [number, number], public documentation?: string | MarkdownString) {
  }
}

export class SignatureInformation {
  parameters: ParameterInformation[] = [];
  activeParameter?: number;
  constructor(public label: string, public documentation?: string | MarkdownString) {
  }
}

export class SignatureHelp {
  signatures: SignatureInformation[] = [];
  activeSignature = 0;
  activeParameter = 0;
}

export class InlineCompletionItem {
  filterText?: string;
  constructor(public insertText: string | SnippetString, public range?: Range, public command?: Command) {
  }
}

export class InlineCompletionList {
  constructor(public items: InlineCompletionItem[]) {
  }
}

export class TreeItem {
  label?: string | { label: string; highlights?: [number, number][] };
  id?: string;
  resourceUri?: Uri;
  collapsibleState: number;
  description?: string | boolean;
  tooltip?: string | MarkdownString;
  command?: Command;
  iconPath?: ThemeIcon | Uri | string | { light: Uri | string; dark: Uri | string };
  contextValue?: string;
  accessibilityInformation?: { label: string; role?: string };
  checkboxState?:
    | number
    | {
        state: number;
        tooltip?: string;
        accessibilityInformation?: { label: string; role?: string };
      };
  constructor(
    labelOrUri: string | { label: string; highlights?: [number, number][] } | Uri,
    collapsibleState: number = TreeItemCollapsibleState.None,
  ) {
    if (Uri.isUri(labelOrUri)) this.resourceUri = labelOrUri;
    else this.label = labelOrUri;
    this.collapsibleState = collapsibleState;
  }
}

export class FileDecoration {
  propagate?: boolean;
  constructor(public badge?: string, public tooltip?: string, public color?: ThemeColor) {
  }
}

export class TerminalLink {
  constructor(public startIndex: number, public length: number, public tooltip?: string) {
  }
}

export class McpStdioServerDefinition {
  cwd?: Uri;
  constructor(
    readonly label: string,
    public command: string,
    public args: string[] = [],
    public env: Record<string, string | number | null> = {},
    public version?: string,
  ) {
  }
}

export class McpHttpServerDefinition {
  constructor(readonly label: string, public uri: Uri, public headers: Record<string, string> = {}, public version?: string) {
  }
}

export class FileSystemError extends Error {
  readonly code: string;

  constructor(messageOrUri?: string | Uri, code = "Unknown") {
    super(Uri.isUri(messageOrUri) ? messageOrUri.toString(true) : messageOrUri);
    this.code = code;
    const providerCodes: Record<string, string> = {
      FileNotFound: "EntryNotFound",
      FileExists: "EntryExists",
      FileNotADirectory: "EntryNotADirectory",
      FileIsADirectory: "EntryIsADirectory",
    };
    this.name = `${providerCodes[code] ?? code} (FileSystemError)`;
  }

  static FileNotFound(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "FileNotFound");
  }
  static FileExists(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "FileExists");
  }
  static FileNotADirectory(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "FileNotADirectory");
  }
  static FileIsADirectory(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "FileIsADirectory");
  }
  static NoPermissions(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "NoPermissions");
  }
  static Unavailable(value?: string | Uri): FileSystemError {
    return new FileSystemError(value, "Unavailable");
  }
}

export class EvaluatableExpression {
  constructor(readonly range: Range, readonly expression?: string) {
  }
}

export class TestTag {
  constructor(readonly id: string) {
  }
}

export class TestMessage {
  expectedOutput?: string;
  actualOutput?: string;
  location?: Location;
  contextValue?: string;
  constructor(public message: string | MarkdownString) {
  }

  static diff(message: string | MarkdownString, expected: string, actual: string): TestMessage {
    const result = new TestMessage(message);
    result.expectedOutput = expected;
    result.actualOutput = actual;
    return result;
  }
}

export class TestRunRequest {
  readonly preserveFocus: boolean;
  constructor(
    readonly include?: readonly unknown[],
    readonly exclude?: readonly unknown[],
    readonly profile?: unknown,
    readonly continuous?: boolean,
    preserveFocus = true,
  ) {
    this.preserveFocus = preserveFocus;
  }
}

export class NotebookCellStatusBarItem {
  command?: string | Command;
  tooltip?: string;
  priority?: number;
  accessibilityInformation?: { label: string; role?: string };
  constructor(public text: string, public alignment: number) {
  }
}
