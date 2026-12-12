// @unocss-include
import { UiChatTranscriptService } from "@harness/chat-transcript/ui";
import { inject } from "@harness/di";
import { AssistantMessage, UserMessage, type Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { onScopeDispose } from "vue";
import { SessionForkRpcContract } from "../contract.ts";
import type { SessionForkOptions } from "../types.ts";

export class UiSessionForkService {
  private readonly chatManager = inject(UiChatManagerService);
  private readonly sessions = inject(UiSessionsService);
  private readonly workbench = inject(UiWorkbenchService);
  private readonly notifications = inject(UiNotificationService);
  private readonly creators = new Map<SessionId, (options?: SessionForkOptions) => Promise<boolean>>();

  registerCreator(sessionId: SessionId, fork: (options?: SessionForkOptions) => Promise<boolean>): () => void {
    this.creators.set(sessionId, fork);
    return () => {
      if (this.creators.get(sessionId) === fork) this.creators.delete(sessionId);
    };
  }

  fork(sessionId: SessionId, options?: SessionForkOptions): Promise<boolean> {
    return this.creators.get(sessionId)?.(options) ?? Promise.resolve(false);
  }

  buildPromptMenuItems(
    params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (params.input || !(params.message instanceof UserMessage)) return [...items];
    return [
      ...items,
      new MenuAction({
        id: "fork",
        label: "Fork Session Before This Message",
        run: () => void this.fork(params.sessionId, { beforeMessageId: params.message.id }),
      }),
    ];
  }

  buildTurnMenuItems(
    params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (
      params.input ||
      !(params.message instanceof AssistantMessage) ||
      this.chatManager.scope(params.sessionId).get(UiChatTranscriptService).isStreaming(params.message)
    ) {
      return [...items];
    }
    return [
      ...items,
      new MenuAction({
        id: "fork",
        icon: "i-codicon-worktree",
        label: "Fork Session After This Turn",
        run: () => void this.fork(params.sessionId, { afterMessageId: params.message.id }),
      }),
    ];
  }

  registerForChat(sessionId: SessionId): void {
    const slashCommands = inject(UiSlashCommandsService);
    const rpc = inject(RpcClientService).use(SessionForkRpcContract);
    let forking = false;
    const fork = async (options?: SessionForkOptions, notifyFailure = true): Promise<boolean> => {
      if (forking) return false;
      forking = true;
      try {
        const target = this.workbench.primaryTarget.value;
        const id = await rpc.fork(options);
        if (this.workbench.primaryTarget.value === target) {
          this.sessions.activeId.value = id;
          this.workbench.openPrimary("session", id);
        }
        return true;
      } catch (error) {
        if (!notifyFailure) throw error;
        this.notifications.error(error instanceof Error ? error.message : "Could not fork session.");
        return false;
      } finally {
        forking = false;
      }
    };
    onScopeDispose(this.registerCreator(sessionId, fork));

    slashCommands.hooks.collect.use((_, nextCommands) => [
      ...nextCommands(),
      {
        name: "fork",
        description: "Fork this conversation into a new session",
        execute: async (args) => {
          if (args) {
            throw new Error("Use /fork without arguments.");
          }
          if (!(await fork(undefined, false))) throw new Error("A session is already being forked.");
        },
      },
    ]);
  }
}
