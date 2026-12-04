import { ChatPresetsStateSyncContract, ChatRpcContract } from "@harness/chat-session/contract";
import type { ChatPreset } from "@harness/chat-session/types";
import { createDescriptor, CurrentScope, inject, optionalInject, type Scope } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { scopedTransport, Transport } from "@harness/transport";
import { UiSessionsService } from "@harness/ui-sessions";
import { CrossTabSync, UiStorageService } from "@harness/ui-storage";
import { UiWorkspaceService } from "@harness/ui-workspace";
import {
  computed,
  onScopeDispose,
  type ComputedRef,
  type ShallowRef,
  shallowRef,
  watch,
  type WritableComputedRef,
} from "vue";
import { z } from "zod";

export interface SessionPresetSelection {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;
  readonly isPresetLocked: ComputedRef<boolean>;
  refreshPresets(): Promise<void>;
}

export class UiAgentPresetService {
  readonly presets: ComputedRef<readonly ChatPreset[]>;
  readonly selectedPreset: ComputedRef<ChatPreset | undefined>;
  readonly preset: WritableComputedRef<string>;

  private readonly currentScope = inject(CurrentScope);
  private readonly sessions = inject(UiSessionsService);
  private readonly workspaces = optionalInject(UiWorkspaceService);
  private readonly storage = inject(UiStorageService);
  private readonly transport = inject(Transport);
  private readonly presetRevision = optionalInject(StateSyncClientService)?.use(
    ChatPresetsStateSyncContract,
  ).revision;
  private readonly chatRpc = inject(RpcClientService).use(ChatRpcContract);
  private readonly presetList: ShallowRef<readonly ChatPreset[]> = shallowRef([]);
  private presetRequest = 0;
  private readonly sessionCache = new Map<
    string,
    { readonly scope: Scope; readonly selection: SessionPresetSelection }
  >();
  private readonly prefs = this.storage.use(
    "core:ui-chat:prefs",
    {
      preset: z.string().default(""),
    },
    new CrossTabSync(),
  );

  constructor() {
    this.presets = computed(() => this.presetList.value);
    watch(() => this.presetRevision?.value, () => void this.refreshPresets());
    this.selectedPreset = computed(() => {
      const list = this.presets.value;
      return list.find((item) => item.id === this.prefs.preset) ?? list[0];
    });
    this.preset = computed({
      get: () => this.selectedPreset.value?.id ?? "",
      set: (next: string) => {
        this.prefs.preset = next;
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

    void this.refreshPresets();
  }

  async refreshPresets(): Promise<void> {
    if (this.chatRpc === undefined) return;
    const request = ++this.presetRequest;
    try {
      const presets = [...(await this.chatRpc.listPresets())];
      if (request === this.presetRequest) this.presetList.value = presets;
    } catch {
      // Missing presets fall back to server default.
    }
  }

  forSession(sessionId: string): SessionPresetSelection {
    const cached = this.sessionCache.get(sessionId);
    if (cached) return cached.selection;

    const scope = this.currentScope.createChild({ id: `agent-preset:${sessionId}` });
    scope.provide(Transport, scopedTransport(sessionId, this.transport));
    scope.provide(RpcClientService, createDescriptor(RpcClientService));
    const rpc = scope.run(() => scope.get(RpcClientService).use(ChatRpcContract));

    const session = () => this.sessions.sessions.value.find((item) => item.id === sessionId);

    const selectedPreset = computed(() => {
      const list = this.presets.value;
      const current = session();
      const workspace = current && this.workspaces?.getWorkspace(current.workspaceId);
      const savedId = current?.presetId || workspace?.defaultPresetId || this.prefs.preset;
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
        this.prefs.preset = next;
        void rpc.configure({ presetId: next }).catch(() => undefined);
      },
    });

    const selection: SessionPresetSelection = {
      presets: this.presets,
      selectedPreset,
      preset,
      isPresetLocked,
      refreshPresets: () => this.refreshPresets(),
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
