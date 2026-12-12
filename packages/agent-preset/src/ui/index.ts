import { AgentPresetRpcContract, AgentPresetStateSyncContract } from "../contract.ts";
import type { ChatPreset } from "../types.ts";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import {
  computed,
  onScopeDispose,
  shallowRef,
  type ComputedRef,
  type WritableComputedRef,
} from "vue";

export interface SessionPresetSelection {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;
  readonly isPresetLocked: ComputedRef<boolean>;
}

export class UiAgentPresetService {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionsService);
  private readonly workspaces = optionalInject(UiWorkspaceService);
  private readonly transport = inject(TransportClient);
  private readonly presetsState = optionalInject(StateSyncClientService)?.use(
    AgentPresetStateSyncContract,
  ).presets;
  private readonly currentPresetId = shallowRef("");
  private readonly sessionCache = new Map<
    string,
    { readonly scope: Scope; readonly selection: SessionPresetSelection }
  >();

  constructor() {
    this.presets = computed(() => this.presetsState?.value ?? []);
    this.selectedPreset = computed(() => {
      const list = this.presets.value;
      return list.find((item) => item.id === this.currentPresetId.value) ?? list[0];
    });
    this.preset = computed({
      get: () => this.selectedPreset.value?.id ?? "",
      set: (next: string) => {
        this.currentPresetId.value = next;
      },
    });

    this.sessions.hooks.remove.use((id, next) => {
      this.disposeSession(id);
      next();
    });

    onScopeDispose(() => {
      for (const id of [...this.sessionCache.keys()]) {
        this.disposeSession(id);
      }
    });
  }

  forSession(sessionId: string): SessionPresetSelection {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.selection;

    const scope = this.currentScope.createChild({ id: `agent-preset:${sessionId}` });
    scope.provide(TransportClient, this.transport.childScope(sessionId));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    const rpc = scope.run(() => scope.get(RpcClientService).use(AgentPresetRpcContract));

    const session = () => this.sessions.sessions.value.find((item) => item.id === sessionId);

    const selectedPreset = computed(() => {
      const list = this.presets.value;
      const current = session();
      const workspace = current && this.workspaces?.getWorkspace(current.workspaceId);
      const savedId = current?.presetId || workspace?.defaultPresetId;
      return list.find((item) => item.id === savedId) ?? list[0];
    });

    const isPresetLocked = computed(() => {
      const current = session();
      return current !== undefined && current.draft !== true;
    });

    const preset = computed({
      get: () => selectedPreset.value?.id ?? "",
      set: (next: string) => {
        if (isPresetLocked.value) return;
        void rpc.select({ presetId: next }).catch(() => undefined);
      },
    });

    const selection: SessionPresetSelection = {
      presets: this.presets,
      selectedPreset,
      preset,
      isPresetLocked,
    };
    this.sessionCache.set(sessionId, { scope, selection });
    return selection;
  }

  private disposeSession(sessionId: string): void {
    const entry = this.sessionCache.get(sessionId);
    if (!entry) return;
    entry.scope.dispose();
    this.sessionCache.delete(sessionId);
  }
}
