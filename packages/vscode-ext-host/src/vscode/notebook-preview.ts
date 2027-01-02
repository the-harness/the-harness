import { basename } from "node:path";
import type { ExtHostBridge } from "./bridge.ts";
import type { createWebviewApi } from "./webviews.ts";
import type { WorkspaceNamespace } from "./workspace.ts";
import { Uri } from "./types.ts";
import {
  notebookPreviewHtml,
  type NotebookPreviewRenderer,
  type NotebookPreviewSnapshot,
} from "./notebook-preview-html.ts";

type Workspace = Pick<
  WorkspaceNamespace,
  "openNotebookDocument" | "onDidChangeNotebookDocument" | "onDidCloseNotebookDocument" | "isTrusted"
>;
type Notebook = Awaited<ReturnType<Workspace["openNotebookDocument"]>>;
type Panel = ReturnType<ReturnType<typeof createWebviewApi>["createWebviewPanel"]>;
type RendererContribution = Omit<NotebookPreviewRenderer, "entrypoint"> & {
  entrypoint: string;
  extensionPath: string;
};

function snapshot(notebook: Notebook): NotebookPreviewSnapshot {
  return {
    cells: notebook.getCells().map((cell) => ({
      kind: cell.kind,
      language: cell.document.languageId,
      source: cell.document.getText(),
      metadata: cell.metadata,
      outputs: cell.outputs.map((output, index) => ({
        id: `${cell.document.uri.fragment}:${index}`,
        metadata: output.metadata,
        items: output.items.map((item) => ({
          mime: item.mime,
          data: Buffer.from(item.data).toString("base64"),
        })),
      })),
    })),
  };
}

export function useNotebookPreviews(
  bridge: ExtHostBridge,
  webviews: ReturnType<typeof createWebviewApi>,
  workspace: Workspace,
): void {
  let contributions: RendererContribution[] = [];
  let notebookTypes: string[] = [];
  const panels = new Map<string, Panel>();
  const pending = new Map<string, Promise<void>>();
  bridge.commandHandlers.set("__notebooks.syncRenderers", (raw) => {
    ({ renderers: contributions, notebookTypes } = raw as {
      renderers: RendererContribution[];
      notebookTypes: string[];
    });
  });
  const create = async (uri: Uri, viewType?: string) => {
    const notebook = await workspace.openNotebookDocument(uri);
    if (viewType && notebook.notebookType !== viewType)
      throw new Error(`Notebook type does not match: ${viewType}`);
    const panel = webviews.createWebviewPanel(
      "harness.notebook.outputs",
      `${basename(uri.path)} — Outputs`,
      1,
      {
        enableScripts: true,
        localResourceRoots: contributions.map((renderer) => Uri.file(renderer.extensionPath)),
      },
    );
    panels.set(uri.toString(), panel);
    const changed = workspace.onDidChangeNotebookDocument((event) => {
      if (event.notebook === notebook)
        void panel.webview.postMessage({ type: "notebook.update", notebook: snapshot(notebook) });
    });
    const closed = workspace.onDidCloseNotebookDocument((document) => {
      if (document === notebook) panel.dispose();
    });
    panel.onDidDispose(() => {
      panels.delete(uri.toString());
      changed.dispose();
      closed.dispose();
      if (!notebook.isClosed) bridge.commandHandlers.get("__notebooks.close")?.(uri.toJSON());
    });
    panel.webview.html = notebookPreviewHtml(
      snapshot(notebook),
      contributions.map((renderer) => ({
        id: renderer.id,
        mimeTypes: renderer.mimeTypes,
        extends: renderer.extends,
        entrypoint: panel.webview.asWebviewUri(Uri.file(renderer.entrypoint)).toString(),
      })),
      panel.webview.cspSource,
      workspace.isTrusted,
    );
  };
  const open = (raw: unknown, viewType?: string): Promise<void> => {
    const uri = Uri.revive(raw as Uri);
    const key = uri.toString();
    const existing = panels.get(key);
    if (existing) {
      existing.reveal();
      return Promise.resolve();
    }
    let opening = pending.get(key);
    if (!opening) {
      opening = create(uri, viewType)
        .catch((error) => {
          panels.get(key)?.dispose();
          bridge.commandHandlers.get("__notebooks.close")?.(uri.toJSON());
          throw error;
        })
        .finally(() => pending.delete(key));
      pending.set(key, opening);
    }
    return opening;
  };
  bridge.commandHandlers.set("__notebooks.preview", (raw) => open(raw));
  bridge.commandHandlers.set("vscode.openWith", async (raw, viewType, options) => {
    if (notebookTypes.includes(String(viewType))) await open(raw, String(viewType));
    else await bridge.callMain("commands.execute", "vscode.openWith", raw, viewType, options);
  });
  bridge.commandHandlers.set("__notebooks.disposePreviews", () => {
    for (const panel of [...panels.values()]) panel.dispose();
  });
}
