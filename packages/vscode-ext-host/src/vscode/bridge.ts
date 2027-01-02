import { CancellationTokenSource, type CancellationToken, type Uri } from "@harness/vscode-types";

export interface ExtHostBridge {
  callMain(method: string, ...args: unknown[]): Promise<unknown>;
  notifyMain?(method: string, ...args: unknown[]): void;
  scheduleNotifyFlush?(flush: () => void): void;
  getRequestSignal?(): AbortSignal | undefined;
  releaseDroppedResponse?(command: string, listId: number): void;
  getWorkspaceRoots(): readonly Uri[];
  getExtensionPath?(): string | undefined;
  getExtensionId?(): string | undefined;
  getTreeViewTitle?(viewId: string): string | undefined;
  getTerminalEnvironment?(
    env?: Record<string, string | null>,
    cwd?: string,
  ): Record<string, string | null>;
  activateExtension?(extensionId: string): Promise<unknown>;
  activateByEvent?(event: string): Promise<void>;
  readonly commandHandlers: Map<string, (...args: unknown[]) => unknown>;
}

export function notifyMain(bridge: ExtHostBridge, method: string, ...args: unknown[]): void {
  if (bridge.notifyMain) bridge.notifyMain(method, ...args);
  else void bridge.callMain(method, ...args);
}

export function scheduleNotifyFlush(bridge: ExtHostBridge, flush: () => void): void {
  if (bridge.scheduleNotifyFlush) bridge.scheduleNotifyFlush(flush);
  else queueMicrotask(flush);
}

export async function withRequestCancellation<T>(
  bridge: ExtHostBridge,
  run: (token: CancellationToken) => Promise<T>,
): Promise<T> {
  const source = new CancellationTokenSource();
  const signal = bridge.getRequestSignal?.();
  const cancel = () => source.cancel();
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await run(source.token);
  } finally {
    signal?.removeEventListener("abort", cancel);
    source.dispose();
  }
}
