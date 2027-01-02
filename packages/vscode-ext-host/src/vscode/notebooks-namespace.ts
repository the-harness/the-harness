import { Disposable, EventEmitter } from "./types.ts";

export function createNotebooksNamespace() {
  return {
    createNotebookController(
      id: string,
      notebookType: string,
      label: string,
      handler?: (...args: unknown[]) => unknown,
    ) {
      const selected = new EventEmitter<{ notebook: unknown; selected: boolean }>();
      let executionOrder = 0;
      return {
        id,
        notebookType,
        label,
        description: undefined as string | undefined,
        detail: undefined as string | undefined,
        supportedLanguages: undefined as string[] | undefined,
        supportsExecutionOrder: false,
        executeHandler: handler ?? (() => undefined),
        interruptHandler: undefined as ((notebook: unknown) => unknown) | undefined,
        onDidChangeSelectedNotebooks: selected.event,
        updateNotebookAffinity() {},
        createNotebookCellExecution(cell: unknown) {
          const token = {
            isCancellationRequested: false,
            onCancellationRequested: () => new Disposable(() => {}),
          };
          return {
            cell,
            token,
            executionOrder: ++executionOrder,
            start() {},
            end() {},
            clearOutput: async () => {},
            replaceOutput: async () => {},
            appendOutput: async () => {},
            replaceOutputItems: async () => {},
            appendOutputItems: async () => {},
          };
        },
        dispose() {
          selected.dispose();
        },
      };
    },
    registerNotebookCellStatusBarItemProvider(_notebookType: string, _provider: unknown) {
      return new Disposable(() => {});
    },
    createRendererMessaging(_rendererId: string) {
      const messages = new EventEmitter<{ editor: unknown; message: unknown }>();
      return {
        onDidReceiveMessage: messages.event,
        async postMessage(_message: unknown, _editor?: unknown): Promise<boolean> {
          return false;
        },
      };
    },
  };
}
