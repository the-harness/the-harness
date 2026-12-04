import type { ExtHostBridge } from "./bridge.ts";
import type { createWebviewApi } from "./webviews.ts";
import type { WorkspaceNamespace } from "./workspace.ts";
import { CancellationTokenSource, Disposable, Uri, type CancellationToken } from "./types.ts";

type Panel = ReturnType<ReturnType<typeof createWebviewApi>["createWebviewPanel"]>;
type CustomDocument = { readonly uri: Uri; dispose(): void };
interface CustomEditorProvider {
  // Extensions implement a text editor resolver or a custom document and its readonly renderer.
  resolveCustomTextEditor?(
    document: Awaited<ReturnType<WorkspaceNamespace["openTextDocument"]>>,
    panel: Panel,
    token: CancellationToken,
  ): void | PromiseLike<void>;
  openCustomDocument?(
    uri: Uri,
    context: { backupId?: string; untitledDocumentData?: Uint8Array },
    token: CancellationToken,
  ): CustomDocument | PromiseLike<CustomDocument>;
  resolveCustomEditor?(
    document: CustomDocument,
    panel: Panel,
    token: CancellationToken,
  ): void | PromiseLike<void>;
}

export function createCustomEditorApi(
  bridge: ExtHostBridge,
  webviews: ReturnType<typeof createWebviewApi>,
  openTextDocument: WorkspaceNamespace["openTextDocument"],
) {
  const registrations = new Set<string>();

  const otherEditor = bridge.commandHandlers.get("vscode.openWith");
  async function open(uri: Uri, viewType: unknown, options?: unknown): Promise<void> {
    if (typeof viewType !== "string" || !viewType)
      throw new TypeError("Expected an editor view type");
    if (viewType === "default") {
      await bridge.commandHandlers.get("vscode.open")!(uri, options ?? undefined);
      return;
    }
    const command = `__customEditor.resolve.${viewType}`;
    if (!registrations.has(viewType)) await bridge.activateByEvent?.(`onCustomEditor:${viewType}`);
    const resolve = bridge.commandHandlers.get(command);
    if (resolve) {
      await resolve(uri, options);
    } else if (otherEditor) {
      await otherEditor(uri, viewType, options);
    } else {
      throw new Error(`No custom editor provider for ${viewType}`);
    }
  }
  bridge.commandHandlers.set("vscode.openWith", (uri, viewType, options) => {
    if (!Uri.isUri(uri)) throw new TypeError("Expected a resource URI");
    return open(uri, viewType, options);
  });
  bridge.commandHandlers.set("__customEditor.open", (raw, viewType, options) =>
    open(Uri.from(raw as Parameters<typeof Uri.from>[0], true), viewType, options),
  );
  return {
    registerCustomEditorProvider(
      viewType: string,
      provider: CustomEditorProvider,
      options?: {
        webviewOptions?: { retainContextWhenHidden?: boolean; enableFindWidget?: boolean };
        supportsMultipleEditorsPerDocument?: boolean;
      },
    ) {
      if (registrations.has(viewType))
        throw new Error(`Custom editor provider already registered: ${viewType}`);
      if (
        !provider.resolveCustomTextEditor &&
        (!provider.openCustomDocument || !provider.resolveCustomEditor)
      )
        throw new TypeError("Custom editor provider must resolve a text or custom document");
      registrations.add(viewType);
      const owner = bridge.getExtensionPath?.();
      const panels = new Map<string, Set<Panel>>();
      const pending = new WeakMap<Panel, Promise<void>>();
      const documents = new Map<string, Promise<CustomDocument>>();
      const command = `__customEditor.resolve.${viewType}`;
      bridge.commandHandlers.set(command, async (raw, optionsToShow) => {
        const uri =
          typeof raw === "string" ? Uri.file(raw) : Uri.from(raw as Parameters<typeof Uri.from>[0]);
        const placement =
          typeof optionsToShow === "number"
            ? { viewColumn: optionsToShow }
            : (optionsToShow as { viewColumn?: number; preserveFocus?: boolean } | undefined);
        const key = uri.toString();
        const existing = panels.get(key);
        if (!options?.supportsMultipleEditorsPerDocument && existing?.size) {
          const panel = existing.values().next().value!;
          panel.reveal(placement?.viewColumn, placement?.preserveFocus);
          await pending.get(panel);
          return;
        }
        const panel = webviews.createWebviewPanel(
          viewType,
          uri.path.split("/").at(-1) ?? viewType,
          placement ?? {},
          options?.webviewOptions,
          owner,
        );
        const active = existing ?? new Set<Panel>();
        active.add(panel);
        panels.set(key, active);
        const cancellation = new CancellationTokenSource();
        panel.onDidDispose(() => {
          cancellation.cancel();
          active.delete(panel);
          if (!active.size) {
            panels.delete(key);
            const document = documents.get(key);
            documents.delete(key);
            void document?.then(
              (value) => value.dispose(),
              () => {},
            );
          }
        });
        const opening = (async () => {
          try {
            if (provider.resolveCustomTextEditor)
              await provider.resolveCustomTextEditor(
                await openTextDocument(uri),
                panel,
                cancellation.token,
              );
            else {
              let document = documents.get(key);
              if (!document) {
                document = Promise.resolve(provider.openCustomDocument!(uri, {}, cancellation.token));
                documents.set(key, document);
              }
              await provider.resolveCustomEditor!(await document, panel, cancellation.token);
            }
          } catch (error) {
            panel.dispose();
            throw error;
          }
        })();
        pending.set(panel, opening);
        try {
          await opening;
        } finally {
          pending.delete(panel);
          cancellation.dispose();
        }
      });
      return new Disposable(() => {
        for (const active of [...panels.values()]) for (const panel of [...active]) panel.dispose();
        registrations.delete(viewType);
        bridge.commandHandlers.delete(command);
      });
    },
  };
}
