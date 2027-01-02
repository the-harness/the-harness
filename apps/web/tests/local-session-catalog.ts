import { brand } from "@harness/brand";
import type { Scope } from "@harness/di";
import {
  sessionCreatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId, SessionInfo } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { sessionTitleField } from "@harness/session-title/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { shallowReactive } from "vue";

export function createTestSession(scope: Scope, workspaceId?: WorkspaceId): SessionId {
  const sessions = scope.get(UiSessionManagerService);
  const digests = scope.get(UiSessionDigestService);
  const id = brand<SessionId>(crypto.randomUUID());
  const currentId = sessions.current.value?.id;
  const targetWorkspaceId =
    workspaceId ??
    (currentId ? digests.workspaceId(currentId) : undefined) ??
    brand<WorkspaceId>("default");
  void digests.init(id, targetWorkspaceId).catch((error: unknown) => console.error(error));
  return sessions.create({ id, draft: true });
}

export class LocalSessionCatalog {
  readonly items = shallowReactive<SessionInfo[]>([]);
  readonly digests = shallowReactive(new Map<string, Record<string, unknown>>());

  request(path: string, body: unknown): boolean {
    if (
      !path.startsWith("rpc:sessions.") &&
      !path.startsWith("rpc:session-digest.") &&
      path !== "rpc:session-title.rename"
    ) {
      return false;
    }
    const input = body as {
      id: string;
      workspaceId?: string;
      title?: string;
      fields?: Record<string, unknown>;
    };
    const index = this.items.findIndex((item) => item.id === input.id);
    if (path === "rpc:session-digest.init") {
      this.digests.set(input.id, {
        ...(this.digests.get(input.id) ?? {}),
        [sessionWorkspaceIdField.name]: input.workspaceId!,
        [sessionCreatedAtField.name]: Date.now(),
      });
    } else if (path === "rpc:sessions.create" && index < 0) {
      this.items.unshift({ id: input.id, draft: true });
    } else if (path === "rpc:session-title.rename" && index >= 0) {
      this.digests.set(input.id, {
        ...(this.digests.get(input.id) ?? {}),
        [sessionTitleField.name]: input.title!.trim(),
      });
    } else if (path === "rpc:sessions.remove" && index >= 0) {
      this.items.splice(index, 1);
      this.digests.delete(input.id);
    }
    return true;
  }
}
