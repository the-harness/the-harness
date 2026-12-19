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
import { UiWorkspaceService } from "@harness/ui-workspace";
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
  readonly #sessions = inject(UiSessionManagerService);
  readonly #digests = inject(UiSessionDigestService);
  readonly #titles = inject(UiSessionTitleService);
  readonly #chatManager = inject(UiChatManagerService);
  readonly #workspace = optionalInject(UiWorkspaceService);
  readonly #scratchWorkspace = optionalInject(UiScratchWorkspaceService);
  readonly #notifications = optionalInject(UiNotificationService);
  readonly #tabs = optionalInject(UiTabsService);
  readonly #settings = optionalInject(UiSettingsService);
  readonly #creatingDraftByWorkspace = new Map<WorkspaceId, SessionId>();

  readonly primaryChat = shallowRef<{ focus(options?: { atEnd?: boolean }): void } | null>(null);

  constructor() {
    this.#sessions.hooks.remove.use((id, next) => {
      this.#clearDraftTracking(id);
      next();
    });
  }

  #clearDraftTracking(id: SessionId): void {
    for (const [workspaceId, draftId] of this.#creatingDraftByWorkspace) {
      if (draftId === id) this.#creatingDraftByWorkspace.delete(workspaceId);
    }
  }

  #createSession(workspaceId?: WorkspaceId): SessionId {
    const id = brand<SessionId>(crypto.randomUUID());
    const currentId = this.#sessions.current.value?.id;
    const targetWorkspaceId =
      workspaceId ??
      (currentId ? this.#digests.workspaceId(currentId) : undefined) ??
      brand<WorkspaceId>("default");
    void this.#digests.init(id, targetWorkspaceId).catch((error: unknown) => console.error(error));
    return this.#sessions.create({ id, draft: true });
  }

  focusComposer(id: SessionId): void {
    if (typeof document === "undefined") return;
    const origin = document.activeElement;
    this.#sessions.whenCurrent(id, () => {
      if (this.#sessions.activeId.value !== id) return;
      const focused = document.activeElement;
      if (focused === origin || (focused === document.body && !origin?.isConnected)) {
        this.primaryChat.value?.focus({ atEnd: true });
      }
    });
  }

  async #resolveWorkspaceId(workspaceId?: WorkspaceId): Promise<WorkspaceId | undefined> {
    const target =
      workspaceId === "default"
        ? undefined
        : (workspaceId ?? this.#workspace?.currentWorkspace.value?.id);
    if (target) return target;
    if (!this.#scratchWorkspace) return undefined;
    const scratch = await this.#scratchWorkspace.ensure();
    if (this.#workspace && this.#workspace.workspaces.value.length <= 1) {
      this.#workspace.activeWorkspaceId.value = scratch.id;
    }
    return scratch.id;
  }

  async openDraft(workspaceId?: WorkspaceId): Promise<SessionId | undefined> {
    let targetWorkspaceId: WorkspaceId | undefined;
    try {
      targetWorkspaceId = await this.#resolveWorkspaceId(workspaceId);
    } catch (error) {
      this.#notifications?.error(
        error instanceof Error ? error.message : "Could not create a Scratch conversation",
      );
      return undefined;
    }
    const currentId = this.#sessions.current.value?.id;
    const effectiveWorkspaceId =
      targetWorkspaceId ??
      (currentId ? this.#digests.workspaceId(currentId) : undefined) ??
      brand<WorkspaceId>("default");
    const pendingId = this.#creatingDraftByWorkspace.get(effectiveWorkspaceId);
    let id: SessionId;
    if (pendingId) {
      this.#sessions.activeId.value = pendingId;
      id = pendingId;
    } else {
      const existing = this.#sessions.topLevel.value.find(
        (item) =>
          item.draft === true && this.#digests.workspaceId(item.id) === effectiveWorkspaceId,
      );
      if (existing) {
        this.#sessions.activeId.value = existing.id;
        id = existing.id;
      } else {
        id = this.#createSession(effectiveWorkspaceId);
        this.#creatingDraftByWorkspace.set(effectiveWorkspaceId, id);
        void this.#sessions.waitCreated(id).finally(() => {
          if (this.#creatingDraftByWorkspace.get(effectiveWorkspaceId) === id) {
            this.#creatingDraftByWorkspace.delete(effectiveWorkspaceId);
          }
        });
      }
    }
    this.#tabs?.openPrimary("session", id);
    this.focusComposer(id);
    return id;
  }

  async launch(options: LaunchSessionOptions): Promise<SessionId | undefined> {
    let workspaceId: WorkspaceId | undefined;
    try {
      workspaceId = await this.#resolveWorkspaceId(options.workspaceId);
    } catch (error) {
      this.#notifications?.error(
        error instanceof Error ? error.message : "Could not create a Scratch conversation",
      );
      return undefined;
    }
    const sessionId = this.#createSession(workspaceId);
    if (options.title) {
      void this.#titles.rename(sessionId, options.title);
    }

    const composer = this.#chatManager.scope(sessionId).get(UiComposerService);
    composer.draft.value = withDraftText(composer.draft.value, options.prompt);

    const shouldFocus = options.focus !== false;
    if (shouldFocus) {
      if (this.#settings?.request.value) {
        this.#settings.request.value = undefined;
      }
      this.#tabs?.openPrimary("session", sessionId);
    }

    if (options.send) {
      this.#sessions.whenCurrent(sessionId, () => { void composer.send(); });
    } else if (shouldFocus) {
      this.focusComposer(sessionId);
    }

    return sessionId;
  }
}
