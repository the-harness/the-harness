import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { useAccessGuard } from "@harness/access";
import {
  AgentPresetRegistry,
  loadAgentPresetModule,
  sessionPresetField,
  type AgentPreset,
  type AgentPresetId,
} from "@harness/agent-preset";
import { brand } from "@harness/brand";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import { TextBlock, UserMessage } from "@harness/llm";
import { ModelProviderManager } from "@harness/model-provider";
import {
  RecentModelsService,
  sessionModelIdField,
  sortModelsByRecent,
} from "@harness/model-selection";
import { ModuleLoaderService } from "@harness/module-loader";
import { RpcServerService } from "@harness/rpc";
import { SessionCommunication } from "@harness/session-communication";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionCreatedAtField, sessionWorkspaceIdField } from "@harness/session-digest/types";
import {
  SessionListService,
  UngroupedSessionBucket,
  WorkspaceSessionBucket,
  type SessionListBucket,
  type SessionListCursor,
} from "@harness/session-list";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionControlCapability, SessionReadCapability } from "@harness/session-manager/access";
import { sessionTitleField, sessionTitleSourceField } from "@harness/session-title/types";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog, workspaceFolders } from "@harness/workspace-catalog";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import {
  DecisionQueueRpcContract,
  DecisionQueueStateSyncContract,
  type OrchestratorResult,
} from "./contract.ts";
import { DecisionQueueService } from "./index.ts";

const FACTORY_ORCHESTRATOR_PRESET_ID = brand<AgentPresetId>("factory-orchestrator");
const FACTORY_ORCHESTRATOR_TITLE = "Factory Orchestrator";
const FACTORY_ORCHESTRATOR_REL_PATH = ".agents/presets/factory-orchestrator/index.ts";

