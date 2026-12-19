import { brand } from "@harness/brand";
import { TextBlock } from "@harness/llm";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiComposerService } from "@harness/chat-composer/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import type { Scope } from "@harness/di";
import { OsFsPath } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiEditorService } from "@harness/ui-editor";
import { UiSessionLauncherService, type LaunchSessionOptions } from "@harness/ui-session-launcher";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService, type SessionId } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { createTestSession } from "./local-session-catalog.ts";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { appScope } from "./app-scope.ts";

function workbenchScope(): Scope {
  return appScope();
}

function toLocalOsPath(root: string): OsFsPath {
  const gateway = workbenchScope().getOptional(UiGatewayService);
  const harnessId = (gateway?.defaultHarnessId.value ??
    gateway?.harnesses.value[0]?.harnessId ??
    "local") as HarnessId;
  return OsFsPath.create({ harnessId, path: root });
}

export function createFileWorkspace(root: string) {
  const workspaces = workbenchScope().get(UiWorkspaceService);
  const previousWorkspaceId = workspaces.activeWorkspaceId.value;
  const workspace = workspaces.createWorkspace({ folders: [toLocalOsPath(root)] });
  return { workspaceId: workspace.id, previousWorkspaceId };
}

export function removeFileWorkspace(created: ReturnType<typeof createFileWorkspace>): void {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceService);
  workspaces.activeWorkspaceId.value = created.previousWorkspaceId;
  workspaces.removeWorkspace(created.workspaceId);
  const sessions = scope.get(UiSessionManagerService);
  const digests = scope.get(UiSessionDigestService);
  sessions.removeMany(
    sessions.sessions.value
      .filter((item) => digests.workspaceId(item.id) === created.workspaceId)
      .map((item) => item.id),
  );
}

export function launchSession(options: LaunchSessionOptions): string {
  return workbenchScope().get(UiSessionLauncherService).launch(options);
}

export async function persistActiveSession(options: { readonly send?: boolean } = {}): Promise<string> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionManagerService);
  const titles = scope.get(UiSessionTitleService);
  const id = sessions.activeId.value;
  if (!id) throw new Error("No active session");
  const chat = scope.get(UiChatManagerService);
  if (options.send === false) {
    await sessions.undraft(id);
  } else {
    await chat.scope(id).get(UiComposerService).send([
      TextBlock.create({ text: "Conversation fixture" }),
    ]);
  }
  let control = chat.scope(id).getOptional(UiChatControlService);
  while (!control) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    control = chat.scope(id).getOptional(UiChatControlService);
  }
  if (options.send === false) {
    void titles.rename(id, "New conversation");
    return id;
  }
  // Aborting before the reply streams returns the input to pending, which starts another run.
  // Abort until the session stays idle, so fixtures never leave a turn running.
  for (let attempt = 0; attempt < 100; attempt++) {
    if (control.isRunning.value) {
      control.abort();
      await new Promise((resolve) => setTimeout(resolve, 25));
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!control.isRunning.value) break;
  }
  void titles.rename(id, "New conversation");
  return id;
}

export async function createPersistedSession(): Promise<string> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionManagerService);
  const id = await scope.get(UiSessionLauncherService).launch({ prompt: "" });
  if (id === undefined) throw new Error("Could not create a conversation");
  // The tab becomes active asynchronously; persist once the session is the active one.
  for (let attempt = 0; attempt < 200 && sessions.activeId.value !== id; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return persistActiveSession();
}

export async function createSessions(count: number): Promise<string[]> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionManagerService);
  const chat = scope.get(UiChatManagerService);
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    createTestSession(scope, brand<WorkspaceId>("default"));
    const id = await persistActiveSession();
    ids.push(id);
    while (
      sessions.sessions.value.find((session) => session.id === id)?.draft ||
      chat.scope(brand<SessionId>(id)).getOptional(UiChatControlService)?.isRunning.value
    ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return ids;
}

export function removeSessions(ids: readonly string[]): void {
  const sessions = workbenchScope().get(UiSessionManagerService);
  for (const id of ids) sessions.remove(brand<SessionId>(id));
}

export function reloadFile(path: string): void {
  void workbenchScope().get(UiEditorService).reloadDocument(toLocalOsPath(path));
}

export function createWorkspaces([frontendRoot, releaseRoot]: readonly [string, string]) {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceService);
  const titles = scope.get(UiSessionTitleService);
  const previousWorkspaceId = workspaces.activeWorkspaceId.value;
  const frontend = workspaces.createWorkspace({
    name: "Frontend fixture",
    folders: [toLocalOsPath(frontendRoot)],
  });
  const release = workspaces.createWorkspace({
    name: "Release fixture",
    folders: [toLocalOsPath(releaseRoot)],
  });
  const session = createTestSession(scope, frontend.id);
  void titles.rename(session, "Frontend discussion");
  workspaces.activeWorkspaceId.value = frontend.id;
  return { frontend: frontend.id, release: release.id, session, previousWorkspaceId };
}

export function removeWorkspaces(ids: ReturnType<typeof createWorkspaces>): void {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceService);
  workspaces.activeWorkspaceId.value = ids.previousWorkspaceId;
  scope.get(UiSessionManagerService).remove(ids.session);
  workspaces.removeWorkspace(ids.frontend);
  workspaces.removeWorkspace(ids.release);
}

export function activateWorkspace(workspaceId: string): void {
  workbenchScope().get(UiWorkspaceService).activeWorkspaceId.value = brand<WorkspaceId>(workspaceId);
}

export function createNamedWorkspace(name: string, folder: string): string {
  return workbenchScope()
    .get(UiWorkspaceService)
    .createWorkspace({ name, folders: [toLocalOsPath(folder)] }).id;
}

export function renameSession(id: string, title: string): void {
  void workbenchScope().get(UiSessionTitleService).rename(brand<SessionId>(id), title);
}

export function openWelcome(): void {
  workbenchScope().get(UiTabsService).openPrimary("welcome");
}
