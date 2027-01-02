import { onScopeDispose } from "reactivity";
import { inject, optionalInject } from "@harness/di";
import { UiGatewayService } from "@harness/gateway/ui";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { UiWorkspaceManagerService, workspaceFolders } from "@harness/ui-workspace";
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
  private disposed = false;
  private readonly lifetime = new AbortController();
  private selectionRevision = 0;

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      this.loading.value = false;
      this.lifetime.abort();
      for (const controller of this.linkProviders.keys()) controller.abort();
    });
  }

  readonly showTabs = ref(true);
  readonly narrowTabs = ref(false);
  private readonly rpc = inject(RpcClientService).use(TerminalRpcContract);
  private readonly stream = inject(StreamClientService).use(TerminalStreamContract);
  private readonly workspaces = optionalInject(UiWorkspaceManagerService);
  private readonly gateway = optionalInject(UiGatewayService);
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
    if (this.disposed || !terminal || signal.aborted) return [];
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
          if (this.disposed || controller.signal.aborted) return;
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
        if (!this.disposed && !controller.signal.aborted && !(error instanceof DOMException && error.name === "AbortError")) {
          listener.onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      }
    })();
    return { dispose: () => controller.abort() };
  }

  events(id: string, signal?: AbortSignal): AsyncIterable<TerminalEvent> {
    if (this.disposed) return { async *[Symbol.asyncIterator]() {} };
    const combined = signal ? AbortSignal.any([this.lifetime.signal, signal]) : this.lifetime.signal;
    return this.stream.events({ id }, combined);
  }

  readonly terminals: TerminalTab[] = shallowReactive([]);
  readonly activeId = ref<string | null>(null);
  readonly loading = ref(false);
  readonly error = ref<string | null>(null);
  private refreshRevision = 0;
  private inventoryRevision = 0;

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const refreshRevision = ++this.refreshRevision;
    this.loading.value = true;
    try {
      while (true) {
        const inventoryRevision = this.inventoryRevision;
        const list = await this.rpc.list(undefined, this.lifetime.signal);
        if (this.disposed || refreshRevision !== this.refreshRevision) return;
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
      if (!this.disposed && refreshRevision === this.refreshRevision) {
        this.error.value = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (!this.disposed && refreshRevision === this.refreshRevision) this.loading.value = false;
    }
  }

  private defaultCwd(): string | undefined {
    const workspaces = this.workspaces;
    if (!workspaces) return undefined;
    const active = workspaces.currentWorkspace.value;
    if (active && workspaces.getRemoteInfo(active.id)) return undefined;
    const defaultHarnessId = this.gateway?.defaultHarnessId.value;
    const root = workspaces.activeRoots.value.find((candidate) => {
      if (candidate.executorId !== undefined) return false;
      if (defaultHarnessId && candidate.harnessId !== defaultHarnessId) return false;
      const owner = workspaces.workspaces.value.find((ws) =>
        workspaceFolders(ws).some((folder) => folder.equals(candidate)),
      );
      return !(owner && workspaces.getRemoteInfo(owner.id));
    });
    return root?.path;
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
    const cwd = options?.cwd ?? this.defaultCwd();
    return this.createTerminal(() => this.rpc.create({ ...options, ...(cwd ? { cwd } : {}) }));
  }

  private async createTerminal(request: () => Promise<TerminalTab>, explicit = true): Promise<TerminalTab | null> {
    if (this.disposed) return null;
    const selectionRevision = explicit ? ++this.selectionRevision : this.selectionRevision;
    this.error.value = null;
    try {
      const created = await request();
      if (this.disposed) return null;
      this.inventoryRevision += 1;
      const existing = this.terminals.find((item) => item.id === created.id);
      if (!existing) {
        this.terminals.push(created);
      }
      if (selectionRevision === this.selectionRevision && (explicit || !this.activeId.value)) {
        this.activeId.value = created.id;
      }
      return existing ?? created;
    } catch (error) {
      if (this.disposed) return null;
      this.error.value = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  async kill(id: string): Promise<void> {
    if (this.disposed) return;
    await this.rpc.kill({ id });
    if (this.disposed) return;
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
    if (this.disposed) return;
    this.selectionRevision += 1;
    if (this.terminals.some((item) => item.id === id)) {
      this.activeId.value = id;
    }
  }

  ensureDefaultTerminal(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.defaultCreation) return this.defaultCreation;
    if (this.terminals.length > 0) return Promise.resolve();

    const cwd = this.defaultCwd();
    this.defaultCreation = this.createTerminal(
      () => this.rpc.ensureDefault(cwd ? { cwd } : undefined, this.lifetime.signal),
      false,
    )
      .then(() => undefined)
      .finally(() => {
        this.defaultCreation = undefined;
      });
    return this.defaultCreation;
  }

  async write(id: string, data: string): Promise<void> {
    if (this.disposed) return;
    if (!(await this.rpc.write({ id, data }))) {
      throw new Error("Terminal is not running: " + id);
    }
  }

  resize(id: string, cols: number, rows: number): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.rpc.resize({ id, cols, rows });
  }

  markExited(id: string, exitCode: number): void {
    if (this.disposed) return;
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
