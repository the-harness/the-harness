import { useAccessGuard } from "@harness/access";
import { AgentLoop, AgentLoopUsageSource } from "@harness/agent-loop";
import { ChatQueueService } from "@harness/chat-queue";
import { ConfigStoreService } from "@harness/config";
import { defineSetup, inject, optionalInject, useSetup } from "@harness/di";
import { ModelProviderManager } from "@harness/model-provider";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { SessionRuntimeManager } from "@harness/session-runtime";
import {
  SessionControlCapability,
  SessionReadCapability,
} from "@harness/session-manager/access";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { ExtensibleFields } from "@harness/variants";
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
import { formatMissingModelError } from "./types.ts";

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
  inject(SessionRuntimeManager).hooks.setup.use(({ scope }, next) => {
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
  const configStore = optionalInject(ConfigStoreService);
  const recent = optionalInject(RecentModelsService);
  const digest = inject(SessionDigestService);
  const selection = inject(ModelSelectionService);
  const loop = optionalInject(AgentLoop);
  watch(
    [
      () => loop?.isRunning.value || loop?.shouldSend(),
      () => digest.get(sessionModelIdField),
      () => digest.get(SessionModelOptionsField),
      () => configStore?.bucket("ui").get(DefaultModelOptionsField.name),
      () => recent?.models.value,
      () => selection.models,
    ],
    ([busy]) => {
      // Keep the same model through follow-up steps until the loop yields to queued input.
      if (busy && selection.current !== null) return;
      const targetId = digest.get(sessionModelIdField);
      const model =
        (targetId ? selection.models.find((item) => item.id === targetId) : undefined) ??
        sortModelsByRecent(selection.models, recent?.models.value)[0];
      if (!model) {
        selection.select(null);
        return;
      }
      selection.select(model.id);
      const modelOptions = selection.modelScope?.getOptional(ExtensibleFields);
      if (modelOptions === undefined) return;
      const saved = digest.get(SessionModelOptionsField)?.reasoning;
      const globalMap = configStore?.bucket("ui").get(DefaultModelOptionsField.name) as
        | Readonly<Record<string, Readonly<Record<string, ModelOptionValue>>>>
        | undefined;
      const cap = model.get(ReasoningCapabilityField);
      const isSupported = (value: unknown): value is boolean | string =>
        (cap?.supported === true && typeof value === "boolean") ||
        (Array.isArray(cap?.supported) &&
          typeof value === "string" &&
          cap.supported.includes(value));
      const reasoning = [saved, globalMap?.[model.id]?.reasoning, cap?.default].find(isSupported);
      if (reasoning !== undefined) modelOptions.set(ReasoningField, reasoning);
      else modelOptions.delete(ReasoningField);
    },
    { immediate: true, flush: "sync" },
  );
});

export const useModelSelectionSessionRpcHandlers = defineSetup(() => {
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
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
            selection.select(input.modelId);
            selection.markUsed();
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

export const useModelSelectionSubmitGuard = defineSetup(() => {
  const selection = inject(ModelSelectionService);
  inject(ChatQueueService).hooks.validateSubmit.use(async (_, next) => {
    selection.ensureModels();
    if (!selection.model) {
      throw new Error(formatMissingModelError(selection.models.length > 0));
    }
    return next();
  });
});

export const useModelSelectionRecentUsageHook = defineSetup(() => {
  const selection = inject(ModelSelectionService);
  const digest = optionalInject(SessionDigestService);
  selection.hooks.stream.use((request, next) => {
    if (!(request.usageSource instanceof AgentLoopUsageSource)) return next(request);
    selection.markUsed();
    const reasoning = selection.modelScope?.getOptional(ExtensibleFields)?.get(ReasoningField);
    if (digest && reasoning !== undefined) {
      const currentOptions = digest.get(SessionModelOptionsField);
      if (currentOptions?.reasoning === undefined) {
        digest.set(SessionModelOptionsField, { ...currentOptions, reasoning });
      }
    }
    return next(request);
  });
});
