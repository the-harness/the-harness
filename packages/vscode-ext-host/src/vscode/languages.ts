import type { languages as monacoLanguages } from "monaco-editor";
import { score as scoreDocumentSelector } from "monaco-editor/esm/vs/editor/common/languageSelector.js";
import { randomUUID } from "node:crypto";
import picomatch from "picomatch";
import { notifyMain, withRequestCancellation, type ExtHostBridge } from "./bridge.ts";
import { registerColorCommands, reviveColor } from "./color-commands.ts";
import { reviveLocation } from "./definition-commands.ts";
import { createEditorDiagnostics, type EditorDiagnosticsSnapshot } from "./editor-diagnostics.ts";
import { getTextDocuments, reviveTextDocument } from "./document.ts";
import { getNotebookForCell } from "./notebooks.ts";
import { registerWordPattern } from "./document.ts";
import { createWorkspaceSymbolApi } from "./workspace-symbols.ts";
import { isWorkspaceFileScheme } from "../workspace-uri.ts";
import {
  CancellationTokenSource,
  CallHierarchyItem,
  CallHierarchyIncomingCall,
  CallHierarchyOutgoingCall,
  CodeActionKind,
  Diagnostic,
  DiagnosticSeverity,
  Disposable,
  DataTransfer,
  DataTransferItem,
  EventEmitter,
  Location,
  Position,
  Range,
  Selection,
  Uri,
  WorkspaceEdit,
  type CancellationToken,
  type Color,
  type Command,
  type LanguageConfiguration,
  type TextDocumentData,
  type TextDocumentSnapshot,
} from "@harness/vscode-types";

export { Diagnostic, DiagnosticSeverity };

let providerCounter = 0;
let collectionCounter = 0;
type Provider = Record<string, unknown>;
type DocumentFilter = {
  language?: string;
  scheme?: string;
  pattern?: string | { baseUri?: UriData; base?: string; pattern: string };
  notebookType?: string;
};
export type DocumentSelector = string | DocumentFilter | readonly (string | DocumentFilter)[];
type MatchDocument = { uri: Uri; languageId: string };

type ProviderResult<T> = T | undefined | null | PromiseLike<T | undefined | null>;

interface CallHierarchyProvider {
  prepareCallHierarchy(
    document: TextDocumentData,
    position: Position,
    token: CancellationToken,
  ): ProviderResult<CallHierarchyItem | CallHierarchyItem[]>;
  provideCallHierarchyIncomingCalls(
    item: CallHierarchyItem,
    token: CancellationToken,
  ): ProviderResult<CallHierarchyIncomingCall[]>;
  provideCallHierarchyOutgoingCalls(
    item: CallHierarchyItem,
    token: CancellationToken,
  ): ProviderResult<CallHierarchyOutgoingCall[]>;
}

type CallHierarchyRegistration = { selector: DocumentSelector; provider: CallHierarchyProvider };

function toMonacoFilter(filter: string | DocumentFilter): string | monacoLanguages.LanguageFilter {
  if (!filter || typeof filter === "string") return filter;
  const { language, scheme, notebookType, pattern } = filter;
  if (!pattern || typeof pattern === "string") return { language, scheme, notebookType, pattern };

  const base = pattern.baseUri ? uriFrom(pattern.baseUri).fsPath : pattern.base;
  return base
    ? { language, scheme, notebookType, pattern: { base, pattern: pattern.pattern } }
    : {};
}

type UriData = {
  scheme?: string;
  authority?: string;
  path?: string;
  query?: string;
  fragment?: string;
};

function uriFrom(value: UriData): Uri {
  return Uri.from({ ...value, scheme: value.scheme ?? "file" });
}

function revive(value: unknown, bridge: ExtHostBridge, token: CancellationTokenSource): unknown {
  if (Array.isArray(value)) return value.map((entry) => revive(entry, bridge, token));
  if (!value || typeof value !== "object") return value;
  const object = value as Record<string, unknown>;
  if ("isCancellationRequested" in object) {
    if (object.isCancellationRequested) token.cancel();
    return token.token;
  }
  if ("text" in object && "languageId" in object && "uri" in object) {
    return reviveTextDocument(bridge, object as unknown as TextDocumentSnapshot);
  }
  if (typeof object.line === "number" && typeof object.character === "number") {
    return new Position(object.line, object.character);
  }
  if (object.start && object.end) {
    const start = revive(object.start, bridge, token);
    const end = revive(object.end, bridge, token);
    if (start instanceof Position && end instanceof Position) return new Range(start, end);
  }
  if (
    typeof object.scheme === "string" &&
    (typeof object.path === "string" || object.$mid === 1 || typeof object.authority === "string")
  )
    return uriFrom(object as UriData);
  return Object.fromEntries(
    Object.entries(object).map(([key, entry]) => [key, revive(entry, bridge, token)]),
  );
}

function serialize(value: unknown): unknown {
  if (value instanceof Uint32Array) return [...value];
  if (value instanceof RegExp) return { source: value.source, flags: value.flags };
  if (value instanceof WorkspaceEdit) {
    if (value._allEntries().some((entry) => entry.type !== "text")) {
      throw new Error(
        "Language provider WorkspaceEdit file, snippet and notebook operations are not supported",
      );
    }
    return { entries: value.entries().map(([uri, edits]) => [uri.toJSON(), edits.map(serialize)]) };
  }
  if (value instanceof Uri) return value.toJSON();
  if (Array.isArray(value)) return value.map(serialize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, serialize(entry)]));
}

function executeListCommand(
  bridge: ExtHostBridge,
  command: Pick<Command, "command" | "arguments"> | undefined,
): unknown {
  if (!command) return undefined;
  const callback = bridge.commandHandlers.get(command.command);
  return callback
    ? callback(...(command.arguments ?? []))
    : bridge.callMain("commands.execute", command.command, ...(command.arguments ?? []));
}