export const useDecisionQueueRootHandlers = defineSetup(() => {
  const queue = inject(DecisionQueueService);
  const sessions = optionalInject(SessionManager);
  const communication = optionalInject(SessionCommunication);
  const digests = optionalInject(SessionDigestStore);
  const sessionList = optionalInject(SessionListService);
  const workspaces = optionalInject(WorkspaceCatalog);
  const presetRegistry = optionalInject(AgentPresetRegistry);
  const moduleLoader = optionalInject(ModuleLoaderService);
  const harnessIdentity = optionalInject(HarnessIdentityService);
  const modelProviders = optionalInject(ModelProviderManager);
  const recentModels = optionalInject(RecentModelsService);

  async function resolveOrchestratorPreset(
    workspaceId: WorkspaceId | undefined,
  ): Promise<AgentPreset | undefined> {
    const registered = presetRegistry?.presets.get(FACTORY_ORCHESTRATOR_PRESET_ID);
    if (registered) return registered;
    if (!moduleLoader || !harnessIdentity) return undefined;

    const ws = workspaces?.resolve(workspaceId);
    const candidateRoots: string[] = [];
    for (const folder of workspaceFolders(ws)) {
      candidateRoots.push(folder.path);
    }
    candidateRoots.push(process.cwd());

    for (const root of candidateRoots) {
      const presetFile = resolve(root, FACTORY_ORCHESTRATOR_REL_PATH);
      if (!existsSync(presetFile)) continue;
      try {
        return await loadAgentPresetModule(
          moduleLoader,
          OsFsPath.create({ harnessId: harnessIdentity.id, path: presetFile }),
        );
      } catch (error) {
        console.error(`Failed to load factory-orchestrator preset from ${presetFile}:`, error);
      }
    }
    return undefined;
  }

  function isOrchestratorSession(
    presetId: AgentPresetId | undefined,
    title: string | undefined,
  ): boolean {
    return presetId !== undefined
      ? presetId === FACTORY_ORCHESTRATOR_PRESET_ID
      : title === FACTORY_ORCHESTRATOR_TITLE;
  }

  async function matchesPersistedOrchestrator(
    id: SessionId,
    fallbackTitle?: string,
  ): Promise<boolean> {
    const preCached = digests?.digests.has(id) ?? false;
    const digest = digests?.digests.get(id) ?? (await digests?.load(id));
    const presetId = digest?.get(sessionPresetField)?.id;
    const title = digest?.get(sessionTitleField) ?? fallbackTitle;
    if (!preCached && digests) digests.evict(id);
    return isOrchestratorSession(presetId, title) && (await sessions!.exists(id));
  }

  async function findExistingOrchestrator(): Promise<SessionId | undefined> {
    if (!sessions || !sessionList) return undefined;

    const seen = new Set<SessionId>();
    for (const item of sessionList.hotHost.items) {
      seen.add(item.id);
      if (await matchesPersistedOrchestrator(item.id, item.title)) {
        return item.id;
      }
    }

    const buckets: SessionListBucket[] = [
      ...(workspaces?.items ?? []).map((ws) =>
        WorkspaceSessionBucket.create({ workspaceId: ws.id }),
      ),
      UngroupedSessionBucket.create(),
    ];
    for (const bucket of buckets) {
      let cursor: SessionListCursor | undefined;
      for (;;) {
        const page = await sessionList.listBucket(bucket, { cursor, limit: 100 });
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          if (await matchesPersistedOrchestrator(item.id, item.title)) {
            return item.id;
          }
        }
        if (!page.hasMore || !page.nextCursor) break;
        cursor = page.nextCursor;
      }
    }

    return undefined;
  }

  async function findOrCreateOrchestrator(workspaceId?: WorkspaceId): Promise<OrchestratorResult> {
    if (!sessions) {
      throw new Error("SessionManager is not available");
    }

    const existingId = await findExistingOrchestrator();
    if (existingId !== undefined) {
      return { sessionId: existingId, created: false };
    }

    const resolvedWorkspaceId = workspaceId ?? workspaces?.resolve(undefined)?.id;
    const preset = await resolveOrchestratorPreset(resolvedWorkspaceId);
    const defaultModel = modelProviders
      ? sortModelsByRecent(modelProviders.models, recentModels?.models.value)[0]
      : undefined;
    const id = brand<SessionId>(crypto.randomUUID());
    const digest = digests?.get(id);
    if (digest) {
      if (resolvedWorkspaceId !== undefined) {
        digest.set(sessionWorkspaceIdField, resolvedWorkspaceId);
      }
      digest.set(sessionCreatedAtField, Date.now());
      digest.set(sessionTitleField, FACTORY_ORCHESTRATOR_TITLE);
      digest.set(sessionTitleSourceField, "custom");
      if (preset !== undefined) {
        digest.set(sessionPresetField, preset);
      }
      if (defaultModel !== undefined) {
        digest.set(sessionModelIdField, defaultModel.id);
      }
    }

    await sessions.create(id);
    return { sessionId: id, created: true };
  }

  useAccessGuard(
    [
      DecisionQueueRpcContract.endpoints.enqueue.route,
      DecisionQueueRpcContract.endpoints.resolve.route,
      DecisionQueueRpcContract.endpoints.startOrchestrator.route,
      DecisionQueueRpcContract.endpoints.sendToOrchestrator.route,
    ],
    (a) => a.can(SessionControlCapability.create()),
  );
  inject(RpcServerService).useHandlers(DecisionQueueRpcContract, {
    enqueue: (input) => queue.enqueue(input),
    resolve: (input) => queue.resolve(input.id, { optionId: input.optionId, note: input.note }),
    startOrchestrator: (input) => findOrCreateOrchestrator(input?.workspaceId),
    sendToOrchestrator: async (input) => {
      const prompt = input.prompt.trim();
      if (!prompt) {
        throw new Error("Prompt must be non-empty");
      }
      if (!communication) {
        throw new Error("SessionCommunication is not available");
      }
      const result = await findOrCreateOrchestrator(input.workspaceId);
      await communication.send(result.sessionId, [
        UserMessage.create({
          content: [TextBlock.create({ text: prompt })],
        }),
      ]);
      return result;
    },
  });

  const itemsHost = new SyncedValueHost(queue.items);
  useAccessGuard(DecisionQueueStateSyncContract.endpoints.items.readRoute, (a) =>
    a.can(SessionReadCapability.create()),
  );
  inject(StateSyncServerService).useHandlers(DecisionQueueStateSyncContract, {
    items: () => itemsHost,
  });
});
