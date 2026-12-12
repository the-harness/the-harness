import { inject, optionalInject } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { UiComposerService, withDraftText } from "@harness/chat-composer/ui";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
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
  readonly #sessions = inject(UiSessionsService);
  readonly #chatManager = inject(UiChatManagerService);
  readonly #workspace = optionalInject(UiWorkspaceService);
  readonly #workbench = optionalInject(UiWorkbenchService);
  readonly #settings = optionalInject(UiSettingsService);

  readonly primaryChat = shallowRef<{ focus(options?: { atEnd?: boolean }): void } | null>(null);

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

  openDraft(workspaceId?: WorkspaceId): SessionId {
    const id = this.#sessions.openDraft(workspaceId ?? this.#workspace?.currentWorkspace.value?.id);
    this.#workbench?.openPrimary("session", id);
    this.focusComposer(id);
    return id;
  }

  launch(options: LaunchSessionOptions): SessionId {
    const workspaceId = options.workspaceId ?? this.#workspace?.currentWorkspace.value?.id;
    const sessionId = this.#sessions.newSession(workspaceId);
    if (options.title) {
      this.#sessions.renameSession(sessionId, options.title);
    }

    const composer = this.#chatManager.scope(sessionId).get(UiComposerService);
    composer.draft.value = withDraftText(composer.draft.value, options.prompt);

    const shouldFocus = options.focus !== false;
    if (shouldFocus) {
      if (this.#settings?.request.value) {
        this.#settings.request.value = undefined;
      }
      this.#workbench?.openPrimary("session", sessionId);
    }

    if (options.send) {
      this.#sessions.whenCurrent(sessionId, () => { void composer.send(); });
    } else if (shouldFocus) {
      this.focusComposer(sessionId);
    }

    return sessionId;
  }
}
