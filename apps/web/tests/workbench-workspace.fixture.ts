import { brand } from "@harness/brand";
import { TextBlock, UserMessage } from "@harness/llm";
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
import { WelcomeTabDescriptor } from "@harness/ui-chat-workbench";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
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
  const workspaces = workbenchScope().get(UiWorkspaceManagerService);
  const previousWorkspaceId = workspaces.activeWorkspaceId.value;
  const workspace = workspaces.createWorkspace({ folders: [toLocalOsPath(root)] });
  return { workspaceId: workspace.id, previousWorkspaceId };
}

export function removeFileWorkspace(created: ReturnType<typeof createFileWorkspace>): void {
  const scope = workbenchScope();
  const workspaces = scope.get(UiWorkspaceManagerService);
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

export function launchSession(options: LaunchSessionOptions): Promise<SessionId | undefined> {
  return workbenchScope().get(UiSessionLauncherService).launch(options);
}

type PersistOptions = { readonly send?: boolean; readonly title?: string };

export async function persistActiveSession(options: PersistOptions = {}): Promise<SessionId> {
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
      UserMessage.create({ content: [TextBlock.create({ text: "Conversation fixture" })] }),
    ]);
  }
  let control = chat.scope(id).getOptional(UiChatControlService);
  while (!control) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    control = chat.scope(id).getOptional(UiChatControlService);
  }
  if (options.send === false) {
    await titles.rename(id, options.title ?? "New conversation");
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
  await titles.rename(id, options.title ?? "New conversation");
  return id;
}

export async function createPersistedSession(options: PersistOptions = {}): Promise<SessionId> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionManagerService);
  const id = await launchSession({ prompt: "" });
  if (id === undefined) throw new Error("Could not create a conversation");
  // The tab becomes active asynchronously; persist once the session is the active one.
  for (let attempt = 0; attempt < 200 && sessions.activeId.value !== id; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (sessions.activeId.value !== id) throw new Error("New conversation did not become active");
  return persistActiveSession(options);
}

export async function createSessions(count: number, parentId?: SessionId): Promise<SessionId[]> {
  const scope = workbenchScope();
  const sessions = scope.get(UiSessionManagerService);
  const digests = scope.get(UiSessionDigestService);
  const titles = scope.get(UiSessionTitleService);
  const workspace = scope.get(UiWorkspaceManagerService).currentWorkspace.value;
  if (!workspace) throw new Error("Create a workspace before creating sessions");
  return Promise.all(Array.from({ length: count }, async (_, index) => {
    const id = brand<SessionId>(crypto.randomUUID());
    await digests.init(id, workspace.id);
    sessions.create({ id, parentId, activate: false });
    await sessions.waitCreated(id);
    await titles.rename(id, `Fixture conversation ${index}`);
    return id;
  }));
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
  const workspaces = scope.get(UiWorkspaceManagerService);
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
  const workspaces = scope.get(UiWorkspaceManagerService);
  workspaces.activeWorkspaceId.value = ids.previousWorkspaceId;
  scope.get(UiSessionManagerService).remove(ids.session);
  workspaces.removeWorkspace(ids.frontend);
  workspaces.removeWorkspace(ids.release);
}

export function activateWorkspace(workspaceId: string): void {
  workbenchScope().get(UiWorkspaceManagerService).activeWorkspaceId.value = brand<WorkspaceId>(workspaceId);
}

export function createNamedWorkspace(name: string, folder: string): string {
  return workbenchScope()
    .get(UiWorkspaceManagerService)
    .createWorkspace({ name, folders: [toLocalOsPath(folder)] }).id;
}

export function renameSession(id: string, title: string): void {
  void workbenchScope().get(UiSessionTitleService).rename(brand<SessionId>(id), title);
}

export function openWelcome(): void {
  workbenchScope().get(UiTabsService).openPrimary("primary", WelcomeTabDescriptor.create());
}
