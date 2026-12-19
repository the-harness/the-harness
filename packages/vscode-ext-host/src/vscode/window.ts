import { createTabGroups } from "./tabs.ts";
import { createChatStatusApi } from "./chat-status.ts";
import { createFileDialogs } from "./file-dialogs.ts";
import {
  ColorThemeKind,
  type ColorTheme,
  type TextEditorOptions,
  type WindowState,
} from "@harness/vscode-types";
import { notifyMain, type ExtHostBridge } from "./bridge.ts";
import { createTerminalApi } from "./terminal.ts";
import { createTreeApi } from "./tree.ts";
import { HostTextEditor, type EditorSnapshot } from "./editor.ts";
import { createMessagesApi } from "./messages.ts";
import { EventEmitter, Uri } from "./types.ts";
import { createOutputApi } from "./output.ts";
import { createStatusBarApi } from "./status-bar.ts";
import type { createEnvNamespace } from "./env.ts";
import { createWebviewApi } from "./webviews.ts";
import { createExternalUriOpenerApi } from "./external-openers.ts";
import { createLinkPresentationApi } from "./link-presentations.ts";
import { createProfileApi } from "./profiles.ts";
import { createWithProgress } from "./progress.ts";
import { createCustomEditorApi } from "./custom-editors.ts";
import { useNotebookPreviews } from "./notebook-preview.ts";
import type { WorkspaceNamespace } from "./workspace.ts";
import { virtualDocumentViewIds } from "./document.ts";
import { createQuickInputApi } from "./quick-input.ts";
import { createUriHandlerApi } from "./uri-handlers.ts";
import { isWorkspaceFileScheme } from "../workspace-uri.ts";

export type ColorThemeSnapshot = ColorTheme & { readonly id?: string };