export function createLanguagesNamespace(
  bridge: ExtHostBridge,
  workspace: {
    applyEdit(edit: WorkspaceEdit): Promise<boolean>;
    openTextDocument(uri: Uri): Promise<TextDocumentData>;
  },
  windowState?: {
    getActiveDocument(): MatchDocument | undefined;
    onDidChangeActiveEditor(listener: (event: unknown) => unknown): { dispose(): void };
  },
) {
  registerColorCommands(bridge);
  const collections = new Map<string, Map<string, [Uri, readonly Diagnostic[]]>>();
  const changed = new EventEmitter<{ uris: readonly Uri[] }>();
  const editorDiagnostics = createEditorDiagnostics((uris) => changed.fire({ uris }));
  bridge.commandHandlers.set("__languages.syncEditorDiagnostics", (entries) => {
    editorDiagnostics.accept(entries as EditorDiagnosticsSnapshot, true);
  });
  bridge.commandHandlers.set("__languages.updateEditorDiagnostics", (entries) => {
    editorDiagnostics.accept(entries as EditorDiagnosticsSnapshot);
  });
  const workspaceSymbols = createWorkspaceSymbolApi(bridge);
  const locationProviders = new Map<
    string,
    { kind: string; selector: DocumentSelector; provider: Provider }
  >();
  const callHierarchyProviders = new Map<string, CallHierarchyRegistration>();
  const callHierarchySessions = new Map<
    string,
    { providerId: string; items: Map<string, CallHierarchyItem> }
  >();
  const multiHighlightProviders = new Map<
    string,
    { selector: DocumentSelector; provider: Provider }
  >();
  const dropProviders = new Map<
    string,
    {
      selector: DocumentSelector;
      provider: Provider;
      metadata?: { dropMimeTypes: readonly string[] };
    }
  >();
  const pasteProviders = new Map<
    string,
    {
      selector: DocumentSelector;
      provider: Provider;
      metadata: { pasteMimeTypes: readonly string[] };
    }
  >();

  function matchDocument(selector: DocumentSelector, document: MatchDocument) {
    const filters = Array.isArray(selector)
      ? selector.map(toMonacoFilter)
      : toMonacoFilter(selector as string | DocumentFilter);
    const notebook = getNotebookForCell(bridge, document.uri);
    return scoreDocumentSelector(
      filters,
      document.uri,
      document.languageId,
      true,
      notebook?.uri,
      notebook?.notebookType,
    );
  }

  async function documentFor(uri: Uri) {
    if (!isWorkspaceFileScheme(uri.scheme)) return await workspace.openTextDocument(uri);
    const cached = getTextDocuments(bridge).get(uri.toString());
    return (
      cached ??
      reviveTextDocument(
        bridge,
        (await bridge.callMain("workspace.openTextDocument", uri.toJSON())) as TextDocumentSnapshot,
      )
    );
  }

  for (const [command, kind, method] of [
    ["vscode.executeReferenceProvider", "reference", "provideReferences"],
    ["vscode.executeImplementationProvider", "implementation", "provideImplementation"],
  ] as const) {
    bridge.commandHandlers.set(command, async (rawUri, rawPosition) => {
      if (
        kind === "implementation" &&
        (!rawUri ||
          typeof rawUri !== "object" ||
          !("scheme" in rawUri) ||
          typeof rawUri.scheme !== "string" ||
          !Position.isPosition(rawPosition))
      ) {
        throw new TypeError("Expected a document URI and position");
      }
      const source = new CancellationTokenSource();
      try {
        const uri = revive(rawUri, bridge, source) as Uri;
        const position = revive(rawPosition, bridge, source) as Position;
        let document: TextDocumentData;
        if (kind === "reference") {
          if (!Uri.isUri(uri) || !Position.isPosition(position)) {
            throw new TypeError("Expected a document URI and position");
          }
          document = await workspace.openTextDocument(uri);
          const locations = (await bridge.callMain(
            "languages.executeReferenceProvider",
            uri.toJSON(),
            position,
            isWorkspaceFileScheme(uri.scheme) ? undefined : document.toJSON(),
          )) as Location[] | undefined;
          if (locations !== undefined) return normalizeReferenceLocations(locations);
        } else {
          document = await documentFor(uri);
        }
        const candidates = [...locationProviders.values()].filter(
          (entry) => entry.kind === kind && matchDocument(entry.selector, document) > 0,
        );
        if (kind === "implementation") {
          const { uri } = document;
          const locations = (await bridge.callMain(
            "languages.executeImplementationProvider",
            uri.toJSON(),
            position,
            isWorkspaceFileScheme(uri.scheme) ? undefined : document.toJSON(),
          )) as ReturnType<typeof reviveLocation>[] | undefined;
          if (locations !== undefined) return locations.map(reviveLocation);
        }
        const results = await Promise.all(
          candidates.map(({ provider }) =>
            (provider[method] as (...args: unknown[]) => unknown).call(
              provider,
              document,
              position,
              ...(kind === "reference" ? [{ includeDeclaration: true }] : []),
              source.token,
            ),
          ),
        );
        const locations = results.flatMap((result) =>
          Array.isArray(result) ? result : result ? [result] : [],
        );
        return kind === "reference" ? normalizeReferenceLocations(locations) : locations;
      } finally {
        source.dispose();
      }
    });
  }

  function normalizeReferenceLocations(locations: readonly unknown[]): Location[] {
    const unique = new Map<string, { uriKey: string; location: Location }>();
    for (const entry of locations) {
      const location = entry as Partial<Location> | undefined;
      if (typeof location?.uri?.scheme !== "string" || !Range.isRange(location.range)) continue;
      const uri = location.uri instanceof Uri ? location.uri : Uri.from(location.uri);
      const range = Range.of(location.range);
      const uriKey = uri.toString();
      const key = JSON.stringify([uriKey, range]);
      if (!unique.has(key)) unique.set(key, { uriKey, location: new Location(uri, range) });
    }
    return [...unique.values()]
      .sort((left, right) => {
        if (left.uriKey < right.uriKey) return -1;
        if (left.uriKey > right.uriKey) return 1;
        return (
          left.location.range.start.compareTo(right.location.range.start) ||
          left.location.range.end.compareTo(right.location.range.end)
        );
      })
      .map(({ location }) => location);
  }

  function exposeCallHierarchyItem(sessionId: string, item: CallHierarchyItem) {
    const session = callHierarchySessions.get(sessionId)!;
    const itemId = String(session.items.size);
    session.items.set(itemId, item);
    const result = new CallHierarchyItem(
      item.kind,
      item.name,
      item.detail ?? "",
      item.uri,
      item.range,
      item.selectionRange,
    );
    result.tags = item.tags;
    return Object.assign(result, { _sessionId: sessionId, _itemId: itemId });
  }

  bridge.commandHandlers.set("vscode.prepareCallHierarchy", (rawUri, rawPosition) => {
    if (
      !rawUri ||
      typeof rawUri !== "object" ||
      !("scheme" in rawUri) ||
      typeof rawUri.scheme !== "string" ||
      !Position.isPosition(rawPosition)
    ) {
      throw new TypeError("Expected a document URI and position");
    }
    const uri = rawUri instanceof Uri ? rawUri : Uri.from({ ...rawUri, scheme: rawUri.scheme });
    const position = Position.of(rawPosition);
    return withRequestCancellation(bridge, async (token) => {
      if (token.isCancellationRequested) return [];
      const document = await workspace.openTextDocument(uri);
      let bestScore = 0;
      let registration: [string, CallHierarchyRegistration] | undefined;
      for (const candidate of callHierarchyProviders) {
        const score = matchDocument(candidate[1].selector, document);
        if (score > 0 && score >= bestScore) {
          bestScore = score;
          registration = candidate;
        }
      }
      if (!registration || token.isCancellationRequested) return [];
      const [providerId, { provider }] = registration;
      const result = await provider.prepareCallHierarchy(document, position, token);
      const root = Array.isArray(result) ? result[0] : result;
      if (!root || token.isCancellationRequested || !callHierarchyProviders.has(providerId))
        return [];

      const sessionId = randomUUID();
      callHierarchySessions.set(sessionId, { providerId, items: new Map() });
      if (callHierarchySessions.size > 10)
        callHierarchySessions.delete(callHierarchySessions.keys().next().value!);
      return [exposeCallHierarchyItem(sessionId, root)];
    });
  });

  for (const direction of ["Incoming", "Outgoing"] as const) {
    bridge.commandHandlers.set(`vscode.provide${direction}Calls`, (rawItem) => {
      const { _sessionId, _itemId } = (rawItem ?? {}) as { _sessionId?: string; _itemId?: string };
      if (_sessionId === undefined || _itemId === undefined) return [];
      const session = callHierarchySessions.get(_sessionId);
      const item = session?.items.get(_itemId);
      const provider = session && callHierarchyProviders.get(session.providerId)?.provider;
      if (!item || !provider) return [];

      return withRequestCancellation(bridge, async (token) => {
        try {
          if (token.isCancellationRequested) return [];
          const calls =
            direction === "Incoming"
              ? await provider.provideCallHierarchyIncomingCalls(item, token)
              : await provider.provideCallHierarchyOutgoingCalls(item, token);
          if (
            !calls ||
            token.isCancellationRequested ||
            callHierarchySessions.get(_sessionId) !== session
          ) {
            return [];
          }
          return calls.map((call) =>
            "from" in call
              ? new CallHierarchyIncomingCall(
                  exposeCallHierarchyItem(_sessionId, call.from),
                  call.fromRanges,
                )
              : new CallHierarchyOutgoingCall(
                  exposeCallHierarchyItem(_sessionId, call.to),
                  call.fromRanges,
                ),
          );
        } catch (error) {
          if (!token.isCancellationRequested && callHierarchySessions.get(_sessionId) === session)
            console.error(error);
          return [];
        }
      });
    });
  }

  bridge.commandHandlers.set(
    "__languages.executeMultiDocumentHighlightProvider",
    async (rawUri, rawPosition, rawOthers) => {
      const source = new CancellationTokenSource();
      try {
        const document = await documentFor(revive(rawUri, bridge, source) as Uri);
        const position = revive(rawPosition, bridge, source) as Position;
        const others = await Promise.all(
          (rawOthers as unknown[]).map((uri) => documentFor(revive(uri, bridge, source) as Uri)),
        );
        const results = await Promise.all(
          [...multiHighlightProviders.values()]
            .filter(({ selector }) => matchDocument(selector, document) > 0)
            .map(({ provider }) =>
              (provider.provideMultiDocumentHighlights as (...args: unknown[]) => unknown).call(
                provider,
                document,
                position,
                others,
                source.token,
              ),
            ),
        );
        return serialize(results.flatMap((result) => (Array.isArray(result) ? result : [])));
      } finally {
        source.dispose();
      }
    },
  );

  bridge.commandHandlers.set("__languages.executeDocumentPasteEditProvider", async (rawRequest) => {
    const source = new CancellationTokenSource();
    try {
      const request = revive(rawRequest, bridge, source) as {
        source: { uri: Uri; ranges: Range[] };
        target: { uri: Uri; ranges: Range[] };
        text: string;
      };
      const copyDocument = await documentFor(request.source.uri);
      const pasteDocument = await documentFor(request.target.uri);
      const transfer = new DataTransfer([["text/plain", new DataTransferItem(request.text)]]);
      for (const { selector, provider } of pasteProviders.values()) {
        if (
          !matchDocument(selector, copyDocument) ||
          typeof provider.prepareDocumentPaste !== "function"
        )
          continue;
        await provider.prepareDocumentPaste.call(
          provider,
          copyDocument,
          request.source.ranges,
          transfer,
          source.token,
        );
      }
      const edits: unknown[] = [];
      for (const { selector, provider, metadata } of pasteProviders.values()) {
        if (!matchDocument(selector, pasteDocument)) continue;
        if (
          !metadata.pasteMimeTypes.some((pattern) =>
            [...transfer].some(([mime]) => picomatch(pattern)(mime)),
          )
        )
          continue;
        const result = await (
          provider.provideDocumentPasteEdits as (...args: unknown[]) => unknown
        ).call(
          provider,
          pasteDocument,
          request.target.ranges,
          transfer,
          { triggerKind: 0 },
          source.token,
        );
        if (!Array.isArray(result)) continue;
        for (const edit of result)
          edits.push(
            typeof provider.resolveDocumentPasteEdit === "function"
              ? ((await provider.resolveDocumentPasteEdit.call(provider, edit, source.token)) ??
                  edit)
              : edit,
          );
      }
      return serialize(edits);
    } finally {
      source.dispose();
    }
  });

  bridge.commandHandlers.set("__languages.executeDocumentDropEditProvider", async (rawRequest) => {
    const source = new CancellationTokenSource();
    try {
      const request = revive(rawRequest, bridge, source) as {
        uri: Uri;
        position: Position;
        items: { mime: string; value: unknown }[];
      };
      const document = await documentFor(request.uri);
      const transfer = new DataTransfer(
        request.items.map(({ mime, value }) => [mime, new DataTransferItem(value)]),
      );
      const edits: unknown[] = [];
      for (const { selector, provider, metadata } of dropProviders.values()) {
        if (!matchDocument(selector, document)) continue;
        if (
          metadata &&
          !metadata.dropMimeTypes.some((pattern) =>
            [...transfer].some(([mime]) => picomatch(pattern)(mime)),
          )
        )
          continue;
        const result = await (
          provider.provideDocumentDropEdits as (...args: unknown[]) => unknown
        ).call(provider, document, request.position, transfer, source.token);
        for (const edit of Array.isArray(result) ? result : result ? [result] : []) {
          edits.push(
            typeof provider.resolveDocumentDropEdit === "function"
              ? ((await provider.resolveDocumentDropEdit.call(provider, edit, source.token)) ??
                  edit)
              : edit,
          );
        }
      }
      return serialize(edits);
    } finally {
      source.dispose();
    }
  });

  function register(
    kind: string,
    selector: unknown,
    provider: Provider,
    methods: readonly string[],
    metadata?: unknown,
  ) {
    const id = crypto.randomUUID();
    const command = `__lang.provide.${id}`;
    const available = methods.filter((name) => typeof provider[name] === "function");
    if (kind === "reference" || kind === "implementation")
      locationProviders.set(id, { kind, selector: selector as DocumentSelector, provider });
    const subscriptions: { dispose(): void }[] = [];
    const itemLists = new Map<number, Record<string, unknown>[]>();
    const inlayLabelCommands =
      kind === "inlayHints" ? new WeakMap<Record<string, unknown>[], Command[]>() : undefined;
    const readInlayLabelCommand = `__lang.readInlayHintCommand.${id}`;
    const mixedActions = new WeakMap<
      Record<string, unknown>[],
      Map<
        number,
        {
          edit: WorkspaceEdit;
          command?: Command;
        }
      >
    >();
    const readCodeAction = `__lang.readCodeActionQuery.${id}`;
    const describeQueryAction = (
      item: Record<string, unknown>,
      listId: number,
      itemIndex: number,
    ) => ({
      title: item.title,
      kind: serialize(item.kind),
      diagnostics: serialize(item.diagnostics),
      disabled: serialize(item.disabled),
      isPreferred: item.isPreferred,
      _harnessCodeAction: [listId, itemIndex],
      query: {
        reference: { reader: readCodeAction, listId, itemIndex },
        hasEdit: item.edit instanceof WorkspaceEdit || typeof item.command === "string",
      },
    });
    let nextItemList = 0;
    let disposed = false;
    const cacheType =
      kind === "documentLink"
        ? "DocumentLink"
        : kind === "codeLens"
          ? "CodeLens"
          : kind === "codeAction"
            ? "CodeAction"
            : kind === "inlayHints"
              ? "InlayHint"
              : "Completion";
    const cacheCommands = kind === "completion" || kind === "codeLens";
    const cacheItems =
      cacheCommands || kind === "documentLink" || kind === "codeAction" || kind === "inlayHints";
    const releaseCommand = `__lang.release${cacheType}.${id}`;
    const acceptCommand = `__lang.accept${cacheType}.${id}`;
    const applyCommand = `__lang.applyCodeAction.${id}`;
    const readCompletionCommand = `__lang.readCompletionCommand.${id}`;
    const getItemCommand = (listId: unknown, itemIndex: unknown) =>
      itemLists.get(Number(listId))?.[Number(itemIndex)]?.command as Command | undefined;
    if (kind === "completion") bridge.commandHandlers.set(readCompletionCommand, getItemCommand);
    const serializeItem = (
      item: Record<string, unknown>,
      listId: number,
      itemIndex: number,
      items: Record<string, unknown>[],
    ) => {
      let fields: readonly string[];
      if (kind === "codeAction") {
        fields =
          typeof item.command === "string"
            ? ["title", "command", "tooltip", "arguments"]
            : ["title", "kind", "edit", "command", "diagnostics", "disabled", "isPreferred"];
      } else if (kind === "documentLink") {
        fields = ["range", "target", "tooltip"];
      } else if (kind === "codeLens") {
        fields = ["range"];
      } else if (kind === "inlayHints") {
        fields = ["position", "kind", "tooltip", "textEdits", "paddingLeft", "paddingRight"];
      } else {
        fields = [
          "label",
          "kind",
          "tags",
          "detail",
          "documentation",
          "insertText",
          "range",
          "sortText",
          "filterText",
          "preselect",
          "commitCharacters",
          "additionalTextEdits",
          "keepWhitespace",
          "textEdit",
        ];
      }
      const edit = item.edit;
      const mixed = kind === "codeAction" && edit instanceof WorkspaceEdit;
      if (mixed) {
        fields = fields.filter((field) => field !== "edit" && field !== "command");
        let actions = mixedActions.get(items);
        if (!actions) {
          actions = new Map();
          mixedActions.set(items, actions);
        }
        actions.set(itemIndex, { edit, command: item.command as Command | undefined });
      }
      const result = Object.fromEntries(
        fields.filter((field) => field in item).map((field) => [field, serialize(item[field])]),
      );
      if (inlayLabelCommands) {
        result.label = Array.isArray(item.label)
          ? item.label.map((part: Record<string, unknown> & { command?: Command }) => {
              const { command, ...label } = part;
              const wire = serialize(label) as Record<string, unknown>;
              if (command && bridge.commandHandlers.has(command.command)) {
                let commands = inlayLabelCommands.get(items);
                if (!commands) {
                  commands = [];
                  inlayLabelCommands.set(items, commands);
                }
                const commandIndex = commands.push(command) - 1;
                wire.command = {
                  title: command.title,
                  tooltip: command.tooltip,
                  command: acceptCommand,
                  arguments: [listId, commandIndex],
                };
              } else if (command) {
                wire.command = serialize(command);
              }
              return wire;
            })
          : item.label;
      }
      result[`_harness${cacheType}`] = [listId, itemIndex];
      if (mixed) result._harnessApplyWorkspaceEdit = true;
      if (!cacheCommands) return result;
      const originalCommand = item.command as { title: string; tooltip?: string } | undefined;
      return {
        ...result,
        command: originalCommand
          ? {
              title: originalCommand.title,
              tooltip: originalCommand.tooltip,
              command: acceptCommand,
              arguments: [listId, itemIndex],
            }
          : undefined,
      };
    };
    if (cacheItems) {
      bridge.commandHandlers.set(releaseCommand, (listId) => {
        itemLists.delete(Number(listId));
      });
    }
    if (kind === "codeAction") {
      bridge.commandHandlers.set(readCodeAction, (listId, itemIndex) =>
        itemLists.get(Number(listId))?.[Number(itemIndex)],
      );
      bridge.commandHandlers.set(applyCommand, async (listId, itemIndex) => {
        const items = itemLists.get(Number(listId));
        const action = items && mixedActions.get(items)?.get(Number(itemIndex));
        if (!action) throw new Error("This code action is no longer available");
        if (!(await workspace.applyEdit(action.edit)))
          throw new Error("Could not apply the code action's workspace edit");
        return executeListCommand(bridge, action.command);
      });
    }
    if (cacheCommands) {
      bridge.commandHandlers.set(acceptCommand, async (listId, itemIndex) => {
        const originalCommand = getItemCommand(listId, itemIndex);
        if (!originalCommand) return;
        const callback = bridge.commandHandlers.get(originalCommand.command);
        return callback
          ? callback(...(originalCommand.arguments ?? []))
          : bridge.callMain(
              "commands.execute",
              originalCommand.command,
              ...(originalCommand.arguments ?? []),
            );
      });
      void bridge.callMain("commands.register", acceptCommand, "editor");
    } else if (inlayLabelCommands) {
      const read = (listId: unknown, commandIndex: unknown) => {
        const items = itemLists.get(Number(listId));
        return items && inlayLabelCommands.get(items)?.[Number(commandIndex)];
      };
      bridge.commandHandlers.set(readInlayLabelCommand, read);
      bridge.commandHandlers.set(acceptCommand, (listId, commandIndex) =>
        executeListCommand(bridge, read(listId, commandIndex)),
      );
    }

    bridge.commandHandlers.set(command, async (methodName, ...rawArgs) => {
      if (typeof methodName !== "string" || !available.includes(methodName)) {
        throw new Error(`Unknown language provider method: ${String(methodName)}`);
      }
      const queryCodeActions =
        (methodName === "provideCodeActions" || methodName === "resolveCodeAction") &&
        rawArgs.at(-1) === true;
      if (queryCodeActions) rawArgs.pop();
      const token = new CancellationTokenSource();
      const signal = bridge.getRequestSignal?.();
      const cancel = () => token.cancel();
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        if (signal?.aborted) {
          cancel();
          return undefined;
        }
        const renameQuery =
          methodName === "provideRenameEdits" && typeof rawArgs[4] === "string"
            ? rawArgs[4]
            : undefined;
        const providerArgs = renameQuery ? rawArgs.slice(0, 4) : rawArgs;
        const args = providerArgs.map((value) => revive(value, bridge, token));
        if (methodName === "provideColorPresentations") args[0] = reviveColor(args[0] as Color);
        if (methodName === "provideCodeActions") {
          const context = args[2] as { only?: { value: string } } | undefined;
          if (context?.only) context.only = new CodeActionKind(context.only.value);
          const selection = rawArgs[1] as { anchor?: unknown; active?: unknown } | undefined;
          if (
            selection &&
            Position.isPosition(selection.anchor) &&
            Position.isPosition(selection.active)
          ) {
            args[1] = new Selection(Position.of(selection.anchor), Position.of(selection.active));
          }
        }
        const handle = (rawArgs[0] as Record<string, [number, number]> | undefined)?.[
          `_harness${cacheType}`
        ];
        const resolvesItem =
          methodName === "resolveCompletionItem" ||
          methodName === "resolveCodeLens" ||
          methodName === "resolveDocumentLink" ||
          methodName === "resolveInlayHint" ||
          methodName === "resolveCodeAction";
        if (resolvesItem) {
          const original = handle ? itemLists.get(handle[0])?.[handle[1]] : undefined;
          if (!original) return undefined;
          args[0] = original;
          if (queryCodeActions && methodName === "resolveCodeAction" && handle) {
            const resolveAction = provider.resolveCodeAction as (...values: unknown[]) => unknown;
            const resolved = ((await resolveAction.apply(provider, args)) ?? original) as Record<
              string,
              unknown
            >;
            const [listId, itemIndex] = handle;
            const list = itemLists.get(listId);
            if (signal?.aborted || disposed || !list) return undefined;
            const action = { ...original, edit: resolved.edit };
            list[itemIndex] = action;
            return describeQueryAction(action, listId, itemIndex);
          }
        }
        const callback = provider[methodName] as (...values: unknown[]) => unknown;
        let result: unknown;
        try {
          result = await callback.apply(provider, args);
        } catch (error) {
          if (methodName === "prepareRename" || methodName === "provideRenameEdits") {
            if (signal?.aborted || disposed) return undefined;
            const rejectReason =
              typeof error === "string" ? error : error instanceof Error ? error.message : undefined;
            if (rejectReason) return { rejectReason };
          }
          throw error;
        }
        if (signal?.aborted || disposed) return undefined;
        if (renameQuery && result instanceof WorkspaceEdit) {
          // Monaco selects the provider while the caller receives the complete edit in this worker.
          const receive = bridge.commandHandlers.get(renameQuery);
          if (!receive) return undefined;
          receive(result);
          return { extensionEdit: true };
        }
        if (
          (methodName === "provideCompletionItems" ||
            methodName === "provideCodeLenses" ||
            methodName === "provideDocumentLinks" ||
            methodName === "provideInlayHints" ||
            methodName === "provideCodeActions") &&
          result
        ) {
          const list = result as { items: Record<string, unknown>[]; isIncomplete?: boolean };
          const items = (
            (Array.isArray(result) ? result : list.items) as Record<string, unknown>[]
          ).slice();
          const listId = ++nextItemList;
          const serialized = queryCodeActions
            ? items.flatMap((item, index) => (item ? [describeQueryAction(item, listId, index)] : []))
            : items.map((item, index) => serializeItem(item, listId, index, items));
          itemLists.set(listId, items);
          bridge.releaseDroppedResponse?.(releaseCommand, listId);
          return {
            items: serialized,
            isIncomplete: !Array.isArray(result) && !!list.isIncomplete,
            [`_harness${cacheType}List`]: listId,
          };
        }
        const resolved = (result ?? (methodName === "resolveCodeLens" ? args[0] : undefined)) as
          | Record<string, unknown>
          | undefined;
        if (resolvesItem && resolved && handle) {
          const list = itemLists.get(handle[0]);
          if (!list) return undefined;
          if (methodName === "resolveCodeLens" && !resolved.command) return undefined;
          if (methodName !== "resolveCodeAction" && methodName !== "resolveInlayHint")
            list[handle[1]] = resolved;
          return serializeItem(resolved, handle[0], handle[1], list);
        }
        return serialize(result);
      } finally {
        signal?.removeEventListener("abort", cancel);
        token.dispose();
      }
    });
    for (const name of [
      "onDidChangeCodeLenses",
      "onDidChangeInlayHints",
      "onDidChangeFoldingRanges",
      "onDidChangeSemanticTokens",
    ]) {
      const event = provider[name];
      if (typeof event === "function") {
        subscriptions.push(
          event.call(provider, () => void bridge.callMain("languages.providerChanged", id)),
        );
      }
    }
    const readCodeLensCommand = `__lang.readCodeLensCommand.${id}`;
    if (kind === "codeLens") {
      bridge.commandHandlers.set(readCodeLensCommand, (listId, itemIndex) =>
        itemLists.get(Number(listId))?.[Number(itemIndex)]?.command,
      );
    }
    void bridge.callMain("languages.registerProvider", kind, id, selector, metadata, available);
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        bridge.commandHandlers.delete(command);
        itemLists.clear();
        bridge.commandHandlers.delete(releaseCommand);
        bridge.commandHandlers.delete(acceptCommand);
        bridge.commandHandlers.delete(readCompletionCommand);
        bridge.commandHandlers.delete(applyCommand);
        bridge.commandHandlers.delete(readInlayLabelCommand);
        if (cacheCommands) void bridge.callMain("commands.unregister", acceptCommand);
        locationProviders.delete(id);
        bridge.commandHandlers.delete(readCodeLensCommand);
        for (const subscription of subscriptions) subscription.dispose();
        bridge.commandHandlers.delete(readCodeAction);
        void bridge.callMain("languages.unregisterProvider", id);
      },
    };
  }

  return {
    ...workspaceSymbols,
    match: matchDocument,
    async getLanguages(): Promise<string[]> {
      const result = await bridge.callMain("languages.getLanguages");
      return Array.isArray(result) ? (result as string[]) : [];
    },
    setLanguageConfiguration(language: string, configuration: LanguageConfiguration): Disposable {
      const wordPattern = configuration.wordPattern;
      if (wordPattern && new RegExp(wordPattern.source, wordPattern.flags).test(""))
        throw new Error("Word definition must not match the empty string");
      const snapshot = serialize(configuration);
      const id = `language-configuration-${++providerCounter}`;
      const removeWordPattern = wordPattern && registerWordPattern(bridge, language, wordPattern);
      void bridge
        .callMain("languages.setLanguageConfiguration", id, language, snapshot)
        .catch((error: unknown) => {
          removeWordPattern?.();
          console.error(error);
        });
      return new Disposable(() => {
        removeWordPattern?.();
        void bridge.callMain("languages.disposeLanguageConfiguration", id).catch(console.error);
      });
    },
    onDidChangeDiagnostics: changed.event,
    getDiagnostics(uri?: Uri) {
      const sources = [...collections.values(), editorDiagnostics.entries];
      if (uri) {
        const key = uri.toString();
        return sources.flatMap((collection) => collection.get(key)?.[1] ?? []);
      }
      const merged = new Map<string, [Uri, Diagnostic[]]>();
      for (const collection of sources) {
        for (const [key, [resource, diagnostics]] of collection) {
          const entry: [Uri, Diagnostic[]] = merged.get(key) ?? [resource, []];
          entry[1].push(...diagnostics);
          merged.set(key, entry);
        }
      }
      return [...merged.values()];
    },
    createDiagnosticCollection(name = "") {
      const id = `diagnostics-${++collectionCounter}`;
      const entries = new Map<string, [Uri, readonly Diagnostic[]]>();
      collections.set(id, entries);
      let disposed = false;
      const ensureActive = () => {
        if (disposed) throw new Error("Diagnostic collection is disposed");
      };
      const notify = (uris: Uri[]) => changed.fire({ uris });
      const collection = {
        name,
        set(
          uriOrEntries?: Uri | readonly [Uri, readonly Diagnostic[] | undefined][],
          diagnostics?: readonly Diagnostic[],
        ) {
          ensureActive();
          if (uriOrEntries === undefined) return collection.clear();
          const updates = new Map<string, [Uri, Diagnostic[] | undefined]>();
          if (Array.isArray(uriOrEntries)) {
            for (const [uri, list] of uriOrEntries) {
              const key = uri.toString();
              const existing = updates.get(key)?.[1] ?? [];
              updates.set(key, [uri, list === undefined ? undefined : [...existing, ...list]]);
            }
          } else {
            const uri = uriOrEntries as Uri;
            updates.set(uri.toString(), [
              uri,
              diagnostics === undefined ? undefined : [...diagnostics],
            ]);
          }
          for (const [key, [uri, list]] of updates) {
            if (list === undefined) entries.delete(key);
            else entries.set(key, [uri, Object.freeze(list)]);
            void bridge.callMain(
              "languages.diagnostics.set",
              id,
              name,
              uri.toJSON(),
              serialize(list),
            );
          }
          notify([...updates.values()].map(([uri]) => uri));
        },
        delete(uri: Uri) {
          collection.set(uri, undefined);
        },
        clear() {
          ensureActive();
          const uris = [...entries.values()].map(([uri]) => uri);
          entries.clear();
          void bridge.callMain("languages.diagnostics.clear", id);
          notify(uris);
        },
        get(uri: Uri) {
          ensureActive();
          return entries.get(uri.toString())?.[1];
        },
        has(uri: Uri) {
          ensureActive();
          return entries.has(uri.toString());
        },
        forEach(
          callback: (uri: Uri, diagnostics: readonly Diagnostic[], owner: unknown) => unknown,
          thisArg?: unknown,
        ) {
          ensureActive();
          for (const [uri, list] of entries.values()) callback.call(thisArg, uri, list, collection);
        },
        [Symbol.iterator]() {
          ensureActive();
          return entries.values();
        },
        dispose() {
          if (disposed) return;
          collection.clear();
          disposed = true;
          collections.delete(id);
          void bridge.callMain("languages.diagnostics.dispose", id);
        },
      };
      return collection;
    },
    registerCompletionItemProvider(
      selector: unknown,
      provider: Provider,
      ...triggerCharacters: string[]
    ) {
      return register(
        "completion",
        selector,
        provider,
        ["provideCompletionItems", "resolveCompletionItem"],
        triggerCharacters,
      );
    },
    registerHoverProvider(selector: unknown, provider: Provider) {
      return register("hover", selector, provider, ["provideHover"]);
    },
    registerDefinitionProvider(selector: unknown, provider: Provider) {
      return register("definition", selector, provider, ["provideDefinition"]);
    },
    registerDeclarationProvider(selector: unknown, provider: Provider) {
      return register("declaration", selector, provider, ["provideDeclaration"]);
    },
    registerEvaluatableExpressionProvider(_selector: unknown, _provider: Provider) {
      return new Disposable(() => {});
    },
    createLanguageStatusItem(id: string, initialSelector: DocumentSelector) {
      const handle = `language-status-${++providerCounter}`;
      const commandHandle = `__lang.status.${handle}`;
      let selector = initialSelector;
      let name = "";
      let text = "";
      let detail = "";
      let severity = 0;
      let busy = false;
      let command: { title: string; command: string; arguments?: unknown[] } | undefined;
      let accessibilityInformation: { label: string; role?: string } | undefined;
      let disposed = false;
      const publish = () => {
        if (disposed) return;
        const document = windowState?.getActiveDocument();
        const icon = busy
          ? "$(sync~spin) "
          : severity === 2
            ? "$(error) "
            : severity === 1
              ? "$(warning) "
              : "";
        notifyMain(bridge, "statusBar.update", handle, {
          text: icon + text,
          tooltip: [name, detail].filter(Boolean).join("\n"),
          command: command ? commandHandle : null,
          visible: !!document && matchDocument(selector, document) > 0,
        });
      };
      bridge.commandHandlers.set(commandHandle, async () => {
        if (!command) return;
        const callback = bridge.commandHandlers.get(command.command);
        return callback
          ? callback(...(command.arguments ?? []))
          : bridge.callMain("commands.execute", command.command, ...(command.arguments ?? []));
      });
      notifyMain(bridge, "commands.register", commandHandle);
      notifyMain(bridge, "statusBar.create", handle, "right", 0);
      const subscription = windowState?.onDidChangeActiveEditor(publish);
      publish();
      return {
        id,
        get name() {
          return name;
        },
        set name(value: string) {
          name = value;
          publish();
        },
        get selector() {
          return selector;
        },
        set selector(value: DocumentSelector) {
          selector = value;
          publish();
        },
        get text() {
          return text;
        },
        set text(value: string) {
          text = value;
          publish();
        },
        get detail() {
          return detail;
        },
        set detail(value: string) {
          detail = value;
          publish();
        },
        get severity() {
          return severity;
        },
        set severity(value: number) {
          severity = value;
          publish();
        },
        get busy() {
          return busy;
        },
        set busy(value: boolean) {
          busy = value;
          publish();
        },
        get command() {
          return command;
        },
        set command(value: typeof command) {
          command = value;
          publish();
        },
        get accessibilityInformation() {
          return accessibilityInformation;
        },
        set accessibilityInformation(value: typeof accessibilityInformation) {
          accessibilityInformation = value;
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          subscription?.dispose();
          bridge.commandHandlers.delete(commandHandle);
          notifyMain(bridge, "commands.unregister", commandHandle);
          notifyMain(bridge, "statusBar.dispose", handle);
        },
      };
    },
    registerMultiDocumentHighlightProvider(selector: DocumentSelector, provider: Provider) {
      const id = `p-${++providerCounter}`;
      multiHighlightProviders.set(id, { selector, provider });
      return {
        dispose: () => {
          multiHighlightProviders.delete(id);
        },
      };
    },
    registerDocumentPasteEditProvider(
      selector: DocumentSelector,
      provider: Provider,
      metadata: { pasteMimeTypes: readonly string[] },
    ) {
      const id = `p-${++providerCounter}`;
      pasteProviders.set(id, { selector, provider, metadata });
      return {
        dispose: () => {
          pasteProviders.delete(id);
        },
      };
    },
    registerDocumentDropEditProvider(
      selector: DocumentSelector,
      provider: Provider,
      metadata?: { dropMimeTypes: readonly string[] },
    ) {
      const id = `p-${++providerCounter}`;
      dropProviders.set(id, { selector, provider, metadata });
      return {
        dispose: () => {
          dropProviders.delete(id);
        },
      };
    },
    registerCallHierarchyProvider(selector: DocumentSelector, provider: CallHierarchyProvider) {
      const id = `p-${++providerCounter}`;
      callHierarchyProviders.set(id, { selector, provider });
      return new Disposable(() => {
        callHierarchyProviders.delete(id);
        for (const [key, session] of callHierarchySessions)
          if (session.providerId === id) callHierarchySessions.delete(key);
      });
    },
    registerImplementationProvider(selector: unknown, provider: Provider) {
      return register("implementation", selector, provider, ["provideImplementation"]);
    },
    registerTypeDefinitionProvider(selector: unknown, provider: Provider) {
      return register("typeDefinition", selector, provider, ["provideTypeDefinition"]);
    },
    registerSelectionRangeProvider(selector: unknown, provider: Provider) {
      return register("selectionRange", selector, provider, ["provideSelectionRanges"]);
    },
    registerLinkedEditingRangeProvider(selector: unknown, provider: Provider) {
      return register("linkedEditingRange", selector, provider, ["provideLinkedEditingRanges"]);
    },
    registerOnTypeFormattingEditProvider(
      selector: unknown,
      provider: Provider,
      firstTriggerCharacter: string,
      ...moreTriggerCharacters: string[]
    ) {
      return register(
        "onTypeFormatting",
        selector,
        provider,
        ["provideOnTypeFormattingEdits"],
        [firstTriggerCharacter, ...moreTriggerCharacters],
      );
    },
    registerDocumentSemanticTokensProvider(selector: unknown, provider: Provider, legend: unknown) {
      return register(
        "semanticTokens",
        selector,
        provider,
        ["provideDocumentSemanticTokens", "provideDocumentSemanticTokensEdits"],
        legend,
      );
    },
    registerDocumentRangeSemanticTokensProvider(
      selector: unknown,
      provider: Provider,
      legend: unknown,
    ) {
      return register(
        "rangeSemanticTokens",
        selector,
        provider,
        ["provideDocumentRangeSemanticTokens"],
        legend,
      );
    },
    registerInlineCompletionItemProvider(selector: unknown, provider: Provider) {
      return register("inlineCompletion", selector, provider, ["provideInlineCompletionItems"]);
    },
    registerCodeActionsProvider(selector: unknown, provider: Provider, metadata?: unknown) {
      return register(
        "codeAction",
        selector,
        provider,
        ["provideCodeActions", "resolveCodeAction"],
        metadata,
      );
    },
    registerFoldingRangeProvider(selector: unknown, provider: Provider) {
      return register("folding", selector, provider, ["provideFoldingRanges"]);
    },
    registerDocumentSymbolProvider(selector: unknown, provider: Provider, metadata?: unknown) {
      return register("documentSymbol", selector, provider, ["provideDocumentSymbols"], metadata);
    },
    registerDocumentFormattingEditProvider(selector: unknown, provider: Provider) {
      return register("formatting", selector, provider, ["provideDocumentFormattingEdits"]);
    },
    registerReferenceProvider(selector: unknown, provider: Provider) {
      return register("reference", selector, provider, ["provideReferences"]);
    },
    registerRenameProvider(selector: unknown, provider: Provider) {
      return register("rename", selector, provider, ["provideRenameEdits", "prepareRename"]);
    },
    registerSignatureHelpProvider(
      selector: unknown,
      provider: Provider,
      ...triggersOrMetadata: unknown[]
    ) {
      const metadata =
        typeof triggersOrMetadata[0] === "object"
          ? triggersOrMetadata[0]
          : { triggerCharacters: triggersOrMetadata };
      return register("signatureHelp", selector, provider, ["provideSignatureHelp"], metadata);
    },
    registerDocumentHighlightProvider(selector: unknown, provider: Provider) {
      return register("documentHighlight", selector, provider, ["provideDocumentHighlights"]);
    },
    registerDocumentLinkProvider(selector: unknown, provider: Provider) {
      return register("documentLink", selector, provider, [
        "provideDocumentLinks",
        "resolveDocumentLink",
      ]);
    },
    registerColorProvider(selector: unknown, provider: Provider) {
      return register("color", selector, provider, [
        "provideDocumentColors",
        "provideColorPresentations",
      ]);
    },
    registerInlayHintsProvider(selector: unknown, provider: Provider) {
      return register("inlayHints", selector, provider, ["provideInlayHints", "resolveInlayHint"]);
    },
    registerCodeLensProvider(selector: unknown, provider: Provider) {
      return register("codeLens", selector, provider, ["provideCodeLenses", "resolveCodeLens"]);
    },
    registerDocumentRangeFormattingEditProvider(selector: unknown, provider: Provider) {
      return register("rangeFormatting", selector, provider, [
        "provideDocumentRangeFormattingEdits",
      ]);
    },
  };
}
