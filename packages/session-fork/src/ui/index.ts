// @unocss-include
import { inject } from "@harness/di";
import { AssistantMessage, UserMessage, type Message } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSlashCommandsService } from "@harness/slash-commands/ui";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiTabsService } from "@harness/ui-tabs";
import { onScopeDispose } from "vue";
import { SessionForkRpcContract } from "../contract.ts";
import type { SessionForkOptions } from "../types.ts";

export class UiSessionForkService {
  private readonly sessions = inject(UiSessionManagerService);
  private readonly tabs = inject(UiTabsService);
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
      MenuAction.create({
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
    if (params.input || !(params.message instanceof AssistantMessage)) {
      return [...items];
    }
    return [
      ...items,
      MenuAction.create({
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
        const primaryDescriptor = this.tabs.get("primary")?.descriptor;
        const id = await rpc.fork(options);
        if (this.tabs.get("primary")?.descriptor === primaryDescriptor) {
          this.sessions.activeId.value = id;
          this.sessions.open(id);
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
