import { ChatStateSyncContract } from "@harness/chat-session/contract";
import { ChatTimestampField, TurnGroupField } from "@harness/chat-session/types";
import { UiChatService } from "@harness/chat-session/ui";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  ContentBlock,
  extractText,
  ImageBlock,
  TextBlock,
  UserMessage,
} from "@harness/llm";
import { StateSyncClientService } from "@harness/state-sync";
import { Transport } from "@harness/transport";
import { UiSessionsService } from "@harness/ui-sessions";
import { LocalSync, UiStorageService } from "@harness/ui-storage";
import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import {
  computed,
  onScopeDispose,
  shallowReactive,
  watch,
  type ComputedRef,
  type WritableComputedRef,
} from "vue";
import { z } from "zod";

export type SyncListTarget = "pending" | "queue";

export function getPendingText(msg: UserMessage): string {
  return extractText(msg.content);
}

export function getPendingImages(message: UserMessage): readonly ImageBlock[] {
  return message.content.filter(
    (block): block is ImageBlock =>
      block instanceof ImageBlock && Boolean(block.fileId || block.data || block.url),
  );
}

export function getPendingTurnGroup(msg: UserMessage): string {
  return msg.meta.get(TurnGroupField) ?? msg.id;
}

// 可拓展接口：注册输入框提交 hook
export interface UiComposerHooks {
  readonly submitMessage: HookSlot<void>;
}

export function getDraftText(blocks: readonly ContentBlock[]): string {
  return extractText(blocks);
}

export function withDraftText(
  blocks: readonly ContentBlock[],
  text: string,
): readonly ContentBlock[] {
  const attachments = blocks.filter((block) => !(block instanceof TextBlock));
  return text.length > 0 ? [TextBlock.create({ text }), ...attachments] : attachments;
}

export class UiComposerService {
  readonly hooks: UiComposerHooks = {
    submitMessage: new HookSlot<void>(),
  };

  readonly pendingInputs: ComputedRef<UserMessage[]>;
  readonly queuedInputs: ComputedRef<UserMessage[]>;
  readonly draft: WritableComputedRef<readonly ContentBlock[]>;

  private readonly chat = inject(UiChatService);
  private readonly storage = inject(UiStorageService);
  private readonly sessions = inject(UiSessionsService);
  private readonly transport = inject(Transport);
  private readonly chatStateSync = inject(StateSyncClientService).use(ChatStateSyncContract);
  private readonly optimisticInputs = shallowReactive(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );

  constructor() {
    this.pendingInputs = computed(() => this.chatStateSync.pending.items);
    this.queuedInputs = computed(() => this.chatStateSync.queue.items);
    this.draft = computed({
      get: () =>
        this.sessionDraft().blocks.flatMap((raw) => {
          try {
            return [ContentBlock.deserialize(raw)];
          } catch {
            return [];
          }
        }),
      set: (blocks: readonly ContentBlock[]) => {
        this.sessionDraft().blocks = blocks.map((block) => ExtensibleVariants.serialize(block));
      },
    });

    watch(
      () => new Set(this.pendingInputs.value.map(({ id }) => id)),
      (pendingIds) => {
        for (const id of this.optimisticInputs.keys()) {
          if (!pendingIds.has(id)) this.clearOptimisticInput(id);
        }
      },
    );

    onScopeDispose(() => {
      for (const id of this.optimisticInputs.keys()) this.clearOptimisticInput(id);
    });
  }

  isInputInOptimisticWindow(id: string): boolean {
    return this.optimisticInputs.has(id);
  }

  async send(input?: readonly ContentBlock[] | UserMessage): Promise<void> {
    if (!this.hasSession()) return;

    let userMessage: UserMessage;
    if (input instanceof UserMessage) {
      userMessage = input;
    } else {
      const blocks = this.resolveInputBlocks(input);
      if (blocks.length === 0) {
        const { pending, queue } = this.chatStateSync;
        if (!this.chat.isRunning() && (pending.items.length > 0 || queue.items.length > 0)) {
          await this.chat.startRun();
        }
        return;
      }
      userMessage = this.submit(blocks);
    }

    if (this.chat.isRunning() || this.chatStateSync.queue.items.length > 0) {
      this.chatStateSync.queue.items.push(userMessage);
      this.didSubmitMessage();
      return;
    }

    await this.submitPendingInput(userMessage);
  }

