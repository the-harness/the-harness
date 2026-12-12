import { UiChatQueueService } from "@harness/chat-queue/ui";
import { UiChatControlService } from "@harness/chat-control/ui";
import { ChatTimestampField } from "@harness/chat-transcript/types";
import { inject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  ContentBlock,
  extractText,
  TextBlock,
  ImageBlock,
  UserMessage,
} from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionsService } from "@harness/ui-sessions";
import { ExtensibleVariants } from "@harness/variants";
import {
  computed,
  onScopeDispose,
  shallowRef,
  type WritableComputedRef,
} from "vue";
import { ComposerDraftRpcContract } from "../contract.ts";

const DRAFT_WRITE_DELAY_MS = 250;

// Extensible interface: registers composer submit hooks.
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
    submitMessage: new HookSlot(),
  };

  readonly draft: WritableComputedRef<readonly ContentBlock[]>;

  private readonly sessionId: SessionId;
  private readonly chatControl = inject(UiChatControlService);
  private readonly queues = inject(UiChatQueueService);
  private readonly draftRpc = inject(RpcClientService).use(ComposerDraftRpcContract);
  private readonly sessions = inject(UiSessionsService);
  private readonly draftBlocks = shallowRef<readonly ContentBlock[]>([]);
  private hasLocalDraftEdit = false;
  private disposed = false;
  private draftWriteTimer: ReturnType<typeof setTimeout> | undefined;
  private draftWriteQueue: Promise<void> = Promise.resolve();

  constructor(sessionId: SessionId) {
    this.sessionId = sessionId;
    this.draft = computed({
      get: () => this.draftBlocks.value,
      set: (blocks: readonly ContentBlock[]) => {
        this.hasLocalDraftEdit = true;
        this.draftBlocks.value = blocks;
        this.scheduleDraftWrite();
      },
    });

    void this.loadDraft();

    const flushPending = () => {
      if (this.draftWriteTimer === undefined) return;
      clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = undefined;
      this.enqueueDraftWrite(this.draftBlocks.value);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", flushPending);
    }

    onScopeDispose(() => {
      this.disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", flushPending);
      }
      flushPending();
    });
  }

  async send(input?: readonly ContentBlock[] | UserMessage): Promise<void> {
    if (!this.hasSession()) return;

    let userMessage: UserMessage;
    if (input instanceof UserMessage) {
      userMessage = input;
    } else {
      const blocks = this.resolveInputBlocks(input);
      if (blocks.length === 0) return;
      userMessage = this.submit(blocks);
    }

    if (this.chat.isRunning() || this.queues.queue.value.length > 0) {
      this.queues.push("queue", [userMessage]);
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

    if (this.queues.queue.value.length > 0) {
      this.queues.steerQueued(0);
      this.didSubmitMessage();
    }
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
    const draft = this.isDraft();
    if (!this.chatControl.isRunning.value) {
      this.queues.markOptimisticStart(message.id);
    }
    this.didSubmitMessage();
    if (draft) {
      this.queues.setStartingMessage(message);
      this.chatControl.notice.value = "";
      try {
        await this.chatControl.start(message);
      } catch (error) {
        this.chatControl.notice.value = `Request failed: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        this.queues.setStartingMessage(undefined);
      }
    } else {
      this.queues.push("pending", [message]);
      if (this.chatControl.isRunning.value) {
        this.chatControl.steer();
      }
    }
  }

  private didSubmitMessage(): void {
    try {
      this.hooks.submitMessage.run(undefined);
    } catch (error) {
      console.error(error);
    }
  }

  private hasSession(): boolean {
    return this.sessions.sessions.value.some((item) => item.id === this.sessionId);
  }

  private isDraft(): boolean {
    return (
      this.sessions.sessions.value.find((item) => item.id === this.sessionId)?.draft === true
    );
  }

  private submit(blocks: ContentBlock[]): UserMessage {
    const message = UserMessage.create({ content: blocks });
    message.meta.set(ChatTimestampField, Date.now());
    this.clearDraft();
    return message;
  }

  private async loadDraft(): Promise<void> {
    try {
      const rawBlocks = await this.draftRpc.get();
      if (this.hasLocalDraftEdit || this.disposed) return;
      this.draftBlocks.value = rawBlocks.flatMap((raw) => {
        try {
          return [ContentBlock.deserialize(raw)];
        } catch {
          return [];
        }
      });
    } catch {
      // Ignore when the host does not provide chat draft persistence (e.g. minimal fixtures).
    }
  }

  private scheduleDraftWrite(): void {
    if (this.draftWriteTimer !== undefined) clearTimeout(this.draftWriteTimer);
    this.draftWriteTimer = setTimeout(() => {
      this.draftWriteTimer = undefined;
      this.enqueueDraftWrite(this.draftBlocks.value);
    }, DRAFT_WRITE_DELAY_MS);
  }

  private enqueueDraftWrite(blocks: readonly ContentBlock[]): void {
    const serialized = blocks.map((block) => ExtensibleVariants.serialize(block));
    this.draftWriteQueue = this.draftWriteQueue
      .then(() => this.draftRpc.set({ blocks: serialized }))
      .catch(() => {});
  }

  private clearDraft(): void {
    this.hasLocalDraftEdit = true;
    if (this.draftWriteTimer !== undefined) {
      clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = undefined;
    }
    this.draftBlocks.value = [];
    this.enqueueDraftWrite([]);
  }
}

export { default as ChatComposer } from "./components/ChatComposer.vue";
export type { ComposerHistoryNavigator } from "./components/ChatComposer.vue";
export {
  ChatComposerAboveInputSlot,
  ChatComposerFooterSlot,
  ChatComposerHeaderSlot,
  ChatComposerOverflowKey,
  ChatComposerToolbarLeftSlot,
  ChatComposerToolbarRightSlot,
} from "./slots.ts";
