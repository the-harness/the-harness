import { AgentPresetRpcContract, AgentPresetStateSyncContract } from "../contract.ts";
import {
  sessionPresetField,
  toChatPreset,
  type AgentPresetId,
  type ChatPreset,
} from "../types.ts";
import { brand } from "@harness/brand";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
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
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly workspaces = optionalInject(UiWorkspaceManagerService);
  private readonly transport = inject(TransportClient);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly presetsState = this.stateSync?.use(AgentPresetStateSyncContract).presets;
  private readonly currentPresetId = shallowRef("");
  private readonly sessionCache = new Map<
    SessionId,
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

  forSession(sessionId: SessionId): SessionPresetSelection {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.selection;

    const scope = this.currentScope.createChild({ id: `agent-preset:${sessionId}` });
    scope.provide(TransportClient, this.transport.childScope(sessionId));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    if (this.stateSync !== undefined) {
      scope.provide(StateSyncClientService, createDescriptor(StateSyncClientService));
    }
    const { rpc, sessionPresetsState } = scope.run(() => ({
      rpc: scope.get(RpcClientService).use(AgentPresetRpcContract),
      sessionPresetsState: optionalInject(StateSyncClientService)?.use(
        AgentPresetStateSyncContract,
      ).presets,
    }));

    const session = () => this.sessions.sessions.value.find((item) => item.id === sessionId);

    const selectedPreset = computed(() => {
      const current = session();
      const digest = current ? this.digests.get(sessionId) : undefined;
      const saved = digest?.get(sessionPresetField);
      if (saved !== undefined) {
        const sessionList = sessionPresetsState?.synced ? sessionPresetsState.value : undefined;
        return (
          sessionList?.find((item) => item.id === saved.id) ??
          this.presets.value.find((item) => item.id === saved.id) ??
          toChatPreset(saved)
        );
      }
      const list = this.presets.value;
      const workspace = current && this.workspaces?.getWorkspace(this.digests.workspaceId(sessionId));
      const defaultId = workspace?.defaultPresetId;
      return list.find((item) => item.id === defaultId) ?? list[0];
    });

    const isPresetLocked = computed(() => {
      const current = session();
      return current !== undefined && current.draft !== true;
    });

    const preset = computed({
      get: () => selectedPreset.value?.id ?? "",
      set: (next: string) => {
        if (isPresetLocked.value) return;
        void rpc.select({ presetId: brand<AgentPresetId>(next) }).catch(() => undefined);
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

  private disposeSession(sessionId: SessionId): void {
    const entry = this.sessionCache.get(sessionId);
    if (!entry) return;
    entry.scope.dispose();
    this.sessionCache.delete(sessionId);
  }
}
