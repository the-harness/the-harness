import { useAccessGuard } from "@harness/access";
import { AgentLoop } from "@harness/agent-loop";
import {
  AgentPresetRegistry,
  sessionPresetField,
  type AgentPresetId,
} from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { ConfigStoreService } from "@harness/config";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import type { ModelId } from "@harness/model";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager } from "@harness/session-manager";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ExtensibleFields } from "@harness/variants";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { computed, watch } from "reactivity";
import { ModelSelectionRpcContract, ModelSelectionStateSyncContract } from "./contract.ts";
import {
  DefaultModelOptionsField,
  ModelSelectionService,
  ReasoningCapabilityField,
  ReasoningField,
  RecentModelsService,
  sessionModelIdField,
  SessionModelOptionsField,
  sortModelsByRecent,
  toChatModel,
  type ModelOptionValue,
} from "./index.ts";

export const useModelSelectionRootStateSyncHandlers = defineSetup(() => {
  const llm = inject(ModelProviderManager);
  const recent = optionalInject(RecentModelsService);
  const models = new SyncedValueHost(
    computed(() => sortModelsByRecent(llm.models.map(toChatModel), recent?.models.value)),
  );
  useAccessGuard(ModelSelectionStateSyncContract.endpoints.models.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(ModelSelectionStateSyncContract, {
    models: () => models,
  });
});

export const useModelSelectionSessionStateSyncHandlers = defineSetup(() => {
  const recent = optionalInject(RecentModelsService);
  inject(SessionManager).hooks.setup.use(({ scope }, next) => {
    useSetup(() => {
      useAccessGuard(ModelSelectionStateSyncContract.endpoints.models.readRoute, (a) =>
        a.can(SessionReadCapability.create()),
      );
      inject(StateSyncServerService).useHandlers(ModelSelectionStateSyncContract, {
        models: () => {
          const selection = scope.getOptional(ModelSelectionService);
          if (!selection) return [];
          selection.ensureModels();
          return sortModelsByRecent(selection.models.map(toChatModel), recent?.models.value);
        },
      });
    });
    next();
  });
});

export const useModelSelectionSessionSync = defineSetup(() => {
  const presets = optionalInject(AgentPresetRegistry);
  const workspaces = optionalInject(WorkspaceCatalog);

  inject(SessionManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const digest = inject(SessionDigestService);

      const defaultPresetId = (): AgentPresetId | undefined => {
        const workspaceId = digest.get(sessionWorkspaceIdField);
        if (workspaceId !== undefined && !workspaces?.resolveBinding(workspaceId)) return undefined;
        const workspacePresetId = workspaces?.resolveBinding(workspaceId)?.defaultPresetId;
        return workspacePresetId !== undefined
          ? brand<AgentPresetId>(workspacePresetId)
          : presets?.defaultId.value;
      };

      watch(
        () => digest.get(sessionPresetField)?.id ?? defaultPresetId(),
        (nextPreset, prevPreset) => {
          if (nextPreset !== prevPreset) digest.delete(sessionModelIdField);
        },
        { flush: "sync" },
      );
    });

    useSetup(() => {
      const digest = inject(SessionDigestService);
      const selection = inject(ModelSelectionService);
      const loop = optionalInject(AgentLoop);
      const configStore = optionalInject(ConfigStoreService);
      watch(
        [
          () => loop?.isRunning.value || loop?.shouldSend(),
          () => digest.get(sessionModelIdField),
          () => digest.get(SessionModelOptionsField),
          () => configStore?.bucket("user").get(DefaultModelOptionsField.name),
          () => selection.models,
        ],
        ([busy]) => {
          // Keep the same model through follow-up steps until the loop yields to queued input.
          if (busy && selection.current !== null) return;
          const targetId = digest.get(sessionModelIdField);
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
          const saved = digest.get(SessionModelOptionsField)?.reasoning;
          const globalMap = configStore?.bucket("user").get(DefaultModelOptionsField.name) as
            | Readonly<Record<string, Readonly<Record<string, ModelOptionValue>>>>
            | undefined;
          const cap = model.get(ReasoningCapabilityField);
          const isSupported = (value: unknown): value is boolean | string =>
            (cap?.supported === true && typeof value === "boolean") ||
            (Array.isArray(cap?.supported) &&
              typeof value === "string" &&
              cap.supported.includes(value));
          const reasoning = [saved, globalMap?.[model.id]?.reasoning, cap?.default].find(
            isSupported,
          );
          if (reasoning !== undefined) modelOptions.set(ReasoningField, reasoning);
          else modelOptions.delete(ReasoningField);
        },
        { immediate: true, flush: "sync" },
      );
    });
    next();
  });
});

export const useModelSelectionSessionRpcHandlers = defineSetup(() => {
  inject(SessionManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      const selection = inject(ModelSelectionService);
      const digest = inject(SessionDigestService);
      useAccessGuard(ModelSelectionRpcContract.endpoints.configure.route, (a) =>
        a.can(SessionControlCapability.create()),
      );
      inject(RpcServerService).useHandlers(ModelSelectionRpcContract, {
        configure: (input) => {
          const prevModelId = digest.get(sessionModelIdField);
          if (input.modelId === null) {
            digest.delete(sessionModelIdField);
            digest.delete(SessionModelOptionsField);
          } else if (input.modelId !== undefined) {
            digest.set(sessionModelIdField, input.modelId);
            if (prevModelId !== input.modelId && input.options === undefined) {
              digest.delete(SessionModelOptionsField);
            }
          }
          const modelId = digest.get(sessionModelIdField) ?? selection.model?.id;
          if (modelId && input.options !== undefined) {
            const nextOptions = { ...digest.get(SessionModelOptionsField) };
            for (const [key, value] of Object.entries(input.options)) {
              if (value === null) delete nextOptions[key];
              else nextOptions[key] = value;
            }
            if (Object.keys(nextOptions).length > 0) {
              digest.set(SessionModelOptionsField, nextOptions);
            } else {
              digest.delete(SessionModelOptionsField);
            }
          }
        },
      });
    });
    next();
  });
});

export const useModelSelectionRecentUsageHook = defineSetup(() => {
  const selection = inject(ModelSelectionService);
  const digest = optionalInject(SessionDigestService);
  inject(AgentLoop).hooks.prepareMessages.use((history, next) => {
    selection.markUsed();
    const reasoning = selection.modelScope?.getOptional(ExtensibleFields)?.get(ReasoningField);
    if (digest && reasoning !== undefined) {
      const currentOptions = digest.get(SessionModelOptionsField);
      if (currentOptions?.reasoning === undefined) {
        digest.set(SessionModelOptionsField, {
          ...currentOptions,
          reasoning,
        });
      }
    }
    return next(history);
  });
});
