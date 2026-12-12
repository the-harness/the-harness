import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { TerminalRpcContract, TerminalStreamContract, type TerminalEvent } from "../contract.ts";
import { defineAsyncComponent, ref, shallowReactive } from "vue";
import type { TerminalLink, TerminalLinkSource } from "./links.ts";
import { createTerminalMenu } from "./menus.ts";

export type { TerminalMenuContext } from "./menus.ts";

export interface TerminalTab {
  id: string;
  title: string;
  cwd: string;
  pid: number;
  cols: number;
  rows: number;
  exited: boolean;
  exitCode: number | null;
}

export type TerminalLinkProvider = (
  terminal: TerminalTab,
  line: string,
  signal: AbortSignal,
) => Promise<readonly TerminalLink[]>;

export class UiTerminalService {
  readonly showTabs = ref(true);
  readonly narrowTabs = ref(false);
  private readonly rpc = inject(RpcClientService).use(TerminalRpcContract);
  private readonly stream = inject(StreamClientService).use(TerminalStreamContract);
  private readonly linkProviders = new Map<AbortController, TerminalLinkProvider>();

  registerLinkProvider(provider: TerminalLinkProvider): () => void {
    const controller = new AbortController();
    this.linkProviders.set(controller, provider);
    return () => {
      this.linkProviders.delete(controller);
      controller.abort();
    };
  }

  readonly provideLinks: TerminalLinkSource = async (id, line, signal) => {
    const terminal = this.terminals.find((item) => item.id === id);
    if (!terminal || signal.aborted) return [];
    const links = await Promise.all(
      [...this.linkProviders].map(async ([controller, provide]) => {
        const request = AbortSignal.any([signal, controller.signal]);
        try {
          const result = await provide(terminal, line, request);
          if (request.aborted) return [];
          return result.map((link) => ({
            ...link,
            activate: () => {
              if (!request.aborted && this.terminals.some((item) => item.id === id)) link.activate();
            },
          }));
        } catch {
          return [];
        }
      }),
    );
    return links.flat();
  };

