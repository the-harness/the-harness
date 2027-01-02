import { DEFAULT_AGENT_PRESET_ID, DefaultAgentPresetField } from "../config.ts";
import {
  AgentPresetRpcContract,
  AgentPresetSessionStateSyncContract,
  AgentPresetStateSyncContract,
} from "../contract.ts";
import { sessionPresetField, toChatPreset, type AgentPresetId, type ChatPreset } from "../types.ts";
import { brand } from "@harness/brand";
import { UiConfigStoreService } from "@harness/config/ui";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionDraftService } from "@harness/session-draft/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import {
  computed,
  getCurrentScope,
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
  readonly defaultPreset: WritableComputedRef<string>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly drafts = optionalInject(UiSessionDraftService);
  private readonly workspaces = optionalInject(UiWorkspaceManagerService);
  private readonly transport = inject(TransportClient);
  private readonly stateSync = optionalInject(StateSyncClientService);
  private readonly presetsState = this.stateSync?.use(AgentPresetStateSyncContract).presets;
  private readonly uiBucket = getCurrentScope()?.active
    ? optionalInject(UiConfigStoreService)?.useBucket("ui")
    : undefined;
  private readonly currentPresetId = shallowRef("");
  private readonly sessionCache = new Map<
    SessionId,
    { readonly scope: Scope; readonly selection: SessionPresetSelection }
  >();

  constructor() {
    this.presets = computed(() => this.presetsState?.value ?? []);
    this.defaultPreset = computed({
      get: () => {
        const configured = this.uiBucket?.get(DefaultAgentPresetField.name);
        const targetId = typeof configured === "string" ? configured : DEFAULT_AGENT_PRESET_ID;
        const list = this.presets.value;
        if (list.length === 0) return targetId;
        return (
          list.find((item) => item.id === targetId)?.id ??
          list.find((item) => item.id === DEFAULT_AGENT_PRESET_ID)?.id ??
          list[0]?.id ??
          ""
        );
      },
      set: (next: string) => {
        const trimmed = next.trim();
        if (!trimmed) {
          this.uiBucket?.delete(DefaultAgentPresetField.name);
          return;
        }
        this.uiBucket?.set(DefaultAgentPresetField.name, brand<AgentPresetId>(trimmed));
      },
    });
    this.selectedPreset = computed(() => {
      const list = this.presets.value;
      const targetId = this.currentPresetId.value || this.defaultPreset.value;
      return (
        list.find((item) => item.id === targetId) ??
        list.find((item) => item.id === DEFAULT_AGENT_PRESET_ID) ??
        list[0]
      );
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
    const { rpc, sessionSelectedPresetState } = scope.run(() => ({
      rpc: scope.get(RpcClientService).use(AgentPresetRpcContract),
      sessionSelectedPresetState: optionalInject(StateSyncClientService)?.use(
        AgentPresetSessionStateSyncContract,
      ).selectedPreset,
    }));

    const selectedPreset = computed(() => {
      if (sessionSelectedPresetState?.synced) {
        return sessionSelectedPresetState.value ?? undefined;
      }
      const digest = this.digests.get(sessionId);
      const saved = digest.get(sessionPresetField);
      if (saved !== undefined && saved.id !== undefined) {
        return this.presets.value.find((item) => item.id === saved.id) ?? toChatPreset(saved);
      }
      const list = this.presets.value;
      const workspace = this.workspaces?.getWorkspace(this.digests.workspaceId(sessionId));
      const defaultId = workspace?.defaultPresetId;
      if (defaultId !== undefined) {
        return list.find((item) => item.id === defaultId) ?? list[0];
      }
      const targetId = this.defaultPreset.value;
      return (
        list.find((item) => item.id === targetId) ??
        list.find((item) => item.id === DEFAULT_AGENT_PRESET_ID) ??
        list[0]
      );
    });

    const isPresetLocked = computed(() => this.drafts?.isDraft(sessionId) !== true);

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
