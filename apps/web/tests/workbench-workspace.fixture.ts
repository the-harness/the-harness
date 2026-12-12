import { brand } from "@harness/brand";
import { TextBlock } from "@harness/llm";
import { UiChatControlService } from "@harness/chat-control/ui";
import { UiComposerService } from "@harness/chat-composer/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import type { Scope } from "@harness/di";
import { UiEditorService } from "@harness/ui-editor";
import { UiSessionLauncherService, type LaunchSessionOptions } from "@harness/ui-session-launcher";
import { UiSessionsService, type SessionId } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService, type WorkspaceId } from "@harness/ui-workspace";
import { appScope } from "./app-scope.ts";

function workbenchScope(): Scope {
  return appScope();
}

export function createFileWorkspace(root: string) {
  const workspaces = workbenchScope().get(UiWorkspaceService);
  const previousWorkspaceId = workspaces.activeWorkspaceId.value;
  const workspace = workspaces.createWorkspace({ folders: [root] });
  return { workspaceId: workspace.id, previousWorkspaceId };
}

export function removeFileWorkspace(created: ReturnType<typeof createFileWorkspace>): void {
  const workspaces = workbenchScope().get(UiWorkspaceService);
  workspaces.activeWorkspaceId.value = created.previousWorkspaceId;
  workspaces.removeWorkspace(created.workspaceId);
  workbenchScope().get(UiSessionsService).removeWorkspaceSessions(created.workspaceId);
}

export function launchSession(options: LaunchSessionOptions): string {
  return workbenchScope().get(UiSessionLauncherService).launch(options);
}

export async function persistActiveSession(): Promise<string> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionsService);
  const id = sessions.activeId.value;
  const chat = scope.get(UiChatManagerService);
  await chat.scope(id).get(UiComposerService).send([
    TextBlock.create({ text: "Conversation fixture" }),
  ]);
  chat.scope(id).get(UiChatControlService).abort();
  sessions.renameSession(id, "New conversation");
  return id;
}

export async function createSessions(count: number): Promise<string[]> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionsService);
  const chat = scope.get(UiChatManagerService);
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    sessions.newSession(brand<WorkspaceId>("default"));
    const id = await persistActiveSession();
    ids.push(id);
    while (sessions.sessions.value.find((session) => session.id === id)?.draft || chat.isRunning(id)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return ids;
}

export function removeSessions(ids: readonly string[]): void {
  const sessions = workbenchScope().get(UiSessionsService);
  for (const id of ids) sessions.removeSession(brand<SessionId>(id));
}

export function reloadFile(path: string): void {
  void workbenchScope().get(UiEditorService).reloadDocument(path);
}

export function createWorkspaces([frontendRoot, releaseRoot]: readonly [string, string]) {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceService);
  const sessions = scope.get(UiSessionsService);
  const previousWorkspaceId = workspaces.activeWorkspaceId.value;
  const frontend = workspaces.createWorkspace({
    name: "Frontend fixture",
    folders: [frontendRoot],
  });
  const release = workspaces.createWorkspace({ name: "Release fixture", folders: [releaseRoot] });
  const session = sessions.newSession(frontend.id);
  sessions.renameSession(session, "Frontend discussion");
  workspaces.activeWorkspaceId.value = frontend.id;
  return { frontend: frontend.id, release: release.id, session, previousWorkspaceId };
}

export function removeWorkspaces(ids: ReturnType<typeof createWorkspaces>): void {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceService);
  workspaces.activeWorkspaceId.value = ids.previousWorkspaceId;
  scope.get(UiSessionsService).removeSession(ids.session);
  workspaces.removeWorkspace(ids.frontend);
  workspaces.removeWorkspace(ids.release);
}

export function activateWorkspace(workspaceId: string): void {
  workbenchScope().get(UiWorkspaceService).activeWorkspaceId.value = brand<WorkspaceId>(workspaceId);
}

export function createNamedWorkspace(name: string, folder: string): string {
  return workbenchScope().get(UiWorkspaceService).createWorkspace({ name, folders: [folder] }).id;
}

export function renameSession(id: string, title: string): void {
  workbenchScope().get(UiSessionsService).renameSession(brand<SessionId>(id), title);
}

export function openWelcome(): void {
  workbenchScope().get(UiWorkbenchService).openPrimary("welcome");
}
