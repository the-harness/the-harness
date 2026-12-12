import { brand } from "@harness/brand";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";
import { UiSessionsService, type SessionId } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { UiCommandsService } from "@harness/ui-commands";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";

export function showOutput(): void {
  appScope().get(UiWorkbenchService).open("output");
}

export function state() {
  const scope = appScope();
  const sessions = scope.get(UiSessionsService);
  const workspace = scope.get(UiWorkspaceService);
  return {
    sessionsSynced: sessions.synced.value,
    activeSessionId: sessions.activeId.value,
    currentSessionId: sessions.current.value?.id,
    sessionWorkspace: sessions.current.value?.workspaceId,
    workspacesSynced: workspace.synced.value,
    activeWorkspace: workspace.activeWorkspaceId.value,
    currentWorkspace: workspace.currentWorkspace.value?.id,
    roots: workspace.activeRoots.value,
  };
}

type Dispatch = (sessionId: string, requestId: string, method: string, args: unknown[]) => Promise<void>;
interface Client { id: string; dispatchMainCall: Dispatch }
const held = new Map<string, { client: Client; previous: Dispatch; release: () => void; seen: string[] }>();
const pending = new Map<string, { done: boolean; value?: unknown; error?: string }>();

export function holdRegistrations(prefix: string): string {
  const scope = appScope();
  const service = scope.get(ExtensionHostClientService) as unknown as { active: { value?: { client: Client } } };
  const client = service.active.value!.client;
  const previous = client.dispatchMainCall;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const id = crypto.randomUUID();
  const seen: string[] = [];
  held.set(id, { client, previous, release, seen });
  client.dispatchMainCall = async (...args) => {
    if (args[2] === "commands.register" && String(args[3][0]).startsWith(prefix)) {
      seen.push(String(args[3][0]));
      await gate;
    }
    return previous.apply(client, args);
  };
  return id;
}

export function registrationState(id: string) {
  return { seen: held.get(id)?.seen ?? [] };
}

export function releaseRegistrations(id: string): void {
  const entry = held.get(id);
  if (!entry) return;
  entry.client.dispatchMainCall = entry.previous;
  entry.release();
  held.delete(id);
}

export function hasCommand(command: string): boolean {
  return appScope().get(UiCommandsService).has(command);
}

export function execute(command: string, args: unknown[] = []): Promise<unknown> {
  return appScope().get(ExtensionHostClientService).executeCommand(command, ...args);
}

export function begin(command: string, args: unknown[]): string {
  const id = crypto.randomUUID();
  const result: { done: boolean; value?: unknown; error?: string } = { done: false };
  pending.set(id, result);
  void execute(command, args).then(value => { result.value = value; result.done = true; },
    error => { result.error = String(error.message ?? error); result.done = true; });
  return id;
}

export function result(id: string) { return pending.get(id); }

export function selectSession(id: string): void {
  appScope().get(UiSessionsService).activeId.value = brand<SessionId>(id);
}

export function nativeEditor(): string | undefined {
  return appScope().get(VscodeWindowCompatService).activeTextEditor.value?.document.fileName;
}

export function reset(): void {
  for (const id of held.keys()) releaseRegistrations(id);
  pending.clear();
}

export function newWorkspace(root: string): string {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
  return scope.get(UiSessionsService).newSession(workspace.id);
}
