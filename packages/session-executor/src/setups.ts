import { CwdService } from "@harness/cwd";
import { createDescriptor, defineSetup, inject, optionalInject, useServices } from "@harness/di";
import { ExecutorTarget, ExecutorTargets } from "@harness/executor-manager";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import type { SessionId } from "@harness/session-manager/types";
import { WorkspaceCatalog } from "@harness/workspace-catalog";

export const useSessionWorkspaceTargets = defineSetup((sessionId: SessionId) => {
  const digestStore = optionalInject(SessionDigestStore);
  const workspaces = inject(WorkspaceCatalog);
  const workspaceId = digestStore?.digests.get(sessionId)?.get(sessionWorkspaceIdField);
  const workspace = workspaces.resolveBinding(workspaceId);
  const localCwd = workspace?.executors.find((e) => e.executorId === undefined)?.folders[0]?.path;
  const targetList =
    !workspace ||
    workspace.executors.length === 0 ||
    (workspace.executors.length === 1 && workspace.executors[0]!.executorId === undefined)
      ? []
      : workspace.executors
          .filter((e) => e.folders.length > 0)
          .map((e) => new ExecutorTarget(e.executorId ?? "local", e.folders[0]!.path, e.prefix));

  useServices([
    createDescriptor(CwdService, localCwd || undefined),
    ...(targetList.length === 1 && targetList[0]!.executorId !== "local"
      ? [
          createDescriptor(
            ExecutorTarget,
            targetList[0]!.executorId,
            targetList[0]!.cwd,
            targetList[0]!.prefix,
          ),
        ]
      : []),
    ...(targetList.length > 0 ? [createDescriptor(ExecutorTargets, targetList)] : []),
  ]);
});