  async steer(input?: readonly ContentBlock[] | UserMessage): Promise<void> {
    if (!this.hasSession()) return;

    if (input instanceof UserMessage) {
      await this.submitPendingInput(input);
      return;
    }

    const blocks = this.resolveInputBlocks(input);
    if (blocks.length > 0) {
      await this.submitPendingInput(this.submit(blocks));
      return;
    }

    if (this.chatStateSync.queue.items.length > 0) {
      await this.steerQueued(0);
    }
  }

  async steerQueued(index = 0): Promise<void> {
    const queueItems = this.chatStateSync.queue.items;
    const target = queueItems[index];
    if (!target) return;

    const group = getPendingTurnGroup(target);
    let start = index;
    while (start > 0 && getPendingTurnGroup(queueItems[start - 1]!) === group) start--;
    let end = index + 1;
    while (end < queueItems.length && getPendingTurnGroup(queueItems[end]!) === group) end++;

    const steeredItems = queueItems.splice(start, end - start);
    this.chatStateSync.pending.items.push(...steeredItems);
    this.didSubmitMessage();

    if (!this.chat.isRunning()) await this.chat.startRun();
  }

  private resolveInputBlocks(content?: readonly ContentBlock[]): ContentBlock[] {
    const draftBlocks = this.draft.value;
    const draftText = getDraftText(draftBlocks).trim();
    const blocks: ContentBlock[] = [];
    const hasTextBlock =
      content?.some((block) => block instanceof TextBlock && block.text.trim().length > 0) ?? false;
    if (!hasTextBlock && draftText.length > 0) {
      blocks.push(TextBlock.create({ text: draftText }));
    }
    if (content) {
      for (const block of content) {
        if (block instanceof TextBlock && block.text.trim().length === 0) continue;
        blocks.push(block);
      }
    }
    if (!content?.some((block) => block instanceof ImageBlock)) {
      blocks.push(...draftBlocks.filter((block) => !(block instanceof TextBlock)));
    }
    return blocks;
  }

  private async submitPendingInput(message: UserMessage): Promise<void> {
    const startRun = !this.chat.isRunning();
    const { id } = message;
    if (startRun && !this.optimisticInputs.has(id)) {
      this.optimisticInputs.set(
        id,
        setTimeout(() => this.clearOptimisticInput(id), this.transport.optimisticWindowMs.value),
      );
    }
    this.chatStateSync.pending.items.push(message);
    this.didSubmitMessage();
    if (startRun) await this.chat.startRun();
  }

  private clearOptimisticInput(id: string): void {
    clearTimeout(this.optimisticInputs.get(id));
    this.optimisticInputs.delete(id);
  }

  private didSubmitMessage(): void {
    try {
      this.hooks.submitMessage.run(undefined);
    } catch (error) {
      console.error(error);
    }
  }

  private hasSession(): boolean {
    return this.sessions.sessions.value.some((item) => item.id === this.chat.sessionId);
  }

  private submit(blocks: ContentBlock[]): UserMessage {
    const message = UserMessage.create({ content: blocks });
    message.meta.set(ChatTimestampField, Date.now());
    message.meta.set(TurnGroupField, crypto.randomUUID());
    this.clearDraft();
    return message;
  }

  private sessionDraft() {
    return this.storage
      .scope("session", this.chat.sessionId)
      .use(
        "core:ui-chat:draft",
        {
          blocks: z
            .array(z.custom<SerializedVariant>((v) => typeof v === "object" && v !== null))
            .default(() => []),
        },
        new LocalSync({ writeDelayMs: 250 }),
      );
  }

  private clearDraft(): void {
    this.sessionDraft().blocks = [];
  }
}

export { default as ChatComposer } from "./components/ChatComposer.vue";
export type { ComposerHistoryNavigator, QueueTreeEntry } from "./components/ChatComposer.vue";
export {
  ChatComposerAboveInputSlot,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
} from "./slots.ts";