  readonly menu = createTerminalMenu(this);
  private defaultCreation: Promise<void> | undefined;
  private readonly exitListeners = new Set<(event: { id: string; exitCode?: number }) => void>();
  readonly onDidExit = (listener: (event: { id: string; exitCode?: number }) => void) => {
    this.exitListeners.add(listener);
    return {
      dispose: () => {
        this.exitListeners.delete(listener);
      },
    };
  };
  observe(
    id: string,
    listener: {
      onData(data: string): void;
      onExit(exitCode?: number): void;
      onClose?(): void;
      onStateChange?(state: { isInteractedWith: boolean }): void;
      onError?(error: Error): void;
    },
  ): { dispose(): void } {
    const controller = new AbortController();
    void (async () => {
      let ended = false;
      try {
        for await (const event of this.events(id, controller.signal)) {
          if (event.type === "state") listener.onStateChange?.(event.state);
          if (event.type === "snapshot") {
            listener.onStateChange?.({ isInteractedWith: event.info.isInteractedWith });
          }
          if ((event.type === "snapshot" || event.type === "data") && event.data) {
            listener.onData(event.data);
          }
          if (event.type === "missing") {
            listener.onError?.(new Error("Terminal not found: " + id));
          }
          if (ended) continue;
          if (event.type === "removed") {
            ended = true;
            listener.onClose?.();
          } else if (event.type === "exit" || (event.type === "snapshot" && event.info.exited)) {
            ended = true;
            const code = event.type === "exit" ? event.exitCode : (event.info.exitCode ?? undefined);
            if (code !== undefined) this.markExited(id, code);
            listener.onExit(code);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
          listener.onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      }
    })();
    return { dispose: () => controller.abort() };
  }

  events(id: string, signal?: AbortSignal): AsyncIterable<TerminalEvent> {
    return this.stream.events({ id }, signal);
  }

  readonly terminals: TerminalTab[] = shallowReactive([]);
  readonly activeId = ref<string | null>(null);
  readonly loading = ref(false);
  readonly error = ref<string | null>(null);
  private refreshRevision = 0;
  private inventoryRevision = 0;

  async refresh(): Promise<void> {
    const refreshRevision = ++this.refreshRevision;
    this.loading.value = true;
    try {
      while (true) {
        const inventoryRevision = this.inventoryRevision;
        const list = await this.rpc.list();
        if (refreshRevision !== this.refreshRevision) return;
        if (inventoryRevision !== this.inventoryRevision) continue;
        this.error.value = null;
        this.terminals.splice(0, this.terminals.length, ...list);
        if (this.activeId.value && !list.some((item) => item.id === this.activeId.value)) {
          this.activeId.value = list[0]?.id ?? null;
        } else if (!this.activeId.value && list.length > 0) {
          this.activeId.value = list[0]!.id;
        }
        return;
      }
    } catch (error) {
      if (refreshRevision === this.refreshRevision) {
        this.error.value = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (refreshRevision === this.refreshRevision) this.loading.value = false;
    }
  }

  async create(options?: {
    cwd?: string;
    env?: Record<string, string | null>;
    strictEnv?: boolean;
    shell?: string;
    args?: string[];
    cols?: number;
    rows?: number;
    title?: string;
  }): Promise<TerminalTab | null> {
    this.error.value = null;
    try {
      const created = await this.rpc.create(options ?? {});
      this.inventoryRevision += 1;
      const existing = this.terminals.find((item) => item.id === created.id);
      if (!existing) {
        this.terminals.push(created);
      }
      this.activeId.value = created.id;
      return existing ?? created;
    } catch (error) {
      this.error.value = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  async kill(id: string): Promise<void> {
    await this.rpc.kill({ id });
    this.inventoryRevision += 1;
    const wasRunning = this.terminals.some((item) => item.id === id && !item.exited);
    const idx = this.terminals.findIndex((item) => item.id === id);
    if (idx !== -1) {
      this.terminals.splice(idx, 1);
    }
    if (this.activeId.value === id) {
      this.activeId.value =
        this.terminals[Math.max(0, idx - 1)]?.id ?? this.terminals[0]?.id ?? null;
    }
    if (wasRunning) for (const listener of this.exitListeners) listener({ id });
  }

  select(id: string): void {
    if (this.terminals.some((item) => item.id === id)) {
      this.activeId.value = id;
    }
  }

  ensureDefaultTerminal(): Promise<void> {
    if (this.defaultCreation) return this.defaultCreation;
    if (this.terminals.length > 0) return Promise.resolve();

    this.defaultCreation = Promise.resolve()
      .then(async () => {
        if (this.terminals.length === 0) await this.create();
      })
      .finally(() => {
        this.defaultCreation = undefined;
      });
    return this.defaultCreation;
  }

  async write(id: string, data: string): Promise<void> {
    if (!(await this.rpc.write({ id, data }))) {
      throw new Error("Terminal is not running: " + id);
    }
  }

  resize(id: string, cols: number, rows: number): Promise<void> {
    return this.rpc.resize({ id, cols, rows });
  }

  markExited(id: string, exitCode: number): void {
    const index = this.terminals.findIndex((item) => item.id === id);
    const target = this.terminals[index];
    if (!target || target.exited) return;
    this.inventoryRevision += 1;
    this.terminals[index] = { ...target, exited: true, exitCode };
    for (const listener of this.exitListeners) listener({ id, exitCode });
  }
}

export type { TerminalLink, TerminalLinkSource } from "./links.ts";
export const TerminalInstance = defineAsyncComponent(
  () => import("./components/TerminalInstance.vue"),
);
export const TerminalPanel = defineAsyncComponent(() => import("./components/TerminalPanel.vue"));
