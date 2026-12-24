import { AllAccessCapabilities, useAccessGuard, useRequestAccess } from "@harness/access";
import { brand } from "@harness/brand";
import { ContextInjectionService } from "@harness/context-injection";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { FsReadCapability, FsWriteCapability } from "@harness/fs/access";
import { HarnessIdentityService } from "@harness/harness-identity";
import { DeveloperMessage, extractText, TextBlock } from "@harness/llm";
import { RpcServerService } from "@harness/rpc";
import { SessionDigestService } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { WorkspaceCatalog, type WorkspaceId } from "@harness/workspace-catalog";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { SessionInstructionsRpcContract, SessionInstructionsStateSyncContract } from "./contract.ts";
import { SessionInstructionsService } from "./index.ts";

function message(text: string): DeveloperMessage {
  return DeveloperMessage.create({ content: [TextBlock.create({ text })] });
}

export const useSessionInstructionsSource = defineSetup(() => {
  const digest = inject(SessionDigestService);
  const workspaces = inject(WorkspaceCatalog);
  const instructions = inject(SessionInstructionsService);
  const identity = optionalInject(HarnessIdentityService);
  inject(ContextInjectionService).useSource(
    "workspace:instructions",
    () => {
      const workspace = workspaces.resolveBinding(digest.get(sessionWorkspaceIdField));
      const parts: string[] = [];
      const localFolders =
        workspace?.executors
          .find((e) => e.executorId === undefined)
          ?.folders.filter((f) => !identity || f.harnessId === identity.id)
          .map((f) => f.path)
          .filter((p) => p.trim().length > 0) ?? [];
      const extraFolders = localFolders.slice(1);
      if (extraFolders.length > 0) {
        parts.push(`Additional workspace folders:\n${extraFolders.map((f) => `- ${f}`).join("\n")}`);
      }
      const text = workspace ? instructions.get(workspace.id).trim() : "";
      if (text) parts.push(`Workspace instructions:\n${text}`);
      return parts.length > 0 ? message(parts.join("\n\n")) : undefined;
    },
    {
      formatUpdate: (next) =>
        message(
          `Updated workspace context (this supersedes all earlier workspace instructions and folders in this conversation):\n\n${extractText(next.content)}`,
        ),
      formatRemoval: () =>
        message("The previously provided workspace instructions and additional folders no longer apply."),
    },
  );
});

export const useSessionInstructionsRpcHandlers = defineSetup(() => {
  const instructions = inject(SessionInstructionsService);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionInstructionsRpcContract.endpoints.set.route, () => true);
  inject(RpcServerService).useHandlers(SessionInstructionsRpcContract, {
    set: ({ workspaceId, instructions: text }, ctx) => {
      requestAccess(ctx.meta).assert(
        FsWriteCapability.create(),
        WorkspaceAccessResource.create({ workspaceId }),
      );
      return instructions.set(workspaceId, text);
    },
  });
});

export const useSessionInstructionsStateSyncHandlers = defineSetup(() => {
  const service = inject(SessionInstructionsService);
  const host = new SyncedValueHost(service.instructions);
  const requestAccess = useRequestAccess();
  useAccessGuard(SessionInstructionsStateSyncContract.endpoints.instructions.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(SessionInstructionsStateSyncContract, {
    instructions: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) return host;
      const projected: Record<string, string> = {};
      for (const [wsId, text] of Object.entries(service.instructions.value)) {
        if (
          access.can(
            FsReadCapability.create(),
            WorkspaceAccessResource.create({ workspaceId: brand<WorkspaceId>(wsId) }),
          )
        ) {
          projected[wsId] = text;
        }
      }
      return projected;
    },
  });
});
