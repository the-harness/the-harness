import type { ExtHostBridge } from "./bridge.ts";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { extname, relative, isAbsolute, sep } from "node:path";
import {
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  Uri,
  type CancellationToken,
} from "./types.ts";
import { HARNESS_FS_SCHEME, relativeUriPath } from "../workspace-uri.ts";

interface WebviewOptions {
  enableScripts?: boolean;
  localResourceRoots?: readonly Uri[];
}

type WebviewPanelOptions = WebviewOptions & {
  retainContextWhenHidden?: boolean;
  enableFindWidget?: boolean;
};

interface Webview {
  html: string;
  options: WebviewOptions;
  readonly cspSource: string;
  readonly onDidReceiveMessage: EventEmitter<unknown>["event"];
  postMessage(message: unknown): Promise<boolean>;
  asWebviewUri(uri: Uri): Uri;
}

interface WebviewView {
  readonly viewType: string;
  readonly webview: Webview;
  title?: string;
  readonly visible: boolean;
  readonly onDidChangeVisibility: EventEmitter<void>["event"];
  readonly onDidDispose: EventEmitter<void>["event"];
  show(preserveFocus?: boolean): void;
}

interface WebviewViewProvider {
  resolveWebviewView(
    view: WebviewView,
    context: { readonly state: unknown },
    token: CancellationToken,
  ): PromiseLike<void> | void;
}

