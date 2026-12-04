import { inject, optionalInject } from "@harness/di";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { withDraftText } from "@harness/ui-composer";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiSettingsService } from "@harness/ui-settings";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { shallowRef } from "vue";

export interface LaunchSessionOptions {
  readonly prompt: string;
  readonly workspaceId?: string;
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

  focusComposer(id: string): void {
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

  openDraft(workspaceId?: string): string {
    const id = this.#sessions.openDraft(workspaceId ?? this.#workspace?.currentWorkspace.value?.id);
    this.#workbench?.openPrimary("session", id);
    this.focusComposer(id);
    return id;
  }

  launch(options: LaunchSessionOptions): string {
    const workspaceId = options.workspaceId ?? this.#workspace?.currentWorkspace.value?.id;
    const sessionId = this.#sessions.newSession(workspaceId);
    if (options.title) {
      this.#sessions.renameSession(sessionId, options.title);
    }

    const composer = this.#chatManager.composer(sessionId);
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
