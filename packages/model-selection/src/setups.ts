import { AgentPresetRegistry, sessionPresetIdField, type AgentPresetId } from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import type { ModelId } from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ExtensibleFields } from "@harness/variants";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, watch } from "reactivity";
import { ModelSelectionRpcContract, ModelSelectionStateSyncContract } from "./contract.ts";
import {
  ModelSelectionService,
  ReasoningCapabilityField,
  ReasoningField,
  sessionModelIdField,
  SessionModelOptionsField,
  toChatModel,
} from "./index.ts";

export const useModelSelectionRootStateSyncHandlers = defineSetup(() => {
  const llm = inject(ModelProviderManager);
  const models = new SyncedValueHost(computed(() => llm.models.map(toChatModel)));
  inject(StateSyncServerService).useHandlers(ModelSelectionStateSyncContract, {
    models: () => models,
  });
});

export const useModelSelectionSessionStateSyncHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const selection = inject(ModelSelectionService);
    const models = new SyncedValueHost(computed(() => selection.models.map(toChatModel)));
    inject(StateSyncServerService).useHandlers(ModelSelectionStateSyncContract, {
      models: () => {
        selection.ensureModels();
        return models;
      },
    });
    next();
  });
});

export const useModelSelectionSessionSync = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const selection = inject(ModelSelectionService);
    const digest = inject(SessionDigestService);
    const presets = optionalInject(AgentPresetRegistry);
    const workspaces = optionalInject(WorkspaceCatalog);

    const defaultPresetId = (): AgentPresetId | undefined => {
      const workspaceId = digest.get(sessionWorkspaceIdField);
      if (workspaceId !== undefined && !workspaces?.resolveBinding(workspaceId)) return undefined;
      const workspacePresetId = workspaces?.resolveBinding(workspaceId)?.defaultPresetId;
      return workspacePresetId !== undefined
        ? brand<AgentPresetId>(workspacePresetId)
        : presets?.defaultId.value;
    };

    const defaultModelId = (): ModelId | undefined => {
      const presetId = digest.get(sessionPresetIdField) ?? defaultPresetId();
      const rawModelId = presetId ? presets?.presets.get(presetId)?.defaultModelId : undefined;
      return rawModelId !== undefined ? brand<ModelId>(rawModelId) : undefined;
    };

    watch(
      () => digest.get(sessionPresetIdField) ?? defaultPresetId(),
      (nextPreset, prevPreset) => {
        if (nextPreset !== prevPreset) digest.delete(sessionModelIdField);
      },
      { flush: "sync" },
    );

    watch(
      [
        () => digest.get(sessionModelIdField),
        () => digest.get(SessionModelOptionsField),
        () => selection.models,
        defaultModelId,
      ],
      () => {
        const targetId = digest.get(sessionModelIdField) ?? defaultModelId();
        const model =
          (targetId ? selection.models.find((item) => item.id === targetId) : undefined) ??
          selection.models[0];
        if (!model) {
          selection.select(null);
          return;
        }
        selection.select(model.id);
        const modelOptions = selection.modelScope?.getOptional(ExtensibleFields);
        if (modelOptions === undefined) return;
        const reasoning = digest.get(SessionModelOptionsField)?.[model.id]?.reasoning;
        const cap = model.get(ReasoningCapabilityField);
        const supported =
          (cap?.supported === true && typeof reasoning === "boolean") ||
          (Array.isArray(cap?.supported) &&
            typeof reasoning === "string" &&
            cap.supported.includes(reasoning));
        if (supported) modelOptions.set(ReasoningField, reasoning);
        else modelOptions.delete(ReasoningField);
      },
      { immediate: true, flush: "sync" },
    );
    next();
  });
});

export const useModelSelectionSessionRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    const selection = inject(ModelSelectionService);
    const digest = inject(SessionDigestService);
    inject(RpcServerService).useHandlers(ModelSelectionRpcContract, {
      configure: (input) => {
        if (input.modelId === null) {
          digest.delete(sessionModelIdField);
        } else if (input.modelId !== undefined) {
          digest.set(sessionModelIdField, input.modelId);
        }
        const modelId = digest.get(sessionModelIdField) ?? selection.model?.id;
        if (modelId && input.options !== undefined) {
          const allOptions = { ...digest.get(SessionModelOptionsField) };
          const modelMap = { ...allOptions[modelId] };
          for (const [key, value] of Object.entries(input.options)) {
            if (value === null) delete modelMap[key];
            else modelMap[key] = value;
          }
          if (Object.keys(modelMap).length > 0) {
            allOptions[modelId] = modelMap;
          } else {
            delete allOptions[modelId];
          }
          if (Object.keys(allOptions).length > 0) {
            digest.set(SessionModelOptionsField, allOptions);
          } else {
            digest.delete(SessionModelOptionsField);
          }
        }
      },
    });
    next();
  });
});