export function createWebviewApi(bridge: ExtHostBridge) {
  let resourceBase: string | undefined;
  bridge.commandHandlers.set("__webview.configure", (base) => {
    resourceBase = typeof base === "string" ? base : undefined;
  });
  const serializers = new Map<
    string,
    {
      serializer: {
        deserializeWebviewPanel(
          panel: ReturnType<typeof createWebviewPanel>,
          state: unknown,
        ): PromiseLike<void> | void;
      };
      owner?: string;
    }
  >();

  function bindWebviewPanel(
    id: string,
    viewType: string,
    initialTitle: string,
    panelOptions: WebviewPanelOptions,
    owner: string | undefined,
    initialColumn: number,
    initiallyVisible = false,
  ) {
    const resourceId = randomUUID();
    const messageEmitter = new EventEmitter<unknown>();
    const disposeEmitter = new EventEmitter<void>();
    const viewStateEmitter = new EventEmitter<{
      webviewPanel: { viewType: string; active: boolean; visible: boolean; viewColumn: number };
    }>();
    let html = "";
    let disposed = false;
    let title = initialTitle;
    let options: WebviewOptions = panelOptions;
    let viewColumn = initialColumn;
    let active = false;
    let visible = initiallyVisible;
    const assertAlive = () => {
      if (disposed) throw new Error("Webview is disposed");
    };
    bridge.commandHandlers.set(`__webview.message.${id}`, (message) =>
      messageEmitter.fire(message),
    );
    bridge.commandHandlers.set(`__webview.dispose.${id}`, () => panel.dispose());
    bridge.commandHandlers.set(`__webview.state.${id}`, (raw) => {
      const next = raw as { active: boolean; visible: boolean; viewColumn: number };
      if (active === next.active && visible === next.visible && viewColumn === next.viewColumn)
        return;
      ({ active, visible, viewColumn } = next);
      viewStateEmitter.fire({ webviewPanel: panel });
    });
    bridge.commandHandlers.set(`__webview.resource.${resourceId}`, async (raw) => {
      assertAlive();
      const uri = Uri.from(raw as Parameters<typeof Uri.from>[0]);
      const roots =
        options.localResourceRoots ?? [
          ...bridge.getWorkspaceRoots(),
          ...(owner ? [Uri.file(owner)] : []),
        ];
      const mime: Record<string, string> = {
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
        ".ttf": "font/ttf",
        ".wasm": "application/wasm",
        ".json": "application/json",
      };
      if (uri.scheme === HARNESS_FS_SCHEME) {
        const allowed = roots.some((root) => relativeUriPath(root, uri) !== undefined);
        if (!allowed) throw new Error("Webview resource is outside localResourceRoots");
        const bytes = (await bridge.callMain("workspace.readFileBytes", uri.toJSON())) as
          | Uint8Array
          | number[];
        const buffer = bytes instanceof Uint8Array ? Buffer.from(bytes) : Buffer.from(bytes);
        return {
          body: buffer.toString("base64"),
          mime: mime[extname(uri.path).toLowerCase()] ?? "application/octet-stream",
        };
      }
      if (uri.scheme !== "file" || uri.authority)
        throw new Error("Only local file resources are supported");
      const file = await realpath(uri.fsPath);
      const allowed = await Promise.all(
        roots
          .filter((root) => root.scheme === "file")
          .map(async (root) => {
            try {
              const child = relative(await realpath(root.fsPath), file);
              return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
            } catch {
              return false;
            }
          }),
      );
      if (!allowed.some(Boolean)) throw new Error("Webview resource is outside localResourceRoots");
      return {
        body: (await readFile(file)).toString("base64"),
        mime: mime[extname(file).toLowerCase()] ?? "application/octet-stream",
      };
    });
    const panel = {
      viewType,
      get title() {
        return title;
      },
      set title(value: string) {
        assertAlive();
        title = value;
        void bridge.callMain("webview.setTitle", id, value);
      },
      get active() {
        return active;
      },
      get visible() {
        return visible;
      },
      get viewColumn() {
        return viewColumn;
      },
      options: panelOptions,
      onDidDispose: disposeEmitter.event,
      onDidChangeViewState: viewStateEmitter.event,
      reveal(column?: number, preserveFocus?: boolean) {
        assertAlive();
        void bridge.callMain("webview.reveal", id, column, preserveFocus);
      },
      webview: {
        get html() {
          return html;
        },
        set html(value: string) {
          assertAlive();
          html = value;
          void bridge.callMain("webview.setHtml", id, value);
        },
        get options() {
          return options;
        },
        set options(value: WebviewOptions) {
          assertAlive();
          options = value;
          void bridge.callMain("webview.setOptions", id, value);
        },
        get cspSource() {
          return resourceBase ? new URL(resourceBase).origin : "'none'";
        },
        postMessage: (message: unknown) =>
          disposed
            ? Promise.resolve(false)
            : (bridge.callMain("webview.postMessage", id, message) as Promise<boolean>),
        onDidReceiveMessage: messageEmitter.event,
        asWebviewUri(uri: Uri) {
          assertAlive();
          if (uri.scheme === "http" || uri.scheme === "https") return uri;
          if (!resourceBase) throw new Error("Webview resource transport is unavailable");
          const base = Uri.parse(resourceBase);
          const prefix = base.path.replace(/\/$/, "");
          if (uri.scheme === "file" && !uri.authority) {
            return base.with({
              path: `${prefix}/${resourceId}/file${uri.path}`,
              query: uri.query,
              fragment: uri.fragment,
            });
          }
          if (uri.scheme === HARNESS_FS_SCHEME) {
            return base.with({
              path: `${prefix}/${resourceId}/${HARNESS_FS_SCHEME}/${encodeURIComponent(uri.authority)}${uri.path}`,
              query: uri.query,
              fragment: uri.fragment,
            });
          }
          throw new Error("Webview resource transport is unavailable");
        },
      } satisfies Webview,
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const method of ["message", "dispose", "state"])
          bridge.commandHandlers.delete(`__webview.${method}.${id}`);
        bridge.commandHandlers.delete(`__webview.resource.${resourceId}`);
        disposeEmitter.fire();
        messageEmitter.dispose();
        disposeEmitter.dispose();
        viewStateEmitter.dispose();
        void bridge.callMain("webview.dispose", id);
      },
    };
    return panel;
  }

  function createWebviewPanel(
    viewType: string,
    initialTitle: string,
    showOptions: number | { viewColumn?: number; preserveFocus?: boolean } = 1,
    panelOptions: WebviewPanelOptions = {},
    owner = bridge.getExtensionPath?.(),
  ) {
    const id = randomUUID();
    const column = typeof showOptions === "number" ? showOptions : (showOptions.viewColumn ?? 1);
    const panel = bindWebviewPanel(id, viewType, initialTitle, panelOptions, owner, column);
    void bridge.callMain("webview.create", id, viewType, initialTitle, showOptions, panelOptions);
    return panel;
  }

  return {
    createWebviewPanel,
    registerWebviewViewProvider(
      viewId: string,
      provider: WebviewViewProvider,
      options?: { webviewOptions?: { retainContextWhenHidden?: boolean } },
    ) {
      const resolveCommand = `__webviewView.resolve.${viewId}`;
      const focusCommand = `${viewId}.focus`;
      if (bridge.commandHandlers.has(resolveCommand) || bridge.commandHandlers.has(focusCommand))
        throw new Error(`Webview view provider already registered: ${viewId}`);

      const owner = bridge.getExtensionPath?.();
      let current: { id: string; panel: ReturnType<typeof bindWebviewPanel> } | undefined;
      bridge.commandHandlers.set(resolveCommand, async (rawId, rawContext) => {
        const id = String(rawId);
        if (current?.id === id) return;
        current?.panel.dispose();
        const context = rawContext as { state?: unknown; visible?: boolean } | undefined;
        let visible = context?.visible ?? false;
        const panel = bindWebviewPanel(id, viewId, viewId, {}, owner, 1, visible);
        current = { id, panel };
        const visibility = new EventEmitter<void>();
        const cancellation = new CancellationTokenSource();
        const signal = bridge.getRequestSignal?.();
        const cancel = () => cancellation.cancel();
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
        panel.onDidChangeViewState(({ webviewPanel }) => {
          if (visible === webviewPanel.visible) return;
          visible = webviewPanel.visible;
          visibility.fire();
        });
        panel.onDidDispose(() => {
          if (current?.panel === panel) current = undefined;
          visible = false;
          cancel();
          visibility.dispose();
        });
        const view: WebviewView = {
          viewType: viewId,
          webview: panel.webview,
          get title() {
            return panel.title;
          },
          set title(value) {
            panel.title = value ?? viewId;
          },
          get visible() {
            return visible;
          },
          onDidChangeVisibility: visibility.event,
          onDidDispose: panel.onDidDispose,
          show(preserveFocus) {
            panel.reveal(undefined, preserveFocus);
          },
        };
        try {
          if (!cancellation.token.isCancellationRequested)
            await provider.resolveWebviewView(view, { state: context?.state }, cancellation.token);
        } catch (error) {
          const canceled = cancellation.token.isCancellationRequested;
          panel.dispose();
          if (!canceled) throw error;
        } finally {
          signal?.removeEventListener("abort", cancel);
          if (cancellation.token.isCancellationRequested) panel.dispose();
          cancellation.dispose();
        }
      });

      bridge.commandHandlers.set(focusCommand, () =>
        bridge.callMain("window.showWebviewView", viewId),
      );
      void bridge.callMain("commands.register", focusCommand);
      void bridge.callMain("window.registerWebviewViewProvider", viewId, options?.webviewOptions);
      return new Disposable(() => {
        bridge.commandHandlers.delete(resolveCommand);
        bridge.commandHandlers.delete(focusCommand);
        current?.panel.dispose();
        void bridge.callMain("commands.unregister", focusCommand);
        void bridge.callMain("window.unregisterWebviewViewProvider", viewId);
      });
    },
    registerWebviewPanelSerializer(
      viewType: string,
      serializer: {
        deserializeWebviewPanel(
          panel: ReturnType<typeof createWebviewPanel>,
          state: unknown,
        ): PromiseLike<void> | void;
      },
    ) {
      if (serializers.has(viewType))
        throw new Error(`Webview serializer already registered: ${viewType}`);
      const owner = bridge.getExtensionPath?.();
      serializers.set(viewType, { serializer, owner });
      const command = `__webview.restore.${viewType}`;
      bridge.commandHandlers.set(command, async (raw) => {
        const snapshot = raw as { title: string; state: unknown };
        const panel = createWebviewPanel(viewType, snapshot.title, 1, {}, owner);
        try {
          await serializer.deserializeWebviewPanel(panel, snapshot.state);
        } catch (error) {
          panel.dispose();
          throw error;
        }
      });
      return new Disposable(() => {
        serializers.delete(viewType);
        bridge.commandHandlers.delete(command);
      });
    },
  };
}