export function createWindowNamespace(
  bridge: ExtHostBridge,
  environment: ReturnType<typeof createEnvNamespace>,
  workspace: Pick<
    WorkspaceNamespace,
    | "openTextDocument"
    | "workspaceFolders"
    | "openNotebookDocument"
    | "onDidChangeNotebookDocument"
    | "onDidCloseNotebookDocument"
    | "isTrusted"
  >,
) {
  const { openTextDocument } = workspace;
  const webviews = createWebviewApi(bridge);
  useNotebookPreviews(bridge, webviews, workspace);
  const tabGroups = createTabGroups(bridge);
  const links = createLinkPresentationApi(bridge);
  const stateEmitter = new EventEmitter<WindowState>();
  let state: WindowState = Object.freeze({ focused: false, active: false });
  bridge.commandHandlers.set("__win.syncState", (value) => {
    const next = value as WindowState;
    if (state.focused === next.focused && state.active === next.active) return;
    state = Object.freeze({ focused: next.focused, active: next.active });
    stateEmitter.fire(state);
  });
  const colorThemeEmitter = new EventEmitter<ColorTheme>();
  let colorTheme: ColorTheme = Object.freeze({ kind: ColorThemeKind.Dark });
  let colorThemeId: string | undefined;
  bridge.commandHandlers.set("__win.syncColorTheme", (value) => {
    const { id, kind } = value as ColorThemeSnapshot;
    if (id === colorThemeId && kind === colorTheme.kind) return;
    colorThemeId = id;
    colorTheme = Object.freeze({ kind });
    colorThemeEmitter.fire(colorTheme);
  });
  const statusBar = createStatusBarApi(bridge);
  const terminalApi = createTerminalApi(bridge);
  const treeApi = createTreeApi(bridge);
  let panelCounter = 0;
  const viewColumnEmitter = new EventEmitter<{ textEditor: HostTextEditor; viewColumn: number | undefined }>();
  const editorOptionsEmitter = new EventEmitter<{
    textEditor: HostTextEditor;
    options: TextEditorOptions;
  }>();
  const activeEditorEmitter = new EventEmitter<unknown>();
  const visibleEditorsEmitter = new EventEmitter<unknown[]>();
  const selectionEmitter = new EventEmitter<unknown>();
  const visibleRangesEmitter = new EventEmitter<{
    textEditor: HostTextEditor;
    visibleRanges: HostTextEditor["visibleRanges"];
  }>();
  const diffInformationEmitter = new EventEmitter<{
    textEditor: HostTextEditor;
    diffInformation: HostTextEditor["diffInformation"];
  }>();
  const activeNotebookEditorEmitter = new EventEmitter<unknown>();
  const visibleNotebookEditorsEmitter = new EventEmitter<readonly unknown[]>();
  const notebookSelectionEmitter = new EventEmitter<unknown>();
  const notebookVisibleRangesEmitter = new EventEmitter<unknown>();
  let currentActiveEditor: HostTextEditor | undefined;
  let currentVisibleEditors: HostTextEditor[] = [];
  const editors = new Map<string, HostTextEditor>();
  const forgetClosedEditors = () => {
    const visible = new Set(currentVisibleEditors);
    for (const [key, editor] of editors) if (!visible.has(editor)) editors.delete(key);
  };
  const reviveEditor = (snapshot: EditorSnapshot): HostTextEditor => {
    const key = snapshot.id ?? Uri.from(snapshot.document.uri).toString();
    let editor = editors.get(key);
    const previousDiff = JSON.stringify(editor?.diffInformation);
    if (!editor || editor.document.isClosed) {
      editor = new HostTextEditor(bridge, snapshot);
      editors.set(key, editor);
    } else editor.update(snapshot);
    if (previousDiff !== JSON.stringify(editor.diffInformation))
      diffInformationEmitter.fire({ textEditor: editor, diffInformation: editor.diffInformation });
    return editor;
  };
  bridge.commandHandlers.set("__win.syncEditors", (value) => {
    const snapshot = value as { active?: EditorSnapshot; visible: EditorSnapshot[] };
    currentVisibleEditors = snapshot.visible.map(reviveEditor);
    currentActiveEditor = snapshot.active ? reviveEditor(snapshot.active) : undefined;
    forgetClosedEditors();
  });
  bridge.commandHandlers.set("__win.onDidChangeActiveTextEditor", (snapshot) => {
    currentActiveEditor = snapshot ? reviveEditor(snapshot as EditorSnapshot) : undefined;
    activeEditorEmitter.fire(currentActiveEditor);
  });
  bridge.commandHandlers.set("__win.onDidChangeVisibleTextEditors", (snapshots) => {
    currentVisibleEditors = (snapshots as EditorSnapshot[]).map(reviveEditor);
    forgetClosedEditors();
    visibleEditorsEmitter.fire(currentVisibleEditors);
  });
  bridge.commandHandlers.set("__win.onDidChangeTextEditorDiffInformation", (value) => {
    reviveEditor((value as { textEditor: EditorSnapshot }).textEditor);
  });
  bridge.commandHandlers.set("__win.onDidChangeTextEditorSelection", (value) => {
    const event = value as { textEditor: EditorSnapshot; kind?: number };
    const textEditor = reviveEditor(event.textEditor);
    selectionEmitter.fire({ textEditor, selections: textEditor.selections, kind: event.kind });
  });
  bridge.commandHandlers.set("__win.onDidChangeTextEditorViewColumn", (value) => {
    const textEditor = reviveEditor((value as { textEditor: EditorSnapshot }).textEditor);
    viewColumnEmitter.fire({ textEditor, viewColumn: textEditor.viewColumn });
  });
  bridge.commandHandlers.set("__win.onDidChangeTextEditorOptions", (value) => {
    const textEditor = reviveEditor((value as { textEditor: EditorSnapshot }).textEditor);
    editorOptionsEmitter.fire({ textEditor, options: { ...textEditor.options } });
  });
  bridge.commandHandlers.set("__win.onDidChangeTextEditorVisibleRanges", (value) => {
    const textEditor = reviveEditor((value as { textEditor: EditorSnapshot }).textEditor);
    visibleRangesEmitter.fire({ textEditor, visibleRanges: textEditor.visibleRanges });
  });

  const api = {
    ...createChatStatusApi(bridge),
    ...terminalApi,
    get terminals() {
      return terminalApi.terminals;
    },
    get activeTerminal() {
      return terminalApi.activeTerminal;
    },
    ...treeApi,
    ...createOutputApi(bridge, environment),
    ...webviews,
    ...createCustomEditorApi(bridge, webviews, openTextDocument),
    ...createProfileApi(bridge),
    ...links,
    get linkPresentationRules() {
      return links.linkPresentationRules;
    },
    get activeTextEditor() {
      return currentActiveEditor;
    },
    get visibleTextEditors() {
      return currentVisibleEditors;
    },
    onDidChangeActiveTextEditor: activeEditorEmitter.event,
    onDidChangeVisibleTextEditors: visibleEditorsEmitter.event,
    onDidChangeTextEditorSelection: selectionEmitter.event,
    onDidChangeTextEditorViewColumn: viewColumnEmitter.event,
    onDidChangeTextEditorOptions: editorOptionsEmitter.event,
    onDidChangeTextEditorVisibleRanges: visibleRangesEmitter.event,
    onDidChangeTextEditorDiffInformation: diffInformationEmitter.event,
    get activeNotebookEditor() {
      return undefined;
    },
    get visibleNotebookEditors() {
      return [] as readonly unknown[];
    },
    onDidChangeActiveNotebookEditor: activeNotebookEditorEmitter.event,
    onDidChangeVisibleNotebookEditors: visibleNotebookEditorsEmitter.event,
    onDidChangeNotebookEditorSelection: notebookSelectionEmitter.event,
    onDidChangeNotebookEditorVisibleRanges: notebookVisibleRangesEmitter.event,
    tabGroups,
    get state() {
      return state;
    },
    onDidChangeWindowState: stateEmitter.event,
    get activeColorTheme() {
      return colorTheme;
    },
    onDidChangeActiveColorTheme: colorThemeEmitter.event,
    async showTextDocument(
      uriOrDoc: Uri | { uri: Uri },
      options?: unknown,
      preserveFocus?: boolean,
    ) {
      const uri = uriOrDoc instanceof Uri ? uriOrDoc : uriOrDoc.uri;
      let snapshot: unknown;
      if (isWorkspaceFileScheme(uri.scheme)) {
        snapshot = await bridge.callMain(
          "window.showTextDocument",
          uri.toJSON(),
          options,
          preserveFocus,
        );
      } else {
        const document = await openTextDocument(uri);
        const viewId = virtualDocumentViewIds.get(document) ?? crypto.randomUUID();
        virtualDocumentViewIds.set(document, viewId);
        snapshot = await bridge.callMain(
          "window.showVirtualTextDocument",
          viewId,
          document.toJSON(),
          options,
          preserveFocus,
        );
      }
      const editor = reviveEditor(snapshot as EditorSnapshot);
      if (!currentVisibleEditors.includes(editor)) currentVisibleEditors.push(editor);
      const keepFocus =
        typeof options === "number"
          ? preserveFocus
          : (options as { preserveFocus?: boolean } | undefined)?.preserveFocus;
      if (!keepFocus) currentActiveEditor = editor;
      return editor;
    },
    createTextEditorDecorationType(options: unknown) {
      const key = `decoration-${++panelCounter}`;
      void bridge.callMain("window.createDecorationType", key, options);
      return {
        key,
        dispose: () => {
          void bridge.callMain("window.disposeDecorationType", key);
        },
      };
    },
    setStatusBarMessage(text: string, hideWhen?: number | PromiseLike<unknown>) {
      return statusBar.setStatusBarMessage(text, hideWhen);
    },
    ...createFileDialogs(bridge),
    withProgress: createWithProgress(bridge),
    ...createUriHandlerApi(bridge, () => environment.uriScheme),
    setEditorDecorations(
      decorationType: { key: string },
      ranges: readonly {
        start: { line: number; character: number };
        end: { line: number; character: number };
      }[],
    ) {
      void bridge.callMain(
        "editor.setDecorations",
        decorationType.key,
        ranges.map((r) => ({
          start: { line: r.start.line, character: r.start.character },
          end: { line: r.end.line, character: r.end.character },
        })),
      );
    },
    registerFileDecorationProvider(provider: {
      provideFileDecoration(uri: Uri): Promise<unknown> | unknown;
      onDidChangeFileDecorations?: (listener: (uris: Uri | readonly Uri[] | undefined) => void) => { dispose(): void };
    }) {
      const id = `fd-${++panelCounter}`;
      const cmd = `__fileDeco.provide.${id}`;
      const batchCmd = `__fileDeco.provideBatch.${id}`;
      bridge.commandHandlers.set(cmd, (uri: unknown) =>
        provider.provideFileDecoration(Uri.from(uri as import("@harness/vscode-types").UriComponents)),
      );
      bridge.commandHandlers.set(batchCmd, async (uris: unknown) => {
        const list = Array.isArray(uris) ? uris : [];
        return Promise.all(
          list.map(async (uri) => {
            try {
              return (
                (await provider.provideFileDecoration(
                  Uri.from(uri as import("@harness/vscode-types").UriComponents),
                )) ?? null
              );
            } catch {
              return null;
            }
          }),
        );
      });
      const changes = provider.onDidChangeFileDecorations?.((uris) => {
        const items = uris ? (uris instanceof Uri ? [uris] : uris) : undefined;
        notifyMain(
          bridge,
          "window.changeFileDecorations",
          id,
          items?.map((uri) => uri.toJSON()),
        );
      });
      void bridge.callMain("window.registerFileDecorationProvider", id);
      return {
        dispose() {
          changes?.dispose();
          bridge.commandHandlers.delete(cmd);
          bridge.commandHandlers.delete(batchCmd);
          void bridge.callMain("window.unregisterFileDecorationProvider", id);
        },
      };
    },
    registerShareProvider(
      selector: unknown,
      provider: {
        readonly id: string;
        readonly label: string;
        readonly priority: number;
        provideShare(item: unknown, token: unknown): unknown;
      },
    ) {
      const id = `share-${++panelCounter}`;
      const cmd = `__share.provide.${id}`;
      bridge.commandHandlers.set(cmd, (item: unknown, token: unknown) =>
        provider.provideShare(item, token),
      );
      void selector;
      return {
        dispose() {
          bridge.commandHandlers.delete(cmd);
        },
      };
    },
    ...createMessagesApi(bridge),
    ...createQuickInputApi(bridge, workspace),

    createStatusBarItem: statusBar.createStatusBarItem,
  };
  return Object.assign(api, createExternalUriOpenerApi(bridge, api.showQuickPick));
}
