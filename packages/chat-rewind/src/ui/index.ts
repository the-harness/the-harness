// @unocss-include
import { UiComposerService } from "@harness/chat-composer/ui";
import { inject, optionalInject } from "@harness/di";
import {
  extractText,
  ImageBlock,
  Message,
  TextBlock,
  UserMessage,
  type ContentBlock,
} from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import { MenuAction } from "@harness/ui-menu";
import { UiNotificationService } from "@harness/ui-notifications";
import { onScopeDispose, shallowReactive } from "reactivity";
import { ChatRewindRpcContract, ChatRewindStateSyncContract } from "../contract.ts";
import type { ChatRewindOptions } from "../types.ts";

interface ChatRewindBinding {
  readonly enabled: () => boolean;
  readonly rewind: (options: ChatRewindOptions) => Promise<boolean>;
}

function toDraftBlocks(message: UserMessage): ContentBlock[] {
  const blocks: ContentBlock[] = message.content.filter(
    (block): block is ImageBlock =>
      block instanceof ImageBlock && Boolean(block.fileId || block.data || block.url),
  );
  const text = extractText(message.content);
  if (text) blocks.push(TextBlock.create({ text }));
  return blocks;
}

export class UiChatRewindService {
  private readonly notifications = inject(UiNotificationService);
  private readonly bindings = shallowReactive(new Map<SessionId, ChatRewindBinding>());

  isEnabled(sessionId: SessionId): boolean {
    return this.bindings.get(sessionId)?.enabled() ?? false;
  }

  rewind(sessionId: SessionId, options: ChatRewindOptions): Promise<boolean> {
    return this.bindings.get(sessionId)?.rewind(options) ?? Promise.resolve(false);
  }

  buildPromptMenuItems(
    params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean },
    items: readonly MenuAction[],
  ): MenuAction[] {
    if (
      params.input ||
      !(params.message instanceof UserMessage) ||
      !this.isEnabled(params.sessionId)
    ) {
      return [...items];
    }
    return [
      ...items,
      new MenuAction({
        id: "rewind",
        icon: "i-codicon-edit",
        label: "Edit & Rewind",
        run: () => void this.rewind(params.sessionId, { messageId: params.message.id }),
      }),
    ];
  }

  registerForChat(sessionId: SessionId): void {
    const rpc = inject(RpcClientService).use(ChatRewindRpcContract);
    const stateSync = optionalInject(StateSyncClientService)?.use(ChatRewindStateSyncContract);
    const composer = optionalInject(UiComposerService);
    let rewinding = false;

    const binding: ChatRewindBinding = {
      enabled: () => Boolean(stateSync?.available.value),
      rewind: async (options) => {
        if (rewinding || !binding.enabled()) return false;
        if (composer) {
          const currentDraft = composer.draft.value;
          const hasDraft = currentDraft.some(
            (block) =>
              (block instanceof TextBlock && block.text.trim().length > 0) ||
              block instanceof ImageBlock,
          );
          if (hasDraft && !window.confirm("Replace the current draft with this prompt?")) {
            return false;
          }
        }
        rewinding = true;
        try {
          const result = await rpc.rewind(options);
          const restored = Message.deserialize(result.message);
          if (composer && restored instanceof UserMessage) {
            composer.draft.value = toDraftBlocks(restored);
          }
          return true;
        } catch (error) {
          this.notifications.error(
            error instanceof Error ? error.message : "Could not rewind conversation.",
          );
          return false;
        } finally {
          rewinding = false;
        }
      },
    };

    this.bindings.set(sessionId, binding);
    onScopeDispose(() => {
      if (this.bindings.get(sessionId) === binding) {
        this.bindings.delete(sessionId);
      }
    });
  }
}
