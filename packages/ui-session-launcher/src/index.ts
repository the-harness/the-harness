import { brand } from "@harness/brand";
import { inject, optionalInject } from "@harness/di";
import { UiScratchWorkspaceService } from "@harness/scratch-workspace/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { shallowRef } from "vue";

export interface LaunchSessionOptions {
  readonly prompt: string;
  readonly workspaceId?: WorkspaceId;
  readonly title?: string;
  readonly send?: boolean;
  readonly focus?: boolean;
}

export class UiSessionLauncherService {
  private readonly sessions = inject(UiSessionManagerService);
  private readonly digests = inject(UiSessionDigestService);
  private readonly titles = inject(UiSessionTitleService);
  private readonly chatManager = inject(UiChatManagerService);
  private readonly workspace = optionalInject(UiWorkspaceManagerService);
  private readonly scratchWorkspace = optionalInject(UiScratchWorkspaceService);
  private readonly notifications = optionalInject(UiNotificationService);
  private readonly tabs = optionalInject(UiTabsService);
  private readonly settings = optionalInject(UiSettingsService);
  private readonly creatingDraftByWorkspace = new Map<
    WorkspaceId,
    { readonly id: SessionId; readonly ready: Promise<SessionId> }
  >();

  readonly primaryChat = shallowRef<{ focus(options?: { atEnd?: boolean }): void } | null>(null);

  constructor() {
    this.sessions.hooks.remove.use((id, next) => {
      this.clearDraftTracking(id);
      next();
    });
  }

  private clearDraftTracking(id: SessionId): void {
    for (const [workspaceId, entry] of this.creatingDraftByWorkspace) {
      if (entry.id === id) this.creatingDraftByWorkspace.delete(workspaceId);
    }
  }

  private async createSession(
    workspaceId?: WorkspaceId,
    id: SessionId = brand<SessionId>(crypto.randomUUID()),
  ): Promise<SessionId> {
    const currentId = this.sessions.current.value?.id;
    const targetWorkspaceId =
      workspaceId ??
      (currentId ? this.digests.workspaceId(currentId) : undefined) ??
      brand<WorkspaceId>("default");
    await this.digests.init(id, targetWorkspaceId).catch((error: unknown) => console.error(error));
    return this.sessions.create({ id, draft: true });
  }

  focusComposer(id: SessionId): void {
    if (typeof document === "undefined") return;
    const origin = document.activeElement;
    this.sessions.whenCurrent(id, () => {
      if (this.sessions.activeId.value !== id) return;
      const focused = document.activeElement;
      if (focused === origin || (focused === document.body && !origin?.isConnected)) {
        this.primaryChat.value?.focus({ atEnd: true });
      }
    });
  }

  private async resolveWorkspaceId(workspaceId?: WorkspaceId): Promise<WorkspaceId | undefined> {
    const target =
      workspaceId === "default"
        ? undefined
        : (workspaceId ?? this.workspace?.currentWorkspace.value?.id);
    if (target) return target;
    if (!this.scratchWorkspace) return undefined;
    const scratch = await this.scratchWorkspace.ensure();
    if (this.workspace && this.workspace.workspaces.value.length <= 1) {
      this.workspace.activeWorkspaceId.value = scratch.id;
    }
    return scratch.id;
  }

  async openDraft(workspaceId?: WorkspaceId): Promise<SessionId | undefined> {
    let targetWorkspaceId: WorkspaceId | undefined;
    try {
      targetWorkspaceId = await this.resolveWorkspaceId(workspaceId);
    } catch (error) {
      this.notifications?.error(
        error instanceof Error ? error.message : "Could not create a Scratch conversation",
      );
      return undefined;
    }
    const currentId = this.sessions.current.value?.id;
    const effectiveWorkspaceId =
      targetWorkspaceId ??
      (currentId ? this.digests.workspaceId(currentId) : undefined) ??
      brand<WorkspaceId>("default");
    const pending = this.creatingDraftByWorkspace.get(effectiveWorkspaceId);
    let id: SessionId;
    if (pending) {
      id = await pending.ready;
      this.sessions.activeId.value = id;
    } else {
      const existing = this.sessions.topLevel.value.find(
        (item) =>
          item.draft === true && this.digests.workspaceId(item.id) === effectiveWorkspaceId,
      );
      if (existing) {
        this.sessions.activeId.value = existing.id;
        id = existing.id;
      } else {
        id = brand<SessionId>(crypto.randomUUID());
        const ready = this.createSession(effectiveWorkspaceId, id);
        this.creatingDraftByWorkspace.set(effectiveWorkspaceId, { id, ready });
        try {
          await ready;
        } catch (error) {
          if (this.creatingDraftByWorkspace.get(effectiveWorkspaceId)?.id === id) {
            this.creatingDraftByWorkspace.delete(effectiveWorkspaceId);
          }
          throw error;
        }
        void this.sessions.waitCreated(id).finally(() => {
          if (this.creatingDraftByWorkspace.get(effectiveWorkspaceId)?.id === id) {
            this.creatingDraftByWorkspace.delete(effectiveWorkspaceId);
          }
        });
      }
    }
    this.tabs?.openPrimary("session", id);
    this.focusComposer(id);
    return id;
  }

  async launch(options: LaunchSessionOptions): Promise<SessionId | undefined> {
    let workspaceId: WorkspaceId | undefined;
    try {
      workspaceId = await this.resolveWorkspaceId(options.workspaceId);
    } catch (error) {
      this.notifications?.error(
        error instanceof Error ? error.message : "Could not create a Scratch conversation",
      );
      return undefined;
    }
    const sessionId = await this.createSession(workspaceId);
    if (options.title) {
      void this.titles.rename(sessionId, options.title);
    }

    const composer = this.chatManager.scope(sessionId).get(UiComposerService);
    composer.draft.value = withDraftText(composer.draft.value, options.prompt);

    const shouldFocus = options.focus !== false;
    if (shouldFocus) {
      if (this.settings?.request.value) {
        this.settings.request.value = undefined;
      }
      this.tabs?.openPrimary("session", sessionId);
    }

    if (options.send) {
      this.sessions.whenCurrent(sessionId, () => { void composer.send(); });
    } else if (shouldFocus) {
      this.focusComposer(sessionId);
    }

    return sessionId;
  }
}
