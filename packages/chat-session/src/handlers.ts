import { AgentPresetRegistry, type AgentPreset } from "@harness/agent-preset";
import { ChatSession, toChatModel } from "./index.ts";
import { inject, optionalInject } from "@harness/di";
import { createKeyedQueue } from "@harness/gateway";
import { LlmService } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { StreamServerService } from "@harness/stream";
import { SessionInteractionService } from "@harness/user-interaction";
import { watch } from "reactivity";
import { ChatModelsStateSyncContract, ChatPresetsStateSyncContract, ChatRpcContract, ChatStateSyncContract, ChatStreamContract } from "./contract.ts";
import { type ChatPreset } from "./types.ts";

// Session calls reach the session scope through the transport routing set up by useSessionsHandlers.
export function useChatHandlers(): void {
  const llm = inject(LlmService);
  const presets = inject(AgentPresetRegistry);
  const catalogRevision = createModelCatalogRevision(llm);
  const models = { revision: () => catalogRevision };
  inject(StateSyncServerService).useHandlers(ChatModelsStateSyncContract, models);
  const presetRevision = createPresetCatalogRevision(presets);
  const presetSync = { revision: () => presetRevision };
  inject(StateSyncServerService).useHandlers(ChatPresetsStateSyncContract, presetSync);
  const listings = {
    listModels: () => llm.models.map(toChatModel),
    listPresets: () => [...presets.presets.values()].map(toChatPreset),
  };
  inject(RpcServerService).useHandlers(ChatRpcContract, listings);

  inject(SessionManager).useSessionSetup(() => {
    const session = inject(ChatSession);
    const interaction = optionalInject(SessionInteractionService);
    const acknowledgements = createKeyedQueue();
    const sessionModelsRevision = createRevision(() => session.models.value);
    inject(StateSyncServerService).useHandlers(ChatModelsStateSyncContract, {
      revision: () => sessionModelsRevision,
    });
    inject(StateSyncServerService).useHandlers(ChatPresetsStateSyncContract, presetSync);
    inject(StateSyncServerService).useHandlers(ChatStateSyncContract, {
      pending: () => session.pending,
      queue: () => session.queue,
      status: () => session.status,
      releasableCallIds: () => session.releasableCallIds,
    });
    inject(RpcServerService).useHandlers(ChatRpcContract, {
      ...listings,
      listModels: () => session.models.value,
      loadMessages: (input) => session.loadMessages(input),
      configure: (input) => session.configure(input),
      start: (input) => session.start(input),
      abortRun: () => void session.abort(),
      releaseTool: (input) => session.releaseTool(input.callId),
      resolveInteraction(input) {
        const { id, result } = ChatRpcContract.endpoints.resolveInteraction.input.parse(input);
        return interaction?.resolve(id, result) ?? false;
      },
      acknowledgeStatus: (_input, ctx) =>
        acknowledgements.run("", async () => {
          ctx.signal?.throwIfAborted();
          return session.acknowledgeStatus();
        }),
    });
    inject(StreamServerService).useHandlers(ChatStreamContract, {
      attachStream: (_input, ctx) => session.attach(ctx.signal),
    });
  });
}

function createRevision(source: () => unknown): SyncedValueHost<string> {
  const revision = new SyncedValueHost<string>(crypto.randomUUID());
  watch(source, () => {
    revision.value = crypto.randomUUID();
  });
  return revision;
}

function createModelCatalogRevision(llm: LlmService): SyncedValueHost<string> {
  return createRevision(() => llm.models);
}

function createPresetCatalogRevision(presets: AgentPresetRegistry): SyncedValueHost<string> {
  const revision = new SyncedValueHost<string>(crypto.randomUUID());
  watch(
    () =>
      [...presets.presets.values()].flatMap((preset) => [
        preset.id,
        preset.defaultModelId,
        preset.modes,
        preset.defaultModeId,
      ]),
    () => {
      revision.value = crypto.randomUUID();
    },
  );
  return revision;
}

function toChatPreset({
  id,
  name,
  description,
  icon,
  modelManaged,
  defaultModelId,
  modes,
  defaultModeId,
}: AgentPreset): ChatPreset {
  return { id, name, description, icon, modelManaged, defaultModelId, modes, defaultModeId };
}
